import { expect, test } from "../fixtures/desk";

const SHOTS = process.env.MAIL_HEALTH_SHOTS;

test("Mail warns visibly when a mailbox needs reconnect or stopped syncing, and clears after Reconnect", async ({ desk }) => {
  const page = desk.page;
  await page.setViewportSize({ width: 1440, height: 900 });
  await desk.request.post("/__fixture/mail", { data: { mailboxes: true } });

  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.getByText("Alex Rivera", { exact: true }).first()).toBeVisible();
  await page.getByRole("button", { name: "Mail", exact: true }).click();
  await expect(page.getByTestId("mail-list").getByText("Load-in for Saturday")).toBeVisible();
  await expect(page.getByTestId("mail-health-banner")).toHaveCount(0);

  // Trigger both states: AUF needs reconnect (error) and Personal stopped syncing ~2h ago (warning).
  await desk.request.post("/__fixture/mail", {
    data: { aufHealth: "needsAttention", personalStaleMs: 2 * 60 * 60_000 + 5 * 60_000 },
  });

  const banner = page.getByTestId("mail-health-banner");
  await expect(banner).toBeVisible();
  await expect(banner.getByTestId("mail-health-row-auf")).toContainText("AUF");
  await expect(banner.getByTestId("mail-health-row-auf")).toContainText("Needs reconnect");
  await expect(banner.getByRole("button", { name: "Reconnect AUF", exact: true })).toBeVisible();
  await expect(banner.getByTestId("mail-health-row-personal")).toContainText("Personal");
  await expect(banner.getByTestId("mail-health-row-personal")).toContainText("Last synced 2h ago");

  if (SHOTS) {
    await page.getByTestId("mail-list").getByText("Load-in for Saturday").click();
    await page.screenshot({ path: `${SHOTS}/mail-health-desktop-light.png`, animations: "disabled" });
    await page.emulateMedia({ colorScheme: "dark" });
    await page.screenshot({ path: `${SHOTS}/mail-health-desktop-dark.png`, animations: "disabled" });
    await page.emulateMedia({ colorScheme: "light" });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/mail", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("mail-health-banner")).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/mail-health-phone-light.png`, animations: "disabled" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "Mail", exact: true }).click();
    await expect(banner).toBeVisible();
  }

  // Reconnecting AUF clears its row while Personal's stale warning stays.
  const tab = page.context().waitForEvent("page");
  await banner.getByRole("button", { name: "Reconnect AUF", exact: true }).click();
  const consent = await tab;
  await expect(consent.getByText("Gmail is connected. You can close this tab.")).toBeVisible();
  await consent.close();

  await expect(banner.getByTestId("mail-health-row-auf")).toHaveCount(0);
  await expect(banner.getByTestId("mail-health-row-personal")).toBeVisible();
  if (SHOTS) {
    await page.screenshot({ path: `${SHOTS}/mail-health-after-reconnect.png`, animations: "disabled" });
  }
});
