import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test, openView } from "../fixtures/desk";

const evidence = process.env.VERIFY_IMSG_EVIDENCE ?? mkdtempSync(join(tmpdir(), "imsg-slack-files-"));
const samplePngBase64 = readFileSync(new URL("./assets/run-of-show.png", import.meta.url)).toString("base64");

test("slack-files: a Slack image draws inline and opens in the lightbox, a file is a tile, and one Slack wouldn't share still shows its name", async ({ desk }) => {
  const page = desk.page;
  await desk.request.post("/__fixture/slack", { data: { seedFiles: true } });
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await openView(page, "All");
  await page.getByTestId("conversation-row").filter({ hasText: "Sam Lee" }).click();

  const thread = page.getByTestId("thread-view");
  await expect(thread.getByText("Flyer and rider for Saturday")).toBeVisible();
  const photo = thread.getByRole("button", { name: "Open photo", exact: true });
  await expect(photo).toBeVisible();
  await expect.poll(() => photo.locator("img").evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0), { message: "the flyer paints from its stored copy" }).toBe(true);
  await expect(thread.getByRole("link", { name: /^rider\.pdf, .+\. Click to download$/ })).toBeVisible();
  await expect(thread.getByLabel(/^partner-deck\.key, .+\. Unavailable$/)).toBeVisible();
  await expect(thread.getByText("Media pending or unavailable")).toHaveCount(0);
  await page.screenshot({ path: join(evidence, "1-slack-files-inline.png") });

  await photo.click();
  await expect(page.getByRole("button", { name: "Close viewer", exact: true })).toBeVisible();
  await expect(page.getByLabel("Media unavailable")).toHaveCount(0);
  const full = page.locator('img[src$="/__fixture/slack-file/flyer.png"]');
  await expect(full, "the bubble's copy and the lightbox's").toHaveCount(2);
  await expect.poll(() => full.last().evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
  await page.screenshot({ path: join(evidence, "2-slack-image-lightbox.png") });
});

test("slack-files: sending a PNG, ZIP and caption together in a Slack DM posts one command and renders inline image and file tile", async ({ desk }) => {
  const page = desk.page;
  const commands: Array<{ kind: string; filename?: string; mimeType?: string; caption?: string; extraFiles?: Array<{ filename: string; mimeType: string }> }> = [];
  page.on("request", (request) => {
    if (!request.url().endsWith("/__fixture/convex")) return;
    const body = request.postDataJSON() as { name: string; args: { payload?: typeof commands[number] } };
    if (body.name === "comma/outbox:enqueue" && body.args.payload?.kind === "sendAttachment") commands.push(body.args.payload);
  });

  await desk.request.post("/__fixture/slack", { data: { seed: true } });
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await openView(page, "All");
  await page.getByTestId("conversation-row").filter({ hasText: "Sam Lee" }).click();

  const thread = page.getByTestId("thread-view");
  await expect(thread).toBeVisible();
  const composer = page.getByPlaceholder("Message Sam Lee");
  await composer.fill("Updated flyer and deliverables");
  await thread.evaluate((node, pngBase64) => {
    const raw = atob(pngBase64);
    const pngBytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) pngBytes[i] = raw.charCodeAt(i);
    const zipBytes = new Uint8Array([0x50, 0x4b, 0x05, 0x06, ...new Array<number>(18).fill(0)]);
    const transfer = new DataTransfer();
    transfer.items.add(new File([pngBytes], "flyer.png", { type: "image/png" }));
    transfer.items.add(new File([zipBytes], "deliverables.zip", { type: "application/zip" }));
    node.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer }));
  }, samplePngBase64);

  await expect(page.getByRole("button", { name: "Remove attachment" })).toHaveCount(2);
  await page.getByRole("button", { name: "Send", exact: true }).click();

  await expect.poll(() => commands.length).toBe(1);
  expect(commands).toEqual([
    expect.objectContaining({
      kind: "sendAttachment",
      filename: "flyer.png",
      mimeType: "image/png",
      caption: "Updated flyer and deliverables",
      extraFiles: [expect.objectContaining({ filename: "deliverables.zip", mimeType: "application/zip" })],
    }),
  ]);

  await expect(thread.getByText("Updated flyer and deliverables", { exact: true })).toBeVisible();
  const photo = thread.getByRole("button", { name: "Open photo", exact: true });
  await expect(photo).toBeVisible();
  await expect.poll(() => photo.locator("img").evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0), { message: "sent PNG renders inline" }).toBe(true);
  await expect(thread.getByRole("link", { name: /^deliverables\.zip, .+\. Click to download$/ })).toBeVisible();
  await page.screenshot({ path: join(evidence, "slack-send-attachments.png"), animations: "disabled" });
});
