import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

import { expect, openView, test, viewCount } from "../fixtures/desk";

test("talk-items: person-only talk entries render in To talk to, open detail with compose actions, and clear on Done", async ({ desk }, testInfo) => {
  const { page, request } = desk;
  const convex = async (name: string, args: Record<string, unknown>) => {
    const response = await request.post("/__fixture/convex", { data: { name, args } });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };

  // Seed one conversation-backed talk item and one person-only talk item so counts and grouping cover both.
  await convex("comma/talkItems:upsert", {
    chatGuid: desk.chats.needs,
    bot: "ops",
    itemId: "arrival-time",
    why: "Confirm final arrival time",
    due: "2027-01-15",
  });
  await convex("comma/talkItems:upsert", {
    personId: "person-erin-williams",
    displayName: "Erin Williams",
    phone: "+15550109999",
    email: "erin@example.com",
    bot: "finance",
    itemId: "w9-payout",
    why: "Confirm W-9 and payout method",
    points: ["Collect signed W-9", "Confirm ACH vs Zelle"],
    due: "2026-08-22",
  });

  // Track any forConversation calls so we prove clicking a person-only entry never queries with a personId.
  const forConversationArgs: string[] = [];
  page.on("request", (req) => {
    if (new URL(req.url()).pathname !== "/__fixture/convex") return;
    const body = req.postDataJSON() as { name?: string; args?: { conversationId?: string } };
    if (body.name === "comma/talkItems:forConversation" && body.args?.conversationId) {
      forConversationArgs.push(body.args.conversationId);
    }
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await openView(page, "To talk to");

  await expect.poll(() => viewCount(page, "To talk to")).toBe(2);
  const erinRow = page.getByTestId("talk-person-row").filter({ hasText: "Erin Williams" });
  await expect(erinRow).toBeVisible();
  await expect(erinRow).toContainText("Confirm W-9 and payout method");
  await expect(erinRow).toContainText("Aug 22");

  await erinRow.click();

  const detail = page.getByTestId("talk-person-detail");
  await expect(detail).toBeVisible();
  await expect(detail).toContainText("Erin Williams");
  await expect(detail).toContainText("(555) 010-9999");
  await expect(detail).toContainText("erin@example.com");
  await expect(detail).toContainText("Confirm W-9 and payout method");
  await expect(detail).toContainText("Collect signed W-9");
  await expect(detail).toContainText("Confirm ACH vs Zelle");

  const startChatBtn = detail.getByRole("button", { name: "Start chat", exact: true });
  const emailBtn = detail.getByRole("button", { name: "Email", exact: true });
  const doneBtn = detail.getByRole("button", { name: "Done", exact: true });
  await expect(startChatBtn).toBeVisible();
  await expect(emailBtn).toBeVisible();
  await expect(doneBtn).toBeVisible();
  expect(forConversationArgs).not.toContain("person-erin-williams");

  // Wait for Reanimated springs to settle before capturing the full-viewport screenshot.
  await page.waitForTimeout(1000);
  const screenshotPath = process.env.TALK_ITEMS_SCREENSHOT ?? testInfo.outputPath("to-talk-to-person-only.png");
  mkdirSync(dirname(screenshotPath), { recursive: true });
  await page.screenshot({ path: screenshotPath, animations: "disabled" });

  // Verify Email opens Comma's built-in email compose prefilled with Erin Williams.
  await emailBtn.click();
  const emailDialog = page.getByRole("dialog", { name: "New email" });
  await expect(emailDialog).toBeVisible();
  await expect(emailDialog.getByRole("button", { name: "Remove Erin Williams from To" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(emailDialog).toHaveCount(0);

  // Verify Start chat opens Comma's built-in new-chat compose prefilled with Erin's phone.
  await startChatBtn.click();
  const chatDialog = page.getByRole("dialog", { name: "New message" });
  await expect(chatDialog).toBeVisible();
  await expect(chatDialog.getByTestId("recipient-chip")).toContainText("(555) 010-9999");
  await page.keyboard.press("Escape");
  await expect(chatDialog).toHaveCount(0);

  // Mark Done and verify Erin Williams disappears from "To talk to" and the lens count decrements.
  await doneBtn.click();
  await expect(erinRow).toHaveCount(0);
  await expect(detail).toHaveCount(0);
  await expect.poll(() => viewCount(page, "To talk to")).toBe(1);
});

test("talk-items: search finds a person-only entry and opens it, and a long email fits a phone", async ({ desk }) => {
  const { page, request } = desk;
  const email = "maximiliana.featherstonehaugh.cholmondeley@a-very-long-agency-domain.example.com";
  const seeded = await request.post("/__fixture/convex", { data: { name: "comma/talkItems:upsert", args: {
    personId: "person-max", displayName: "Maximiliana Cholmondeley", email, bot: "ops", itemId: "van", why: "Ask about the van",
  } } });
  expect(seeded.ok(), await seeded.text()).toBe(true);

  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("conversation-row").first()).toBeVisible();
    await page.getByPlaceholder("Search").first().fill("Maximiliana");
    await page.getByTestId("talk-person-row").filter({ hasText: "Maximiliana" }).click();
    const address = page.getByTestId("talk-person-detail").getByText(email, { exact: true });
    await expect(address).toBeVisible();
    const box = await address.boundingBox();
    expect((box?.x ?? 0) + (box?.width ?? Infinity)).toBeLessThanOrEqual(viewport.width);
  }
});
