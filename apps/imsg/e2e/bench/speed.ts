/**
 * Speed benchmark: what each step of a session costs, from input to the content on screen.
 *
 *   bun e2e/bench/speed.ts [--metric total.ms] [--cpu 4] [--port 8399] [--seed 300] [--names 1]
 *
 * One fresh browser context per invocation, so hillclimb's ab.py can interleave a control and a
 * candidate fixture server (IMSG_FIXTURE_DIST serves another build on another port). Scenarios, in order:
 *
 *   cold     first visit, empty cache: navigation start to a conversation row with React handlers
 *   open     click a conversation holding `--seed` messages: its newest message on screen
 *   away     click another conversation: its newest message on screen
 *   back     click the large conversation again: its newest message on screen
 *   scroll   wheel up the large conversation to its oldest message: first wheel to message 1 on screen
 *   today    pick the Today view: a ranked Today row on screen
 *   mail     click Mail: a mail thread row on screen
 *
 * Times run from the input event's timestamp to the first animation frame whose layout shows the
 * content, under tailnet-like network shaping (60 ms, 40 Mbit) and `--cpu` throttling. Each scenario
 * also counts its work: React commits and component renders, Convex queries first subscribed (`subs`),
 * Convex calls including polls, the KB those calls returned, and layout shifts not caused by input.
 * --names 1 adds the components that rendered most, readable only in an unminified export (`expo export --no-minify`).
 * Prints one JSON line per scenario, a JSON summary with `errors` and `work`, then `--metric` alone.
 * Documents read server-side are the convex-reads hill's metric (docs/hillclimb/convex-reads).
 */
import { chromium, type Page } from "@playwright/test";
import { cachedChromium } from "../chromium";
import { CHAT_GUIDS, FIXTURE_NOW } from "../fixture/world";
import { census, REGIONS, type Shift } from "./census";
import { renderCounter, type Renders } from "./renders";

const args = new Map<string, string>();
for (let i = 2; i < Bun.argv.length; i += 2) args.set(Bun.argv[i].replace(/^--/, ""), Bun.argv[i + 1]);
const metric = args.get("metric") ?? "total.ms";
const cpu = Number(args.get("cpu") ?? 4);
const seeded = Number(args.get("seed") ?? 300);
const names = args.get("names") === "1";
const base = `http://127.0.0.1:${args.get("port") ?? process.env.IMSG_FIXTURE_PORT ?? 8399}`;
const LARGE = CHAT_GUIDS.needs;
const SETTLE_MS = 600;
const SCENARIOS = ["cold", "open", "away", "back", "scroll", "today", "mail"] as const;
type Scenario = (typeof SCENARIOS)[number];
interface Reading { ms: number; commits: number; components: number; subs: number; calls: number; kb: number; shifts: number }

/** Page init script: the latest pointer or key input's timestamp, the clock every timing starts from. */
const inputClock = (): void => {
  const w = window as unknown as { __inputAt: number | null };
  w.__inputAt = null;
  const mark = (event: Event) => { w.__inputAt = event.timeStamp; };
  addEventListener("pointerdown", mark, { capture: true });
  addEventListener("keydown", mark, { capture: true });
};

const reset = await fetch(`${base}/__fixture/reset`, { method: "POST" });
if (!reset.ok) throw new Error(`fixture reset failed: ${reset.status}`);
for (let i = 1; i <= seeded; i++) {
  const seed = await fetch(`${base}/__fixture/receive`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chatGuid: LARGE, text: `Seeded message ${i}`, handle: LARGE.split(";").at(-1) }),
  });
  if (!seed.ok) throw new Error(`seed failed: ${seed.status}`);
}

const browser = await chromium.launch({ executablePath: cachedChromium(), headless: true });
const readings = new Map<Scenario, Reading>();
let errors = 0;
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce", serviceWorkers: "block" });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 60, downloadThroughput: 5_000_000, uploadThroughput: 2_500_000 });
  if (cpu > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: cpu });
  await page.addInitScript((now) => {
    const realNow = Date.now.bind(Date);
    const offset = now - realNow();
    Date.now = () => realNow() + offset;
  }, FIXTURE_NOW);
  await page.addInitScript(renderCounter);
  if (names) await page.addInitScript(() => { Object.assign(window, { __renderNames: {}, __renderRoots: {} }); });
  await page.addInitScript(census, REGIONS);
  await page.addInitScript(inputClock);

  // Convex traffic per scenario. The fixture serves every query over POST /__fixture/convex and polls live ones.
  const seen = new Set<string>();
  let traffic = { subs: 0, calls: 0, bytes: 0 };
  page.on("requestfinished", async (request) => {
    if (!request.url().endsWith("/__fixture/convex")) return;
    const key = request.postData() ?? "";
    traffic.calls++;
    if (!seen.has(key)) { seen.add(key); traffic.subs++; }
    // A poll can finish as the browser closes; its size is then unknowable and not counted.
    traffic.bytes += await request.sizes().then((sizes) => sizes.responseBodySize, () => 0);
  });

  const begin = async () => {
    traffic = { subs: 0, calls: 0, bytes: 0 };
    await page.evaluate(() => {
      const w = window as unknown as { __renders: Renders; __shifts: Shift[]; __inputAt: number | null; __renderNames?: Record<string, number> };
      for (const key of Object.keys(w.__renders) as Array<keyof Renders>) w.__renders[key] = 0;
      if (w.__renderNames) w.__renderNames = {};
      w.__shifts.length = 0;
      w.__inputAt = null;
    });
  };
  /** Waits for `shown` to hold on an animation frame, settles, and records the reading. `fromNav` times from navigation start. */
  const finish = async (scenario: Scenario, shown: string, fromNav = false) => {
    const at = Number(await (await page.waitForFunction(`(() => { const ok = (${shown})(); return ok ? performance.now() : false; })()`,
      undefined, { timeout: 30_000, polling: "raf" })).jsonValue());
    const start = fromNav ? 0 : await page.evaluate(() => (window as unknown as { __inputAt: number | null }).__inputAt);
    if (start === null) throw new Error(`${scenario}: no input recorded`);
    await page.waitForTimeout(SETTLE_MS);
    const counts = await page.evaluate(() => {
      const w = window as unknown as { __renders: Renders; __shifts: Shift[]; __renderNames?: Record<string, number> };
      const top = w.__renderNames ? Object.entries(w.__renderNames).sort((a, b) => b[1] - a[1]).slice(0, 15) : null;
      const where = [...new Set(w.__shifts.map((shift) => `${shift.region} ${shift.node}`))];
      return { commits: w.__renders.commits, components: w.__renders.components, shifts: w.__shifts.length, where, top };
    });
    const { where, top, ...work } = counts;
    const reading = { ms: Math.round(at - start), ...work, subs: traffic.subs, calls: traffic.calls, kb: Math.round(traffic.bytes / 1024) };
    readings.set(scenario, reading);
    console.log(JSON.stringify({ scenario, ...reading, ...(where.length ? { where } : {}), ...(top ? { top } : {}) }));
  };
  const visible = (selector: string, text?: string) => `() => [...document.querySelectorAll(${JSON.stringify(selector)})].some((el) => {
    if (${JSON.stringify(text ?? null)} !== null && !(el.textContent ?? "").includes(${JSON.stringify(text ?? "")})) return false;
    const box = el.getBoundingClientRect();
    return box.height > 0 && box.bottom > 0 && box.top < innerHeight && box.right > 0 && box.left < innerWidth;
  })`;
  const bubble = (text: string) => `() => [...document.querySelectorAll('[data-testid="thread-view"] [data-testid="message-bubble"]')].some((el) => {
    if (!(el.textContent ?? "").includes(${JSON.stringify(text)})) return false;
    const box = el.getBoundingClientRect();
    return box.height > 0 && box.bottom > 0 && box.top < innerHeight;
  })`;
  const row = (name: string) => page.getByTestId("conversation-row").filter({ hasText: name }).first();

  try {
    await page.goto(`${base}/`, { waitUntil: "commit" });
    await finish("cold", `() => { const row = document.querySelector('[data-testid="conversation-row"]');
      return !!row && Object.keys(row).some((key) => key.startsWith("__reactProps")); }`, true);

    await page.getByRole("button", { name: /^View, / }).click();
    await page.getByRole("option").filter({ hasText: /All(\d+|999\+)?\W?$/ }).click();
    await page.mouse.move(0, 0);
    await row("Alex Rivera").waitFor();
    await page.waitForTimeout(SETTLE_MS);

    await begin();
    await row("Alex Rivera").click();
    await finish("open", bubble(`Seeded message ${seeded}`));

    await begin();
    await row("Jordan Lee").click();
    await finish("away", bubble("Thanks, let me know what they say."));

    await begin();
    await row("Alex Rivera").click();
    await finish("back", bubble(`Seeded message ${seeded}`));

    await begin();
    const list = await page.getByTestId("thread-message-list").boundingBox();
    if (!list) throw new Error("thread list not on screen");
    await page.mouse.move(list.x + list.width / 2, list.y + list.height / 2);
    // A wheel is not a pointerdown, so the clock starts on the first wheel event.
    await page.evaluate(() => addEventListener("wheel", (event) => {
      const w = window as unknown as { __inputAt: number | null };
      w.__inputAt ??= event.timeStamp;
    }, { capture: true }));
    const oldest = `() => [...document.querySelectorAll('[data-testid="thread-view"] [data-testid="message-bubble"]')].some((el) => {
      if (!/Seeded message 1(?!\\d)/.test(el.textContent ?? "")) return false;
      const box = el.getBoundingClientRect();
      return box.height > 0 && box.bottom > 0 && box.top < innerHeight;
    })`;
    for (let step = 0; step < 400 && !(await page.evaluate(`(${oldest})()`)); step++) {
      await page.mouse.wheel(0, -600);
      await page.waitForTimeout(16);
    }
    await finish("scroll", oldest);

    await page.getByRole("button", { name: /^View, / }).click();
    await begin();
    await page.getByRole("option").filter({ hasText: /Today(\d+|999\+)?\W?$/ }).click();
    await finish("today", visible('[data-testid="today-reason"]'));

    await begin();
    await page.getByRole("button", { name: "Mail", exact: true }).click();
    await finish("mail", visible('[data-testid="mail-list"] [role="button"]'));
  } catch (cause) {
    errors++;
    console.error(String(cause).slice(0, 400));
  }
} finally {
  await browser.close();
}

const total = SCENARIOS.reduce((sum, scenario) => sum + (readings.get(scenario)?.ms ?? 0), 0);
console.log(JSON.stringify({ summary: true, cpu, seeded, errors, work: readings.size, total }));
if (errors || readings.size !== SCENARIOS.length) process.exit(1);
const [scenario, field] = metric.split(".") as [Scenario | "total", keyof Reading];
console.log(String(scenario === "total" ? total : readings.get(scenario)![field]));
