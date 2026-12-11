/**
 * Wire-bytes benchmark for Comma web (apps/imsg): every HTTP asset and Convex query payload on cold load,
 * thread open, and warm reload, against the 318-conversation fixture (FIXTURE_BACKLOG=300).
 *
 *   bun e2e/bench/bytes.ts [--port 8399] [--dist e2e/fixture/dist] [--seconds 5] [--metric totalCold.wire]
 *
 * Prints structured JSON lines for each wire path, a summary line with `errors` and `work`, then `--metric` alone
 * on the last line so hillclimb's ab.py can compare builds directly.
 */
import { join } from "node:path";
import { brotliCompressSync, constants } from "node:zlib";
import { chromium, type Browser } from "@playwright/test";

import { cachedChromium } from "../chromium";
import { FIXTURE_NOW } from "../fixture/world";

async function firstVisitScriptBytes(directory: string): Promise<{ file: string; brotli: number }[]> {
  const html = await Bun.file(join(directory, "index.html")).text();
  const sources = [...html.matchAll(/<script[^>]*\ssrc="([^"]+)"/g)].map((match) => match[1]!);
  if (sources.length === 0) throw new Error(`no <script src> in ${directory}/index.html`);
  return Promise.all(sources.map(async (source) => {
    const path = join(directory, source);
    const precompressed = Bun.file(`${path}.br`);
    const brotli = await precompressed.exists()
      ? precompressed.size
      : brotliCompressSync(await Bun.file(path).bytes(), { params: { [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY } }).length;
    return { file: source, brotli };
  }));
}

const args = new Map<string, string>();
for (let i = 2; i < Bun.argv.length; i += 2) args.set(Bun.argv[i].replace(/^--/, ""), Bun.argv[i + 1]);

const port = Number(args.get("port") ?? process.env.IMSG_FIXTURE_PORT ?? 8399);
const base = `http://127.0.0.1:${port}`;
const distDir = args.get("dist") ?? join(import.meta.dir, "../fixture/dist");
const seconds = Number(args.get("seconds") ?? 5);
const metric = args.get("metric") ?? "totalCold.wire";

interface NetRecord {
  url: string;
  method: string;
  postData?: string;
  status: number;
  encodedDataLength: number;
  decodedLength: number;
  contentEncoding: string;
  fromCache: boolean;
  phase: "boot" | "post";
  body?: string;
}

interface StaticSummary {
  bootWire: number;
  postWire: number;
  totalWire: number;
  byCategory: Record<string, { count: number; bootWire: number; postWire: number; totalWire: number }>;
  files: Array<{ category: string; file: string; phase: "boot" | "post"; wire: number; encoding: string }>;
}

interface ConvexSummary {
  totalRaw: number;
  totalBr: number;
  queryCount: number;
  queries: Array<{ name: string; args: string; raw: number; br: number; phase: "boot" | "post" }>;
}

function classifyPath(pathname: string): string {
  if (pathname.endsWith(".js")) return "js";
  if (pathname.endsWith(".css")) return "css";
  if (/\.(?:ttf|woff2?|otf|eot)$/i.test(pathname)) return "font";
  if (/\.(?:png|jpe?g|webp|ico|svg|gif)$/i.test(pathname) || pathname.includes("/media/")) return "image";
  if (/\.(?:wav|mp3|m4a|ogg)$/i.test(pathname)) return "audio";
  if (pathname === "/" || pathname.endsWith(".html")) return "html";
  if (pathname.endsWith(".webmanifest")) return "manifest";
  return "other";
}

function summarizeStatic(records: readonly NetRecord[]): StaticSummary {
  const byCategory: StaticSummary["byCategory"] = {};
  const files: StaticSummary["files"] = [];
  let bootWire = 0;
  let postWire = 0;
  for (const r of records) {
    if (r.url.endsWith("/__fixture/convex") || r.url.includes("/__fixture/")) continue;
    const pathname = new URL(r.url).pathname;
    const category = classifyPath(pathname);
    const wire = r.fromCache ? 0 : r.encodedDataLength;
    const cat = (byCategory[category] ??= { count: 0, bootWire: 0, postWire: 0, totalWire: 0 });
    cat.count++;
    if (r.phase === "boot") {
      cat.bootWire += wire;
      bootWire += wire;
    } else {
      cat.postWire += wire;
      postWire += wire;
    }
    cat.totalWire += wire;
    files.push({ category, file: pathname.split("/").pop() || pathname, phase: r.phase, wire, encoding: r.contentEncoding || "raw" });
  }
  files.sort((a, b) => b.wire - a.wire);
  return { bootWire, postWire, totalWire: bootWire + postWire, byCategory, files };
}

/**
 * Deduplicates fixture Convex HTTP polls into Convex-WS-equivalent initial subscription payloads:
 * - Same (name, non-pagination args, cursor) keeps the largest numItems response so fixture's
 *   re-fetch-from-null mock reports the exact bytes Convex WS sends across disjoint cursor pages.
 * - Distinct cursors sum once each.
 */
function summarizeConvex(records: readonly NetRecord[]): ConvexSummary {
  const bySub = new Map<string, { name: string; args: string; numItems: number; raw: number; body: string; phase: "boot" | "post" }>();
  for (const r of records) {
    if (!r.url.endsWith("/__fixture/convex") || !r.postData) continue;
    const parsed = JSON.parse(r.postData) as { name: string; args: Record<string, unknown> };
    const { paginationOpts, ...rest } = parsed.args ?? {};
    const pag = paginationOpts as { cursor?: string | null; numItems?: number } | undefined;
    const cursorKey = pag ? `cursor:${String(pag.cursor ?? null)}` : "single";
    const key = `${parsed.name}|${JSON.stringify(rest)}|${cursorKey}`;
    const numItems = pag?.numItems ?? 0;
    const existing = bySub.get(key);
    if (!existing || numItems > existing.numItems) {
      bySub.set(key, {
        name: parsed.name,
        args: JSON.stringify(parsed.args ?? {}),
        numItems,
        raw: r.decodedLength,
        body: r.body ?? "",
        phase: existing?.phase ?? r.phase,
      });
    }
  }
  const queries = [...bySub.values()]
    .map((entry) => ({
      name: entry.name,
      args: entry.args,
      raw: entry.raw,
      br: entry.body ? brotliCompressSync(Buffer.from(entry.body), { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } }).length : 0,
      phase: entry.phase,
    }))
    .sort((a, b) => b.raw - a.raw);
  return {
    totalRaw: queries.reduce((sum, q) => sum + q.raw, 0),
    totalBr: queries.reduce((sum, q) => sum + q.br, 0),
    queryCount: queries.length,
    queries,
  };
}

async function attachNetworkCollector(page: Awaited<ReturnType<Awaited<ReturnType<Browser["newContext"]>>["newPage"]>>) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Network.enable");
  let phase: "boot" | "post" = "boot";
  const pending = new Map<string, Omit<NetRecord, "encodedDataLength" | "decodedLength" | "body">>();
  const records: NetRecord[] = [];
  const inFlightBodies: Promise<void>[] = [];
  let httpErrors = 0;

  cdp.on("Network.requestWillBeSent", (e) => {
    pending.set(e.requestId, {
      url: e.request.url,
      method: e.request.method,
      postData: e.request.postData,
      status: 0,
      contentEncoding: "",
      fromCache: false,
      phase,
    });
  });
  cdp.on("Network.requestServedFromCache", (e) => {
    const r = pending.get(e.requestId);
    if (r) r.fromCache = true;
  });
  cdp.on("Network.responseReceived", (e) => {
    const r = pending.get(e.requestId);
    if (r) {
      r.status = e.response.status;
      r.contentEncoding = e.response.headers["content-encoding"] ?? e.response.headers["Content-Encoding"] ?? "";
      if (e.response.status >= 400 && !r.url.endsWith("/favicon.ico") && !r.url.endsWith("/api/deploy/status")) {
        httpErrors++;
        console.error(`http ${e.response.status}: ${r.url}`);
      }
    }
  });
  cdp.on("Network.loadingFinished", (e) => {
    const r = pending.get(e.requestId);
    if (!r) return;
    pending.delete(e.requestId);
    if (r.url.endsWith("/__fixture/convex")) {
      const p = cdp.send("Network.getResponseBody", { requestId: e.requestId }).then(
        (res) => {
          records.push({
            ...r,
            encodedDataLength: e.encodedDataLength,
            decodedLength: Buffer.byteLength(res.body, "utf8"),
            body: res.body,
          });
        },
        () => {
          records.push({ ...r, encodedDataLength: e.encodedDataLength, decodedLength: e.encodedDataLength });
        },
      );
      inFlightBodies.push(p);
    } else {
      records.push({ ...r, encodedDataLength: e.encodedDataLength, decodedLength: e.encodedDataLength });
    }
  });

  return {
    records,
    setPhase: (next: "boot" | "post") => { phase = next; },
    flush: async () => { await Promise.allSettled(inFlightBodies); },
    httpErrors: () => httpErrors,
  };
}

const reset = await fetch(`${base}/__fixture/reset`, { method: "POST" });
if (!reset.ok) throw new Error(`fixture reset failed: ${reset.status}`);

const firstVisitScripts = await firstVisitScriptBytes(distDir);
const firstVisitJsBr = firstVisitScripts.reduce((sum, s) => sum + s.brotli, 0);

const browser = await chromium.launch({ executablePath: cachedChromium(), headless: true });
let errors = 0;
let work = 0;

let desktopStatic!: StaticSummary;
let desktopConvex!: ConvexSummary;
let phoneStatic!: StaticSummary;
let phoneConvex!: ConvexSummary;
let reconnectStaticWire = 0;
let reconnectConvexRaw = 0;
let threadOpenRaw = 0;

try {
  // 1. Desktop (1440x900) cold load + thread open + warm reload (reconnect)
  const desktopContext = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce", serviceWorkers: "block" });
  const page = await desktopContext.newPage();
  page.on("pageerror", (err) => { errors++; console.error("desktop pageerror:", err.message); });
  await page.addInitScript((now) => {
    const realNow = Date.now.bind(Date);
    const offset = now - realNow();
    Date.now = () => realNow() + offset;
  }, FIXTURE_NOW);
  const net = await attachNetworkCollector(page);

  await page.goto(`${base}/`, { waitUntil: "commit" });
  await page.waitForFunction(() => {
    const row = document.querySelector('[data-testid="conversation-row"]');
    return !!row && Object.keys(row).some((key) => key.startsWith("__reactProps"));
  }, undefined, { timeout: 30_000 });
  work++; // desktop first paint verified
  await page.waitForTimeout(600);
  net.setPhase("post");
  await page.waitForTimeout(seconds * 1000);
  await net.flush();
  errors += net.httpErrors();

  desktopStatic = summarizeStatic(net.records);
  desktopConvex = summarizeConvex(net.records);

  // Thread open check (verifies app works and measures listMessages payload)
  const beforeOpenCount = net.records.length;
  await page.getByRole("button", { name: /^View, / }).click();
  await page.getByRole("option").filter({ hasText: /All(\d+|999\+)?\W?$/ }).click();
  await page.getByTestId("conversation-row").filter({ hasText: "Alex Rivera" }).first().click();
  await page.getByTestId("message-bubble").filter({ hasText: "Can you send the final arrival time?" }).first().waitFor({ timeout: 15_000 });
  await page.waitForTimeout(400);
  await net.flush();
  work++; // desktop thread open verified
  const openRecords = net.records.slice(beforeOpenCount);
  const openConvex = summarizeConvex(openRecords);
  threadOpenRaw = openConvex.queries
    .filter((q) => q.name.includes("listMessages"))
    .reduce((sum, q) => sum + q.raw, 0);

  // Warm reload (return visit / reconnect) after resetting fixture state so the read-mark from thread-open does not skew it
  const resetWarm = await fetch(`${base}/__fixture/reset`, { method: "POST" });
  if (!resetWarm.ok) throw new Error(`fixture warm reset failed: ${resetWarm.status}`);
  const warmPage = await desktopContext.newPage();
  warmPage.on("pageerror", (err) => { errors++; console.error("warm pageerror:", err.message); });
  await warmPage.addInitScript((now) => {
    const realNow = Date.now.bind(Date);
    const offset = now - realNow();
    Date.now = () => realNow() + offset;
  }, FIXTURE_NOW);
  const warmNet = await attachNetworkCollector(warmPage);
  await warmPage.goto(`${base}/`, { waitUntil: "commit" });
  await warmPage.waitForFunction(() => {
    const row = document.querySelector('[data-testid="conversation-row"]');
    return !!row && Object.keys(row).some((key) => key.startsWith("__reactProps"));
  }, undefined, { timeout: 30_000 });
  await warmPage.waitForTimeout(1500);
  await warmNet.flush();
  errors += warmNet.httpErrors();
  work++; // warm reload verified
  reconnectStaticWire = summarizeStatic(warmNet.records).totalWire;
  reconnectConvexRaw = summarizeConvex(warmNet.records).totalRaw;
  await desktopContext.close();

  // 2. Phone (390x844) cold load on a clean reset fixture
  const resetPhone = await fetch(`${base}/__fixture/reset`, { method: "POST" });
  if (!resetPhone.ok) throw new Error(`fixture phone reset failed: ${resetPhone.status}`);
  const phoneContext = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce", serviceWorkers: "block" });
  const phonePage = await phoneContext.newPage();
  phonePage.on("pageerror", (err) => { errors++; console.error("phone pageerror:", err.message); });
  await phonePage.addInitScript((now) => {
    const realNow = Date.now.bind(Date);
    const offset = now - realNow();
    Date.now = () => realNow() + offset;
  }, FIXTURE_NOW);
  const phoneNet = await attachNetworkCollector(phonePage);
  await phonePage.goto(`${base}/`, { waitUntil: "commit" });
  await phonePage.waitForFunction(() => {
    const row = document.querySelector('[data-testid="conversation-row"]');
    return !!row && Object.keys(row).some((key) => key.startsWith("__reactProps"));
  }, undefined, { timeout: 30_000 });
  work++; // phone first paint verified
  await phonePage.waitForTimeout(600);
  phoneNet.setPhase("post");
  await phonePage.waitForTimeout(Math.min(seconds, 3) * 1000);
  await phoneNet.flush();
  errors += phoneNet.httpErrors();
  phoneStatic = summarizeStatic(phoneNet.records);
  phoneConvex = summarizeConvex(phoneNet.records);
  await phoneContext.close();
} catch (cause) {
  errors++;
  console.error(String(cause).slice(0, 400));
} finally {
  await browser.close();
}

const fontsWire = desktopStatic?.byCategory.font?.totalWire ?? 0;
const metrics: Record<string, number> = {
  "firstVisitJs.br": firstVisitJsBr,
  "staticBoot.wire": desktopStatic?.bootWire ?? 0,
  "staticCold.wire": desktopStatic?.totalWire ?? 0,
  "fonts.wire": fontsWire,
  "convexCold.raw": desktopConvex?.totalRaw ?? 0,
  "convexCold.br": desktopConvex?.totalBr ?? 0,
  "phoneStatic.wire": phoneStatic?.totalWire ?? 0,
  "phoneConvex.raw": phoneConvex?.totalRaw ?? 0,
  "reconnect.wire": reconnectStaticWire + reconnectConvexRaw,
  "threadOpen.raw": threadOpenRaw,
  "totalCold.wire": (desktopStatic?.totalWire ?? 0) + (desktopConvex?.totalRaw ?? 0),
};

console.log(JSON.stringify({ section: "firstVisitJs", totalBr: firstVisitJsBr, scripts: firstVisitScripts }));
console.log(JSON.stringify({ section: "desktopStatic", ...desktopStatic }));
console.log(JSON.stringify({ section: "desktopConvex", ...desktopConvex }));
console.log(JSON.stringify({ section: "phoneStatic", bootWire: phoneStatic?.bootWire, postWire: phoneStatic?.postWire, totalWire: phoneStatic?.totalWire, byCategory: phoneStatic?.byCategory }));
console.log(JSON.stringify({ section: "phoneConvex", totalRaw: phoneConvex?.totalRaw, totalBr: phoneConvex?.totalBr, queryCount: phoneConvex?.queryCount }));
console.log(JSON.stringify({ section: "extra", threadOpenRaw, reconnectStaticWire, reconnectConvexRaw }));
console.log(JSON.stringify({ summary: true, seconds, errors, work, metrics }));

if (errors > 0 || work !== 4 || !(metric in metrics)) {
  if (!(metric in metrics)) console.error(`unknown --metric: ${metric}`);
  process.exit(1);
}
console.log(String(metrics[metric]));
