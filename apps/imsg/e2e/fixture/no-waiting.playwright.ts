import type { Page, Route } from "@playwright/test";
import { expect, openView, test, viewCount } from "../fixtures/desk";

/**
 * Rung 10 (criterion 15, waits): every user-visible action changes the UI immediately even when the
 * server takes 1,000 ms to answer, and rolls back visibly with a toast if the server refuses.
 */

const SERVER_DELAY_MS = 1_000;

async function continueHeld(route: Route): Promise<void> {
  await route.continue().catch((error: unknown) => {
    const message = String(error);
    if (message.includes("Route is already handled") || message.includes("Target page, context or browser has been closed") || message.includes("Target closed")) {
      return;
    }
    throw error;
  });
}

async function interceptConvex(
  page: Page,
  rule: (name: string, args: Record<string, unknown>) => "delay" | "refuse" | "pass",
): Promise<() => Promise<void>> {
  const pending = new Set<{ timer: ReturnType<typeof setTimeout>; flush: () => void }>();
  const inFlight = new Set<Promise<void>>();
  const sleep = (ms: number) => new Promise<void>((resolve) => {
    const entry = {
      timer: setTimeout(() => {
        pending.delete(entry);
        resolve();
      }, ms),
      flush: () => {
        clearTimeout(entry.timer);
        pending.delete(entry);
        resolve();
      },
    };
    pending.add(entry);
  });
  const onClose = () => {
    for (const entry of [...pending]) entry.flush();
  };
  page.once("close", onClose);
  const handler = async (route: Route) => {
    const work = (async () => {
      const body = route.request().postDataJSON() as { name?: string; args?: Record<string, unknown> } | null;
      const action = body?.name ? rule(body.name, body.args ?? {}) : "pass";
      if (action === "delay") {
        await sleep(SERVER_DELAY_MS);
        await continueHeld(route);
        return;
      }
      if (action === "refuse") {
        await sleep(250);
        await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "Server refused" }) }).catch(() => undefined);
        return;
      }
      await continueHeld(route);
    })();
    inFlight.add(work);
    try { await work; } finally { inFlight.delete(work); }
  };
  await page.route("**/__fixture/convex", handler);
  return async () => {
    page.off("close", onClose);
    for (const entry of [...pending]) entry.flush();
    await Promise.allSettled([...inFlight]);
    await page.unroute("**/__fixture/convex", handler);
  };
}

/** Starts an in-page clock on pointerdown or keydown and resolves at the first rAF where `predicateSource` holds. */
async function armClock(page: Page, eventType: "pointerdown" | "keydown", predicateSource: string): Promise<void> {
  await page.evaluate(([type, source]) => {
    const win = window as unknown as { __nwInputAt?: number; __nwShownAt?: number };
    win.__nwInputAt = undefined;
    win.__nwShownAt = undefined;
    const check = new Function(`return (${source})()`) as () => boolean;
    addEventListener(type, (event) => { win.__nwInputAt ??= event.timeStamp; }, { capture: true, once: true });
    const poll = (now: number) => {
      if (win.__nwInputAt !== undefined && check()) win.__nwShownAt = now;
      else requestAnimationFrame(poll);
    };
    requestAnimationFrame(poll);
  }, [eventType, predicateSource] as const);
}

async function readClock(page: Page, label: string): Promise<number> {
  const handle = await page.waitForFunction(() => {
    const win = window as unknown as { __nwInputAt?: number; __nwShownAt?: number };
    return win.__nwInputAt !== undefined && win.__nwShownAt !== undefined ? win.__nwShownAt - win.__nwInputAt : false;
  }, undefined, { timeout: 5_000 });
  const ms = Number(await handle.jsonValue());
  console.log(`[no-waiting] ${label}: ${ms.toFixed(1)} ms`);
  expect(ms, `${label} painted before the ${SERVER_DELAY_MS} ms server reply`).toBeLessThan(SERVER_DELAY_MS / 2);
  return ms;
}

const row = (page: Page, name: string) => page.getByTestId("conversation-row").filter({ hasText: name });
const menu = (page: Page) => page.getByRole("dialog");

test("snooze, unsnooze, follow up, and clear follow-up update before a 1 s server and roll back on refusal", async ({ desk }) => {
  const page = desk.page;
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await openView(page, "To review");
  await expect(row(page, "Alex Rivera")).toBeVisible();
  const beforeNeeds = await viewCount(page, "To review");

  // 1. Snooze with 1 s delay: To review count drops immediately (row animates out over ~600 ms).
  let mode: "delay" | "refuse" = "delay";
  let unroute = await interceptConvex(page, (name) => (name === "comma/later:snooze" ? mode : "pass"));
  await row(page, "Alex Rivera").click({ button: "right" });
  await menu(page).getByText("Later…", { exact: true }).click();
  await armClock(page, "pointerdown", `() => document.querySelector('[aria-label="To review, ${beforeNeeds - 1}"]') !== null`);
  await menu(page).getByText("Tomorrow 9am", { exact: true }).click();
  await readClock(page, "snooze");
  await unroute();
  await expect(row(page, "Alex Rivera")).toHaveCount(0, { timeout: 5_000 });

  // Switch to Snoozed view and confirm Alex is listed.
  await page.getByRole("button", { name: /^View, / }).click();
  await page.getByRole("option").filter({ hasText: /Snoozed/ }).click();
  await expect(row(page, "Alex Rivera")).toBeVisible();

  // 2. Refused unsnooze: Snoozed count drops to 0 immediately, then rolls back to 1 with error toast.
  mode = "refuse";
  unroute = await interceptConvex(page, (name) => (name === "comma/later:unsnooze" ? mode : "pass"));
  await row(page, "Alex Rivera").click({ button: "right" });
  await menu(page).getByText("Snoozed…", { exact: true }).click();
  await armClock(page, "pointerdown", `() => document.querySelector('[aria-label="Snoozed, 0"]') !== null`);
  await menu(page).getByText("Unsnooze", { exact: true }).click();
  await readClock(page, "unsnooze (before refusal)");
  await expect(page.locator('[aria-label="Snoozed, 1"]')).toBeVisible({ timeout: 5_000 });
  await expect(row(page, "Alex Rivera")).toBeVisible();
  await expect(page.getByText("Couldn't unsnooze. Try again.")).toBeVisible();
  await unroute();

  // 3. Delayed unsnooze: Snoozed count drops to 0 before the 1 s reply.
  mode = "delay";
  unroute = await interceptConvex(page, (name) => (name === "comma/later:unsnooze" ? mode : "pass"));
  await row(page, "Alex Rivera").click({ button: "right" });
  await menu(page).getByText("Snoozed…", { exact: true }).click();
  await armClock(page, "pointerdown", `() => document.querySelector('[aria-label="Snoozed, 0"]') !== null`);
  await menu(page).getByText("Unsnooze", { exact: true }).click();
  await readClock(page, "unsnooze");
  await unroute();
  await expect(row(page, "Alex Rivera")).toHaveCount(0, { timeout: 5_000 });

  // 4. Follow up & Clear follow-up on Jordan Lee (last message is from me).
  await openView(page, "All");
  await row(page, "Jordan Lee").click();
  await page.keyboard.press("Meta+i");
  await expect(page.getByTestId("details-later")).toBeVisible();

  mode = "delay";
  unroute = await interceptConvex(page, (name) => (name === "comma/later:setFollowUp" || name === "comma/later:clearFollowUp" ? mode : "pass"));
  await row(page, "Jordan Lee").click({ button: "right" });
  await menu(page).getByText("Follow up…", { exact: true }).click();
  await armClock(page, "pointerdown", `() => document.querySelector('[data-testid="details-later"]')?.textContent?.includes("Change follow-up") ?? false`);
  await menu(page).getByText("In 2 days", { exact: true }).click();
  await readClock(page, "follow-up");
  await page.waitForTimeout(1_200);

  await row(page, "Jordan Lee").click({ button: "right" });
  await menu(page).getByText("Follow up…", { exact: true }).click();
  await armClock(page, "pointerdown", `() => !(document.querySelector('[data-testid="details-later"]')?.textContent?.includes("Change follow-up") ?? false)`);
  await menu(page).getByText("Clear follow-up", { exact: true }).click();
  await readClock(page, "clear-follow-up");
  await unroute();
  await page.waitForTimeout(1_200);

  // 5. Refused follow-up: appears in details-later immediately, then rolls back with toast.
  mode = "refuse";
  unroute = await interceptConvex(page, (name) => (name === "comma/later:setFollowUp" ? mode : "pass"));
  await row(page, "Jordan Lee").click({ button: "right" });
  await menu(page).getByText("Follow up…", { exact: true }).click();
  await armClock(page, "pointerdown", `() => document.querySelector('[data-testid="details-later"]')?.textContent?.includes("Change follow-up") ?? false`);
  await menu(page).getByText("In 2 days", { exact: true }).click();
  await readClock(page, "follow-up (before refusal)");
  await expect(page.getByTestId("details-later")).not.toContainText("Change follow-up", { timeout: 5_000 });
  await expect(page.getByText("Couldn't set the follow-up. Try again.")).toBeVisible();
  await unroute();
});

test("talk items Done updates before a 1 s server and rolls back on refusal", async ({ desk }) => {
  const { page, request } = desk;
  const seed = async (args: Record<string, unknown>) => {
    const res = await request.post("/__fixture/convex", { data: { name: "comma/talkItems:upsert", args } });
    expect(res.ok(), await res.text()).toBe(true);
  };
  await seed({
    chatGuid: desk.chats.needs,
    bot: "ops",
    itemId: "nw-arrival",
    why: "Confirm final arrival time",
    due: "2026-08-20",
  });
  await seed({
    personId: "person-nw-erin",
    displayName: "Erin Williams",
    phone: "+15550109999",
    bot: "finance",
    itemId: "nw-payout",
    why: "Confirm W-9 and payout method",
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await openView(page, "To talk to");
  await expect.poll(() => viewCount(page, "To talk to")).toBe(2);

  // 1. Refused Done on person-only entry: detail clears and count drops to 1 immediately, then restores to 2 with toast.
  const erinRow = page.getByTestId("talk-person-row").filter({ hasText: "Erin Williams" });
  await erinRow.click();
  const detail = page.getByTestId("talk-person-detail");
  await expect(detail).toBeVisible();

  let unroute = await interceptConvex(page, (name) => (name === "comma/talkItems:markDone" ? "refuse" : "pass"));
  await armClock(page, "pointerdown", `() => document.querySelector('[aria-label="To talk to, 1"]') !== null && !document.querySelector('[data-testid="talk-person-detail"]')`);
  await detail.getByRole("button", { name: "Done", exact: true }).click();
  await readClock(page, "talk-item-done (before refusal)");
  await expect(page.locator('[aria-label="To talk to, 2"]')).toBeVisible({ timeout: 5_000 });
  await expect(erinRow).toBeVisible();
  await expect(page.getByText("Couldn't mark done. Try again.")).toBeVisible();
  await unroute();

  // 2. Delayed Done on person-only entry: detail clears and count drops to 1 before the 1 s reply.
  await erinRow.click();
  await expect(detail).toBeVisible();
  unroute = await interceptConvex(page, (name) => (name === "comma/talkItems:markDone" ? "delay" : "pass"));
  await armClock(page, "pointerdown", `() => document.querySelector('[aria-label="To talk to, 1"]') !== null && !document.querySelector('[data-testid="talk-person-detail"]')`);
  await detail.getByRole("button", { name: "Done", exact: true }).click();
  await readClock(page, "talk-item-done (person detail)");
  await unroute();
  await page.waitForTimeout(1_200);

  // 3. Delayed Done in thread talk strip: disappears before the 1 s reply.
  await openView(page, "To review");
  await row(page, "Alex Rivera").click();
  const strip = page.getByTestId("talk-strip");
  await expect(strip).toBeVisible();
  unroute = await interceptConvex(page, (name) => (name === "comma/talkItems:markDone" ? "delay" : "pass"));
  await armClock(page, "pointerdown", `() => !document.querySelector('[data-testid="talk-strip"]')`);
  await strip.getByRole("button", { name: "Done: Confirm final arrival time", exact: true }).click();
  await readClock(page, "talk-item-done (thread strip)");
  await unroute();
});

test("custom schedule Save and scheduled edit update before a 1 s server and roll back on refusal", async ({ desk }) => {
  const page = desk.page;
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await openView(page, "To review");
  await row(page, "Alex Rivera").click();
  const composer = page.getByPlaceholder("iMessage");
  await composer.fill("Doors at 8");
  await page.getByRole("button", { name: "Send later" }).click();
  await page.getByText("Choose Date & Time…", { exact: true }).click();
  await expect(page.getByRole("button", { name: "Save schedule" })).toBeVisible();

  // 1. Custom schedule Save with 1 s server delay: composer clears and confirms immediately (OverlayShell fades out separately).
  let unroute = await interceptConvex(page, (name) => (name === "comma/outbox:enqueue" ? "delay" : "pass"));
  await armClock(page, "pointerdown", `() => document.querySelector('textarea[placeholder="iMessage"]')?.value === ""`);
  await page.getByRole("button", { name: "Save schedule" }).click();
  await readClock(page, "custom-schedule-save");
  await unroute();
  await page.waitForTimeout(1_200);

  // Open Scheduled view and verify the scheduled message landed.
  await page.getByRole("button", { name: /^Scheduled/ }).click();
  await expect(page.getByText("Doors at 8")).toBeVisible({ timeout: 5_000 });

  // 2. Edit scheduled message with 1 s delay: list updates to "Doors at 9" immediately after editor closes.
  // Click the left edge of the text so the right-aligned hover action pill cannot intercept the center of the row.
  await page.getByText("Doors at 8", { exact: true }).click({ position: { x: 8, y: 12 } });
  const editInput = page.getByPlaceholder("Message", { exact: true });
  await editInput.fill("Doors at 9");
  unroute = await interceptConvex(page, (name) => (name === "comma/outbox:enqueue" ? "delay" : "pass"));
  const editSaved = page.waitForResponse((response) => {
    if (!response.url().includes("/__fixture/convex")) return false;
    const body = response.request().postDataJSON() as { name?: string; args?: { payload?: { kind?: string } } } | null;
    return body?.name === "comma/outbox:enqueue" && body.args?.payload?.kind === "editScheduled";
  });
  // Check leaf <div> text (RNW <Text>) so <textarea> defaultValue cannot false-positive without waiting for OverlayShell's fade-out unmount.
  await armClock(page, "pointerdown", `() => [...document.querySelectorAll("div")].some((el) => el.childElementCount === 0 && el.textContent === "Doors at 9")`);
  await page.getByRole("button", { name: "Save schedule" }).click();
  await readClock(page, "edit-scheduled-save");
  await unroute();
  await editSaved;
  await expect(editInput).toHaveCount(0, { timeout: 5_000 });
  await expect(page.getByText("Doors at 9", { exact: true })).toBeVisible({ timeout: 5_000 });

  // 3. Refused scheduled edit rolls back to "Doors at 9" with error toast.
  unroute = await interceptConvex(page, (name) => (name === "comma/outbox:enqueue" ? "refuse" : "pass"));
  await page.getByText("Doors at 9", { exact: true }).click({ position: { x: 8, y: 12 } });
  await page.getByPlaceholder("Message", { exact: true }).fill("Should roll back");
  await armClock(page, "pointerdown", `() => [...document.querySelectorAll("div")].some((el) => el.childElementCount === 0 && el.textContent === "Should roll back")`);
  await page.getByRole("button", { name: "Save schedule" }).click();
  await readClock(page, "edit-scheduled-save (before refusal)");
  await expect(page.getByText("Doors at 9")).toBeVisible({ timeout: 5_000 });
  await expect(page.getByText("Should roll back")).toHaveCount(0);
  await unroute();
});

test("group Details add participant updates before a 1 s server and rolls back on refusal", async ({ desk }) => {
  const page = desk.page;
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await openView(page, "All");
  await row(page, "Launch Crew").click();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("Meta+i");
  await expect(page.getByText("Members", { exact: true })).toBeVisible();

  // 1. Refused add participant: appears immediately, then rolls back with toast and restores input.
  let unroute = await interceptConvex(page, (name) => (name === "comma/outbox:enqueue" ? "refuse" : "pass"));
  await page.getByRole("button", { name: "Add person" }).click();
  const input = page.getByPlaceholder("Phone number or email");
  await input.fill("+15550199999");
  await armClock(page, "keydown", `() => document.body.textContent?.includes("(555) 019-9999") ?? false`);
  await input.press("Enter");
  await readClock(page, "add-participant (before refusal)");
  await expect(page.getByPlaceholder("Phone number or email")).toHaveValue("+15550199999", { timeout: 5_000 });
  await unroute();

  // 2. Delayed add participant: appears before the 1 s reply.
  unroute = await interceptConvex(page, (name) => (name === "comma/outbox:enqueue" ? "delay" : "pass"));
  await armClock(page, "keydown", `() => document.body.textContent?.includes("(555) 019-9999") && !document.querySelector('input[placeholder="Phone number or email"]')`);
  await page.getByPlaceholder("Phone number or email").press("Enter");
  await readClock(page, "add-participant");
  await unroute();
});

test("Mail archive and core triage/messaging actions update before a 1 s server", async ({ desk }) => {
  const page = desk.page;
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await openView(page, "To review");
  const beforeNeeds = await viewCount(page, "To review");

  // Core triage: Settle (⌘E) and Undo (⌘Z) on an unresponded thread with 1 s delay
  await row(page, "Alex Rivera").click();
  let unroute = await interceptConvex(page, (name) => (name === "comma/triage:settle" || name === "comma/triage:unsettle" ? "delay" : "pass"));
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await armClock(page, "keydown", `() => document.querySelector('[aria-label="To review, ${beforeNeeds - 1}"]') !== null`);
  await page.keyboard.press("Meta+e");
  await readClock(page, "settle");
  await page.waitForTimeout(1_200);

  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await armClock(page, "keydown", `() => document.querySelector('[aria-label="To review, ${beforeNeeds}"]') !== null`);
  await page.keyboard.press("Meta+Shift+z");
  await readClock(page, "undo-triage");
  await unroute();
  await page.waitForTimeout(1_200);

  // Core messaging: Send text with 1 s delay
  await row(page, "Alex Rivera").click();
  const composer = page.getByPlaceholder("iMessage");
  await composer.fill("Heading over now");
  unroute = await interceptConvex(page, (name) => (name === "comma/outbox:enqueue" ? "delay" : "pass"));
  await armClock(page, "keydown", `() => document.querySelector('[data-testid="thread-view"]')?.textContent?.includes("Heading over now") ?? false`);
  await composer.press("Enter");
  await readClock(page, "send-text");
  await unroute();

  // Mail archive & Move to Inbox with 1 s delay
  await page.goto("/mail", { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Sam Lee, Load-in for Saturday" }).click();
  const reader = page.getByTestId("email-reader");
  await expect(reader.getByTestId("email-card")).toHaveCount(2);

  unroute = await interceptConvex(page, (name) => (name === "comma/triage:settle" || name === "comma/triage:unsettle" ? "delay" : "pass"));
  await armClock(page, "pointerdown", `() => !document.querySelector('[data-testid="mail-list"]')?.textContent?.includes("Load-in for Saturday")`);
  await reader.getByRole("button", { name: "Archive" }).click();
  await readClock(page, "mail-archive");
  await page.waitForTimeout(1_200);

  await armClock(page, "pointerdown", `() => document.querySelector('[data-testid="mail-list"]')?.textContent?.includes("Load-in for Saturday") ?? false`);
  await reader.getByRole("button", { name: "Move to Inbox" }).click();
  await readClock(page, "mail-move-to-inbox");
  await unroute();
});
