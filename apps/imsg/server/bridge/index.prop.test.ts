import { afterEach, describe, expect, spyOn, test } from "bun:test";
import fc from "fast-check";
import type { ConvexClient } from "convex/browser";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BBMessage } from "../bb-types";
import type { Config } from "../config";
import { FakeBlueBubbles } from "../bluebubbles-fake";
import { ChatCommands } from "../commands";
import { ContactBook } from "../contacts";
import { OverlayDb } from "../db";
import { FakeIngest } from "./fake-ingest";
import { startBridge } from "./index";
import type { OutboxRow } from "./outbox";

const CHAT = "iMessage;-;+15550001111";
const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

function makeBridgeDeps(avatarDirectory: string, messages: BBMessage[] = []) {
  const bb = new FakeBlueBubbles({
    chats: [{ guid: CHAT, participants: [{ address: "+15550001111" }], messages }],
  });
  const db = new OverlayDb(":memory:");
  const ingest = new FakeIngest();
  const commands = new ChatCommands(bb, new ContactBook(bb));
  const outboxClient = { onUpdate: () => () => {}, close: async () => {} } as unknown as ConvexClient;
  const config: Config = {
    port: 0,
    hostname: "127.0.0.1",
    bbUrl: "http://bb.test",
    bbPassword: "pw",
    dbPath: ":memory:",
    convexSiteUrl: "https://convex.test",
    convexCloudUrl: "https://convex.test",
    commaBridgeSecret: "secret",
    appleContactsIngestSecret: null,
    identityKey: null,
  };
  return { config, bb, db, ingest, commands, outboxClient, chatDbPath: "/nonexistent/chat.db", avatarDirectory };
}

describe("startBridge wiring property tests and bug history", () => {
  // Bug history: 35b1ad08 — refresh Scheduled when an outgoing live message lands (and not on inbound-only bursts).
  test("[35b1ad08] outgoing live messages trigger a Scheduled refresh while inbound-only bursts do not", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const log = spyOn(console, "log").mockImplementation(() => {});
    try {
      await fc.assert(
        fc.asyncProperty(
          fc.array(fc.boolean(), { minLength: 1, maxLength: 6 }),
          async (fromMeFlags) => {
            const messages: BBMessage[] = fromMeFlags.map((isFromMe, idx) => ({
              guid: `live-${idx}`,
              originalROWID: 10 + idx,
              text: `msg-${idx}`,
              dateCreated: Date.now() - 10_000 + idx,
              isFromMe,
              chats: [{ guid: CHAT }],
            }));
            const deps = makeBridgeDeps("/nonexistent/isolated-avatars", messages);
            const bridge = startBridge(deps);
            try {
              await bridge.flush();
              const beforeScheduled = deps.ingest.calls.filter((c) => c.kind === "scheduled").length;
              // Emit a fresh burst whose ROWIDs have not been posted yet.
              const fresh: BBMessage[] = fromMeFlags.map((isFromMe, idx) => ({
                guid: `burst-${idx}`,
                originalROWID: 100 + idx,
                text: `burst-${idx}`,
                dateCreated: Date.now() + idx,
                isFromMe,
                chats: [{ guid: CHAT }],
              }));
              for (const m of fresh) {
                deps.bb.appendMessage(CHAT, m);
                deps.bb.emit({ kind: "new-message", message: m });
              }
              await bridge.flush();
              const afterScheduled = deps.ingest.calls.filter((c) => c.kind === "scheduled").length;
              const hadOutgoing = fromMeFlags.some(Boolean);
              expect(afterScheduled - beforeScheduled).toBe(hadOutgoing ? 1 : 0);
            } finally {
              bridge.stop();
            }
          },
        ),
        { numRuns: 20 },
      );
    } finally {
      warn.mockRestore();
      log.mockRestore();
    }
  });

  // Bug history: f4419ce7 (handler wiring into startBridge outbox) + 928f1475 (isolated avatarDirectory).
  test("[f4419ce7][928f1475] startBridge wires custom handlers into outbox and isolates PhotoMirror to avatarDirectory", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const log = spyOn(console, "log").mockImplementation(() => {});
    try {
      await fc.assert(
        fc.asyncProperty(
          fc.integer({ min: 0, max: 5 }),
          fc.stringMatching(/^[a-z0-9]{3,10}$/),
          async (avatarCount, customText) => {
            const dir = await mkdtemp(join(tmpdir(), "comma-bridge-iso-"));
            dirs.push(dir);
            for (let i = 0; i < avatarCount; i++) {
              await Bun.write(join(dir, `user${i}@example.com.img`), new Uint8Array([0xff, 0xd8, 0xff, 0xe0, i]));
            }
            const deps = makeBridgeDeps(dir);
            const handledKeys: string[] = [];
            deps.ingest.outboxRows.push({
              _id: "r1",
              _creationTime: 1,
              clientKey: customText,
              conversationId: deps.ingest.id,
              route: { platform: "imessage", chatGuid: CHAT },
              payload: { kind: "markRead" },
              claimToken: "tok-1",
              status: "claimed",
              attempts: 1,
              leaseUntil: Date.now() + 60_000,
              createdAt: 1,
              updatedAt: 1,
            } as OutboxRow);
            const bridge = startBridge({
              ...deps,
              handlers: {
                markRead: {
                  execute: async (ctx) => {
                    handledKeys.push(ctx.row.clientKey);
                    return { kind: "markRead", ok: true };
                  },
                },
              },
            });
            try {
              await bridge.flush();
              expect(handledKeys).toEqual([customText]);
              expect(bridge.health().photos).toEqual({
                matched: avatarCount,
                pending: 0,
                uploadedThisRun: avatarCount,
              });
            } finally {
              bridge.stop();
            }
          },
        ),
        { numRuns: 15 },
      );
    } finally {
      warn.mockRestore();
      log.mockRestore();
    }
  });
});
