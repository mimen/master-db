import type { Page } from "@playwright/test";
import { expect, test } from "../fixtures/desk";

const heading = (page: Page, name: string) => page.getByRole("heading", { name, exact: true });

async function helpChord(page: Page, view: string): Promise<string | null> {
  await page.keyboard.press("Meta+/");
  const row = page.getByText(`Go to ${view}`, { exact: true }).locator("..");
  const chord = await row.innerText();
  await page.keyboard.press("Escape");
  return chord.replace(`Go to ${view}`, "").trim();
}

test("navigation: the view's name is a menu of every view, ⌘N follows its order, and help says the same", async ({ desk }) => {
  const page = desk.page;
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(page.getByRole("button", { name: "View, Today" })).toBeVisible();

  await page.keyboard.press("Meta+5");
  await expect(heading(page, "Snoozed")).toBeAttached();
  await expect(page.getByText(/^Nothing snoozed/)).toBeVisible();
  expect(await helpChord(page, "Snoozed")).toBe("⌘5");

  await page.keyboard.press("Meta+2");
  await expect(heading(page, "To review")).toBeAttached();
  await page.getByRole("button", { name: "View, To review" }).click();
  await expect(page.getByRole("option")).toHaveText(
    ["Today", "To review", "Waiting", "Unread", "Snoozed", "Drafts", "To talk to", "Agents", "All", "Settled"].map((label) => new RegExp(label)),
  );
  await page.getByRole("option", { name: /Waiting/ }).click();
  await expect(heading(page, "Waiting")).toBeAttached();
});

test("navigation: on the phone the view menu sits above the conversations", async ({ desk }) => {
  const page = desk.page;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await expect(page.getByTestId("conversation-row").first()).toBeVisible();
  await page.getByRole("button", { name: /^View, / }).click();
  await page.getByRole("option", { name: /To review/ }).click();
  await expect(heading(page, "To review")).toBeVisible();
  await expect(page.getByTestId("conversation-row").first()).toBeVisible();
});

test("navigation: an empty view carries no count", async ({ desk }) => {
  const page = desk.page;
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.getByRole("button", { name: "View, Today" }).click();
  // Each option's text starts with its icon glyph, so the labels are anchored at the end only.
  await expect(page.getByRole("option").filter({ hasText: "Waiting" })).toHaveText(/Waiting3$/);
  await expect(page.getByRole("option").filter({ hasText: "Snoozed" })).toHaveText(/Snoozed$/);
});

test("navigation: the shortcut list fits the window and scrolls to its last shortcut", async ({ desk }) => {
  const page = desk.page;
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(page.getByTestId("conversation-row").first()).toBeVisible();
  await page.keyboard.press("Meta+/");
  const dialog = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(dialog.getByText("Back to list", { exact: true })).toBeInViewport();
  const card = (await dialog.boundingBox())!;
  expect(card.y + card.height, "the card ends inside the window").toBeLessThanOrEqual(900);

  const last = dialog.getByTestId("keyboard-help-list").locator("> div > div").last();
  await expect(last).not.toBeInViewport();
  await page.mouse.move(card.x + card.width / 2, card.y + card.height / 2);
  await page.mouse.wheel(0, 4000);
  await expect(last).toBeInViewport({ ratio: 1 });
});

test("navigation: an unknown path lands on Today at every width instead of a blank window", async ({ desk }) => {
  const page = desk.page;
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/no-such-page");
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByTestId("conversation-row").filter({ hasText: "Alex Rivera" }).first()).toBeVisible();
  }
});
