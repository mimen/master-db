import { expect, spyOn, test } from "bun:test";
import { createApp } from "../app";
import { ChatCommands } from "../commands";
import { ContactBook } from "../contacts";
import { FakeBlueBubbles } from "../bluebubbles-fake";
import type { Config } from "../config";
import { OverlayDb } from "../db";
import { FakeIngest } from "./fake-ingest";
import { startBridge } from "./index";

const CHAT = "iMessage;-;+15550001111";
const config: Config = {
  bbUrl: "fixture://bb", bbPassword: "fixture", hostname: "127.0.0.1", port: 0, dbPath: ":memory:",
  convexSiteUrl: "http://convex.test", commaBridgeSecret: "test", appleContactsIngestSecret: null,
  convexCloudUrl: null, identityKey: null,
};
function fixture() {
  const bb = new FakeBlueBubbles({ chats: [{ guid: CHAT, participants: [{ address: "+15550001111" }],
    messages: [{ guid: "m1", originalROWID: 1, text: "hello", dateCreated: Date.now() }] }] });
  const db = new OverlayDb(":memory:");
  const ingest = new FakeIngest();
  const contacts = new ContactBook(bb);
  const commands = new ChatCommands(bb, contacts);
  return { config, bb, db, ingest, commands, chatDbPath: "/nonexistent/chat.db", avatarDirectory: "/nonexistent/comma-avatar-fixture" };
}

test("bridge is off without a secret or with background services disabled", async () => {
  for (const override of [{ config: { ...config, commaBridgeSecret: null } }, { backgroundServices: false }]) {
    const deps = { ...fixture(), ...override };
    const bridge = startBridge(deps);
    try {
      deps.bb.emit({ kind: "new-message", message: { guid: "m1" } });
      await bridge.flush();
      expect(bridge.health()).toEqual({ enabled: false, lastEventAt: null, lastReconcileAt: null, cursor: 0, pending: 0, outbox: { inFlight: 0, lastExecutedAt: null }, media: null, photos: { matched: 0, pending: 0, uploadedThisRun: 0 } });
      expect(deps.ingest.calls).toEqual([]);
      expect(deps.bb.calls.queryChats).toBe(0);
    } finally { bridge.stop(); }
  }
});

test("startup wires each mirror, reports health, and stops all subscriptions", async () => {
  const deps = fixture();
  const bridge = startBridge(deps);
  try {
    await bridge.flush();
    expect(bridge.health()).toMatchObject({ enabled: true, cursor: 1, pending: 0 });
    expect(bridge.health().lastReconcileAt).toBeGreaterThan(0);
    const kinds = deps.ingest.calls.map((call) => call.kind);
    for (const kind of ["conversations", "messages", "sync", "scheduled"] as const) expect(kinds).toContain(kind);
    deps.bb.emit({ kind: "updated-message", message: { guid: "m1", dateRead: Date.now() } });
    await bridge.flush();
    expect(bridge.health().lastEventAt).toBeGreaterThan(0);
    bridge.stop();
    const before = deps.ingest.calls.length;
    deps.bb.emit({ kind: "group-changed" });
    bridge.scheduledChanged();
    await bridge.flush();
    expect(deps.ingest.calls).toHaveLength(before);
  } finally { bridge.stop(); }
});

test("bridge failures and misconfiguration cannot throw into startup", async () => {
  const log = spyOn(console, "error").mockImplementation(() => {});
  for (const missingUrl of [false, true]) {
    const deps = fixture();
    deps.ingest.fail = "conversations";
    const bridge = startBridge({ ...deps, config: { ...config, convexSiteUrl: missingUrl ? null : config.convexSiteUrl } });
    try {
      await bridge.flush();
      expect(bridge.health().enabled).toBe(true);
      expect(bridge.health().pending).toBeGreaterThan(0);
      expect(log).toHaveBeenCalled();
    } finally { bridge.stop(); }
  }
  log.mockRestore();
});

test("health reports bridge progress without waiting on Convex", async () => {
  const deps = fixture();
  const identity = { refresh: async () => {}, start() {}, stop() {}, search: () => [] };
  const { app, dispose } = await createApp({ ...deps, identity, bridgeIngest: deps.ingest, bridgeChatDbPath: deps.chatDbPath, bridgeAvatarDirectory: deps.avatarDirectory });
  async function settled() {
    for (let i = 0; i < 100; i++) {
      const health = await (await app.request("/api/health")).json() as { commaBridge: { pending: number; enabled: boolean } };
      expect(health.commaBridge.enabled).toBe(true);
      if (health.commaBridge.pending === 0) return;
      await Bun.sleep(10);
    }
    throw new Error("Bridge did not settle");
  }
  try {
    await settled();
    expect(deps.ingest.calls.map((call) => call.kind)).toContain("conversations");
    expect(deps.ingest.calls.map((call) => call.kind)).toContain("scheduled");
  } finally { dispose(); }
});

test("status reports connected false with fixed detail when BlueBubbles socket is disconnected", async () => {
  const deps = fixture();
  Object.defineProperty(deps.bb, "isSocketConnected", { value: false, configurable: true });
  const bridge = startBridge({ ...deps, config });
  try {
    await bridge.flush();
    const statuses = deps.ingest.calls
      .filter((call) => call.kind === "ephemeral")
      .map((call) => (call.body as { state: { connected: boolean; detail?: string } }).state);
    expect(statuses.at(-1)).toMatchObject({ connected: false, detail: "BlueBubbles stream disconnected" });
  } finally { bridge.stop(); }
});

test("stop() during in-flight account startup prevents background modules from starting", async () => {
  const deps = fixture();
  let releaseAccount: (id: string) => void = () => {};
  const origPost = deps.ingest.post.bind(deps.ingest);
  deps.ingest.post = (async (kind: Parameters<typeof origPost>[0], body: Parameters<typeof origPost>[1]) => {
    if (kind === "account") return new Promise((resolve) => { releaseAccount = resolve as (id: string) => void; });
    return origPost(kind, body);
  }) as typeof deps.ingest.post;
  const bridge = startBridge({ ...deps, config });
  await Bun.sleep(5);
  bridge.stop();
  releaseAccount("acct-1");
  await bridge.flush();
  expect(deps.ingest.calls.some((call) => call.kind === "conversations" || call.kind === "ephemeral")).toBe(false);
});
