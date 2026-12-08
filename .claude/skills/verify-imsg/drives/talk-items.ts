import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, openView, test } from "../fixtures/desk";
import { todayWindow } from "../../shared/today";

const evidence = process.env.VERIFY_IMSG_EVIDENCE!;
const shot = (name: string) => join(evidence, `${name}.png`);
const day = (offset: number) => new Date(Date.parse(`${todayWindow(Date.now()).day}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);

test("talk-items: the To talk to view, Today's section, and the conversation strip with Done and Done all", async ({ desk }) => {
  test.setTimeout(90_000);
  const { page, request } = desk;
  const convex = async <T>(name: string, args: Record<string, unknown>): Promise<T> => {
    const response = await request.post("/__fixture/convex", { data: { name, args } });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json() as Promise<T>;
  };
  const seed = (chatGuid: string, bot: string, itemId: string, why: string, extra: { due?: string; points?: string[] } = {}) =>
    convex("comma/talkItems:upsert", { chatGuid, bot, itemId, why, ...extra });
  await seed(desk.chats.needs, "uw27", "UW27-21", "Settle the share and his commitments", { due: day(-3), points: ["Share drops 10% to 8%", "Extras not covered"] });
  await seed(desk.chats.needs, "acc", "ACC-25", "Decide his 13 Subsessions lines", { due: day(20) });
  await seed(desk.chats.needs, "steward", "focus", "Freakuency is today's focus");
  await seed(desk.chats.waiting, "uw27", "UW27-30", "Reply on the paid role and dinner", { due: day(0) });
  await seed(desk.chats.unreadGroup, "uw27", "UW27-40", "Answer the crew's questions");
  await seed(desk.chats.coldSms, "acc", "ACC-31", "Confirm the deposit went through", { due: day(-1) });
  await convex("comma/drafts:prepareDraft", { chatGuid: desk.chats.needs, text: "Hey, before Saturday can we lock the split?" });
  const done: string[][] = [];
  page.on("request", (req) => {
    if (new URL(req.url()).pathname !== "/__fixture/convex") return;
    const body = req.postDataJSON() as { name: string; args: { ids?: string[] } };
    if (body.name === "comma/talkItems:markDone") done.push(body.args.ids ?? []);
  });

  await page.goto("/", { waitUntil: "domcontentloaded" });
  await openView(page, "To talk to");
  const rows = page.getByTestId("conversation-row");
  await expect(rows).toHaveCount(4);
  await expect(rows.nth(0)).toContainText("Alex Rivera");
  await expect(rows.nth(0)).toContainText("Settle the share and his commitments · +2 · 3 bots");
  await expect(rows.nth(3)).toContainText("Launch Crew");
  for (const label of ["Overdue", "Today", "No date"]) await expect(page.getByRole("header", { name: label }).or(page.getByText(label, { exact: true })).first()).toBeVisible();
  await page.waitForTimeout(800);
  await page.screenshot({ path: shot("01-to-talk-to-view"), animations: "disabled" });

  await openView(page, "Today");
  // Alex Rivera and Jordan Lee are ranked today, so only the SMS chat lands in the section, past the ranked groups.
  const talkSection = page.getByRole("heading", { name: "To talk to" });
  await expect(async () => {
    await page.mouse.move(170, 600);
    await page.mouse.wheel(0, 1500);
    await expect(talkSection).toBeVisible({ timeout: 500 });
  }).toPass({ timeout: 20_000 });
  await talkSection.scrollIntoViewIfNeeded();
  const sectionRows = page.locator('[data-testid="conversation-row"]').filter({ hasText: "Sam Chen" });
  await expect(sectionRows).toHaveCount(1);
  await page.waitForTimeout(800);
  await page.screenshot({ path: shot("02-today-section"), animations: "disabled" });

  await openView(page, "To talk to");
  await rows.filter({ hasText: "Alex Rivera" }).click();
  const strip = page.getByTestId("talk-strip");
  await expect(strip).toContainText("3 open with Alex Rivera");
  await expect(strip).toContainText(/oldest due \w{3} \d+/);
  await expect(strip).toContainText("draft in composer");
  await expect(strip.getByTestId("talk-item")).toHaveCount(3);
  await expect(strip.getByTestId("talk-item").first()).toContainText("Share drops 10% to 8%");
  await page.waitForTimeout(500);
  await page.screenshot({ path: shot("03-strip-open"), animations: "disabled" });
  writeFileSync(join(evidence, "aria.txt"), await strip.ariaSnapshot());

  await strip.getByRole("button", { name: "Hide 3 talk items" }).click();
  await expect(strip.getByTestId("talk-item")).toHaveCount(0);
  await page.screenshot({ path: shot("04-strip-folded"), animations: "disabled" });
  await strip.getByRole("button", { name: "Show 3 talk items" }).click();

  await strip.getByRole("button", { name: "Done: Settle the share and his commitments" }).click();
  await expect(strip.getByTestId("talk-item")).toHaveCount(2);
  await expect(strip).toContainText("2 open with Alex Rivera");
  await page.screenshot({ path: shot("05-after-done"), animations: "disabled" });

  await strip.getByRole("button", { name: "Done with all 2 talk items" }).click();
  await expect(strip).toHaveCount(0);
  expect(done.map((ids) => ids.length), "Done sent one id, Done all the remaining two").toEqual([1, 2]);
  const left = await convex<Array<{ count: number }>>("comma/talkItems:listOpen", {});
  expect(left.map((entry) => entry.count)).toEqual([1, 1, 1]);
  await expect(rows.filter({ hasText: "Alex Rivera" })).toHaveCount(0);
  await page.screenshot({ path: shot("06-after-done-all"), animations: "disabled" });
});
