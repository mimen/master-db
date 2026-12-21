import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { APIRequestContext, Page } from "@playwright/test";
import { expect, test, viewCount } from "../fixtures/desk";
import { FIXTURE_NOW } from "./world";

const evidence = process.env.VERIFY_IMSG_EVIDENCE!;
const shot = (page: Page, name: string) => page.screenshot({ path: join(evidence, `${name}.png`) });

async function open(page: Page, scheme: "light" | "dark"): Promise<void> {
  // The page reads the fixture's day, so ages and "Built 10:30 AM" line up with the seeded world.
  await page.addInitScript((fixtureNow) => {
    const realNow = Date.now.bind(Date);
    const offset = fixtureNow - realNow();
    Date.now = () => realNow() + offset;
  }, FIXTURE_NOW);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: scheme });
  await page.goto("/");
  await expect(page.getByTestId("today-header")).toBeVisible();
  await expect(page.getByTestId("conversation-row").first()).toBeVisible();
  await page.mouse.move(900, 300);
  await page.waitForTimeout(400);
}

const todayCount = (page: Page) => viewCount(page, "Today");

const row = (page: Page, name: string) => page.getByTestId("conversation-row").filter({ hasText: name });

type TodayQueueRead = { queue?: { session?: { id: string; startedAt: number; updates: number } } | null };
async function call(request: APIRequestContext, name: string, args: Record<string, unknown>): Promise<TodayQueueRead> {
  const response = await request.post("/__fixture/convex", { data: { name, args } });
  return (await response.json()) as TodayQueueRead;
}

test("today-queue: opens on Today, strip rank, settle gap, Update, Regenerate from scratch, unbuilt and failed headers", async ({ desk }) => {
  const { page, request } = desk;
  const enqueued: string[] = [];
  const builds: string[] = [];
  page.on("request", (req) => {
    if (!req.url().includes("/__fixture/convex")) return;
    const body = req.postDataJSON() as { name?: string; args?: { mode?: string; payload?: { kind?: string } } } | null;
    const triage = /^comma\/triage:(\w+)$/.exec(body?.name ?? "")?.[1];
    if (triage) enqueued.push(triage);
    else if (body?.name === "comma/outbox:enqueue" && body.args?.payload?.kind) enqueued.push(body.args.payload.kind);
    if (body?.name === "comma/today:requestBuild") builds.push(body.args?.mode ?? "none");
  });

  // Lands on Today: header, groups with context, ranks and reasons.
  await open(page, "light");
  await expect(page.getByRole("button", { name: "View, Today" })).toBeVisible();
  await expect(page.getByTestId("today-meta")).toHaveText(/^Updated \d+:\d\d [AP]M$/);
  await expect(page.getByTestId("today-meta")).toHaveAttribute("title", "Session from Aug 19 · Opus 5.6 · read 15 of 21 threads");
  await expect(page.getByText("Friday at the Observatory", { exact: true })).toBeVisible();
  await expect(page.getByText(/^New since \d+:\d\d [AP]M$/)).toBeVisible();
  await expect(row(page, "Alex Rivera").getByTestId("today-rank")).toHaveText("1");
  await expect(row(page, "Alex Rivera").getByTestId("today-reason")).toHaveText("The final arrival time unblocks the run of show.");
  await shot(page, "01-today-light");
  writeFileSync(join(evidence, "aria-list.txt"), await page.getByTestId("conversation-list-scroll").ariaSnapshot());
  await page.emulateMedia({ colorScheme: "dark" });
  await page.waitForTimeout(400);
  await shot(page, "02-today-dark");
  await page.emulateMedia({ colorScheme: "light" });

  // The folds close the list: Below the line opens to the two To review threads the build left out.
  const below = page.getByTestId("today-fold").filter({ hasText: "Below the line" });
  await below.scrollIntoViewIfNeeded();
  await expect(below).toHaveAttribute("aria-expanded", "false");
  await below.click();
  await expect(row(page, "Noah Blake")).toBeVisible();
  await page.mouse.move(900, 300);
  await page.waitForTimeout(300);
  await shot(page, "02b-below-the-line");
  await below.click();
  await page.getByTestId("conversation-list-scroll").evaluate((element) => element.scrollTo(0, 0));

  // Just settle these: Settle all clears the group as one action, and one Undo brings both back.
  const settleGroup = page.getByText("Just settle these", { exact: true });
  await settleGroup.scrollIntoViewIfNeeded();
  await page.mouse.move(900, 300);
  await page.waitForTimeout(300);
  await shot(page, "02c-settle-group");
  const beforeSettleAll = await todayCount(page);
  await page.getByTestId("today-settle-all").click();
  await expect(page.getByText("Settled 2 threads", { exact: true })).toBeVisible();
  await expect.poll(() => todayCount(page)).toBe(beforeSettleAll - 2);
  await expect(settleGroup).toHaveCount(0);
  expect(enqueued.filter((kind) => kind === "settle")).toHaveLength(2);
  await shot(page, "02d-settled-all-toast");
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(() => todayCount(page)).toBe(beforeSettleAll);
  await expect(settleGroup).toBeVisible();
  expect(enqueued.filter((kind) => kind === "unsettle")).toHaveLength(2);
  await page.mouse.move(900, 300);
  await page.waitForTimeout(600);
  await shot(page, "02e-settle-all-undone");
  enqueued.length = 0;
  await page.getByTestId("conversation-list-scroll").evaluate((element) => element.scrollTo(0, 0));

  // A ranked conversation's strip names its place.
  await row(page, "Priya Shah").click();
  const strip = page.getByTestId("state-strip");
  await expect(strip.getByTestId("strip-lead")).toHaveAttribute("title", /#2 today · Guest list locks at 6 PM\./);
  await page.mouse.move(900, 300);
  await page.waitForTimeout(300);
  await shot(page, "03-strip-rank");

  // Settle Priya from the strip: rank 2 leaves a gap and progress moves by one.
  const progressBefore = await page.getByTestId("today-progress").textContent();
  const countBefore = await todayCount(page);
  await page.getByTestId("thread-settle").click();
  await expect.poll(() => todayCount(page)).toBe(countBefore - 1);
  await page.getByTestId("conversation-row").filter({ hasText: "Alex Rivera" }).click();
  await expect(row(page, "Priya Shah")).toHaveCount(0);
  const friday = (await page.getByTestId("today-rank").allTextContents()).filter(Boolean);
  expect(friday.slice(0, 2)).toEqual(["1", "3"]);
  const progressAfter = await page.getByTestId("today-progress").textContent();
  expect(progressAfter).not.toBe(progressBefore);
  expect(enqueued).toContain("settle");
  await page.mouse.move(900, 300);
  await page.waitForTimeout(400);
  await shot(page, "04-settled-gap");
  writeFileSync(join(evidence, "progress.txt"), `before: ${progressBefore}\nafter: ${progressAfter}\ntab: ${countBefore} -> ${countBefore - 1}\n`);

  // The split control: Update, and a chevron for the other way to build.
  const header = page.getByTestId("today-header");
  await expect(page.getByTestId("today-update")).toHaveText("Update");
  await expect(page.getByTestId("today-build-menu")).toHaveAccessibleName("More ways to build today's queue");
  await page.getByTestId("today-update").hover();
  await header.screenshot({ path: join(evidence, "05a-split-button.png") });
  writeFileSync(join(evidence, "aria-split-button.txt"), await header.ariaSnapshot());

  // Update: busy first, then New since folds into the ranked groups and the meta names the session it continued.
  await page.getByTestId("today-update").click();
  await expect(page.getByTestId("today-update")).toHaveText("Updating");
  await expect(page.getByTestId("today-meta")).toHaveText("Checking what changed with Opus 5.6…");
  await shot(page, "05b-updating");
  await expect(page.getByTestId("today-update")).toHaveText("Update", { timeout: 10_000 });
  await expect(page.getByText(/^New since /)).toHaveCount(0);
  await expect(page.getByText("Start here", { exact: true })).toBeVisible();
  await expect(row(page, "Launch Crew").getByTestId("today-rank")).not.toHaveText("");
  await expect(page.getByTestId("today-meta")).toHaveAttribute("title", /^Session from Aug 19 · Opus 5\.6 · read \d+ of \d+ threads$/);
  const updated = (await call(request, "comma/today:get", { day: "2026-08-20" })).queue?.session;
  expect(updated, "the stored queue continues the seeded session").toMatchObject({ id: "seed", updates: 3 });
  await page.mouse.move(900, 300);
  await page.waitForTimeout(400);
  await shot(page, "06a-updated");
  writeFileSync(join(evidence, "aria-updated.txt"), await header.ariaSnapshot());

  // Regenerate from scratch: the chevron's one action starts a new session.
  await page.getByTestId("today-build-menu").click();
  const regenerate = page.getByRole("menuitem", { name: "Regenerate from scratch" });
  await expect(regenerate).toBeVisible();
  await page.waitForTimeout(300);
  await shot(page, "06b-build-menu");
  await regenerate.click();
  await expect(page.getByTestId("today-update")).toHaveText("Regenerating");
  await expect(page.getByTestId("today-meta")).toHaveText("Reading threads with Opus 5.6…");
  await shot(page, "06c-regenerating");
  await expect(page.getByTestId("today-update")).toHaveText("Update", { timeout: 10_000 });
  await expect(page.getByTestId("today-meta")).toHaveAttribute("title", /^Opus 5\.6 · read \d+ of \d+ threads$/);
  const regenerated = (await call(request, "comma/today:get", { day: "2026-08-20" })).queue?.session;
  expect(regenerated, "a new session").toMatchObject({ updates: 0 });
  expect(regenerated?.id).not.toBe("seed");
  expect(builds).toEqual(["update", "fresh"]);
  await page.mouse.move(900, 300);
  await page.waitForTimeout(400);
  await shot(page, "06d-regenerated");
  writeFileSync(join(evidence, "builds.txt"), `${builds.join("\n")}\nupdated: ${JSON.stringify(updated)}\nregenerated: ${JSON.stringify(regenerated)}\n`);

  // Before the morning build, and a failed build: the header says so and the list falls back to To review.
  await request.post("/__fixture/today", { data: { mode: "unbuilt" } });
  await expect(page.getByText("Today's queue builds at 7:00 AM")).toBeVisible();
  await expect(page.getByRole("heading", { name: "To review", exact: true })).toBeVisible();
  await expect(page.getByText("Start here", { exact: true })).toHaveCount(0);
  await page.waitForTimeout(600);
  await shot(page, "07-unbuilt");
  await request.post("/__fixture/today", { data: { mode: "failed" } });
  await expect(page.getByText("Couldn't build today's queue")).toBeVisible();
  await expect(page.getByText(/^The gateway timed out at 7:00 AM$/)).toBeVisible();
  await page.waitForTimeout(600);
  await shot(page, "08-failed");
});
