import { expect, test } from "../fixtures/desk";

test("Settings connects Slack in a new tab and disconnects it after a confirm", async ({ desk }) => {
  const page = desk.page;
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.getByText("Alex Rivera", { exact: true }).first()).toBeVisible();
  await page.getByRole("button", { name: "Settings", exact: true }).first().click();

  await expect(page.getByRole("heading", { name: "Accounts" })).toBeVisible();
  const account = (name: string) => page.getByRole("group", { name, exact: true });
  await expect(account("iMessage")).toContainText("Connected");
  await expect(account("Slack").getByRole("button", { name: "Connect Slack", exact: true })).toBeVisible();

  const tab = page.context().waitForEvent("page");
  await page.getByRole("button", { name: "Connect Slack", exact: true }).click();
  const consent = await tab;
  await expect(consent.getByText("Slack is connected. You can close this tab.")).toBeVisible();
  await consent.close();

  await expect(account("Slack").getByText("AUF", { exact: true })).toBeVisible();
  await page.screenshot({ path: "/tmp/comma-settings-slack-connected.png", animations: "disabled" });

  await page.getByRole("button", { name: "Disconnect Slack", exact: true }).click();
  await page.getByText("Disconnect", { exact: true }).last().click();
  await expect(page.getByText("AUF. Not connected.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Reconnect Slack", exact: true })).toBeVisible();
});

test("Settings connects Gmail in a new tab and disconnects it after a confirm", async ({ desk }) => {
  const page = desk.page;
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.getByText("Alex Rivera", { exact: true }).first()).toBeVisible();
  await page.getByRole("button", { name: "Settings", exact: true }).first().click();
  const gmail = page.getByRole("group", { name: "Gmail", exact: true });
  await expect(gmail.getByRole("button", { name: "Connect Gmail", exact: true })).toBeVisible();

  const tab = page.context().waitForEvent("page");
  await page.getByRole("button", { name: "Connect Gmail", exact: true }).click();
  const consent = await tab;
  await expect(consent.getByText("Gmail is connected. You can close this tab.")).toBeVisible();
  await consent.close();

  await expect(gmail.getByText("milad@afternoonumbrellafriends.com", { exact: true })).toBeVisible();
  await page.screenshot({ path: "/tmp/comma-settings-gmail-connected.png", animations: "disabled" });
  // Slack's row is untouched by Gmail's.
  await expect(page.getByRole("button", { name: "Connect Slack", exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Disconnect Gmail", exact: true }).click();
  await page.getByText("Disconnect", { exact: true }).last().click();
  await expect(page.getByText("milad@afternoonumbrellafriends.com. Not connected.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Reconnect Gmail", exact: true })).toBeVisible();
});

test("a gmail.com mailbox connects beside the AUF one, counts down to its weekly reconnect, and gets its own Mail chip", async ({ desk }) => {
  const page = desk.page;
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.getByText("Alex Rivera", { exact: true }).first()).toBeVisible();
  await page.getByRole("button", { name: "Settings", exact: true }).first().click();
  await expect(page.getByRole("group", { name: "Personal Gmail", exact: true }).getByRole("button", { name: "Connect Personal Gmail", exact: true })).toBeVisible();

  for (const name of ["Connect Gmail", "Connect Personal Gmail"]) {
    const tab = page.context().waitForEvent("page");
    await page.getByRole("button", { name, exact: true }).click();
    await (await tab).close();
  }
  await expect(page.getByText("miladmaaan@gmail.com. Reconnect within 5 days, Google's weekly limit.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Disconnect Gmail", exact: true })).toBeVisible();
  await page.screenshot({ path: "/tmp/comma-settings-personal-gmail.png", animations: "disabled" });

  await page.getByRole("button", { name: "Close settings", exact: true }).click();
  await page.getByRole("button", { name: "Mail", exact: true }).click();
  const mailbox = (name: string) => page.getByRole("button", { name: `Mailbox, ${name}`, exact: true });
  await mailbox("All").click();
  await expect(page.getByRole("menuitem")).toHaveText([/All mailboxes$/, "AUF", "Personal"]);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("mail-list").getByText("Load-in for Saturday")).toBeVisible();
  await mailbox("All").click();
  await page.getByRole("menuitem", { name: "Personal" }).click();
  await expect(page.getByRole("tab", { name: "People, 0" })).toBeVisible();
  await expect(page.getByTestId("mail-list").getByText("Load-in for Saturday")).toHaveCount(0);
  await mailbox("Personal").click();
  await page.getByRole("menuitem", { name: "AUF" }).click();
  await expect(page.getByTestId("mail-list").getByText("Load-in for Saturday")).toBeVisible();
  await page.screenshot({ path: "/tmp/comma-mail-two-mailboxes.png", animations: "disabled" });
});
