import { Database } from "bun:sqlite";
import { mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "../../server/app";
import type { Config } from "../../server/config";
import { OverlayDb } from "../../server/db";
import { FixtureAi } from "./ai";
import { fixtureMessageWindow, registerConvexFixture } from "./convex";
import { FixtureBlueBubbles, type FaultableMethod } from "./fake-bluebubbles";
import { FIXTURE_NOW, FixtureIdentity, fixtureSeed } from "./world";

const fixtureDirectory = dirname(fileURLToPath(import.meta.url));
const port = Number(Bun.env.IMSG_FIXTURE_PORT ?? 8399);
// One database per port, so an A/B pair (IMSG_FIXTURE_DIST serves the other build) never shares one.
const runtimeDirectory = join(fixtureDirectory, ".runtime", String(port));
const dbPath = join(runtimeDirectory, "overlay.db");

mkdirSync(runtimeDirectory, { recursive: true });
for (const suffix of ["", "-shm", "-wal"]) rmSync(`${dbPath}${suffix}`, { force: true });

const originalDateNow = Date.now;
Date.now = () => FIXTURE_NOW;

const config: Config = {
  bbUrl: "fixture://bluebubbles",
  bbPassword: "fixture-only",
  hostname: "127.0.0.1",
  port,
  dbPath,
  convexSiteUrl: null,
  appleContactsIngestSecret: null,
  convexCloudUrl: null,
  identityKey: null,
};

const bb = new FixtureBlueBubbles(fixtureSeed());
const db = new OverlayDb(dbPath);
const identity = new FixtureIdentity();

function seedOverlay(): void {
  const seed = fixtureSeed();
  for (const chat of seed.chats) {
    const last = chat.messages.at(-1);
    if (!last || last.isFromMe) continue;
    for (const selectedModel of ["opus", "terra"] as const) {
      db.setSuggestionCache({
        conversation_id: chat.guid,
        selected_model: selectedModel,
        anchor_guid: last.guid,
        recipe_version: 3,
        voice_revision: 0,
        edit_revision: 0,
        payload: JSON.stringify({
          recipeVersion: 3,
          selectedModel,
          servedModel: selectedModel,
          fallback: false,
          noReply: false,
          suggestions: [{
            id: `fixture-${selectedModel}-${last.guid}`,
            kind: "text",
            strategy: "clarify",
            vibe: "curious",
            text: "what time works?",
            reaction: null,
            targetMessageGuid: null,
            targetMessagePreview: null,
            targetPartIndex: null,
          }],
        }),
      });
    }
  }
}

function resetOverlay(): void {
  const sqlite = new Database(dbPath);
  try {
    sqlite.exec("PRAGMA busy_timeout = 5000");
    const tables = [
      "attachment_transcript",
      "ai_meta",
      "suggestion_result_cache",
      "suggestion_feedback",
    ];
    sqlite.transaction(() => {
      for (const table of tables) sqlite.exec(`DELETE FROM ${table}`);
    })();
  } finally {
    sqlite.close();
  }
  seedOverlay();
}

seedOverlay();

const faultableMethods = new Set<FaultableMethod>([
  "connect",
  "queryChats",
  "chatMessages",
  "queryMessages",
  "messageWithReactions",
  "sendText",
  "sendAttachment",
  "react",
  "markRead",
  "setTyping",
  "unsend",
  "edit",
  "createChat",
  "sendAudio",
  "sendAttachmentWithCaption",
  "renameGroup",
  "addParticipant",
  "removeParticipant",
  "leaveGroup",
  "deleteChat",
  "deleteMessage",
  "contacts",
  "getChat",
  "attachmentMeta",
  "downloadAttachment",
  "listScheduledMessages",
  "createScheduledMessage",
  "updateScheduledMessage",
  "deleteScheduledMessage",
  "createFaceTimeLink",
]);

const ai = new FixtureAi(db, identity, { bb, gatewayUrl: `http://${config.hostname}:${port}/__fixture/model` });
const modelSuggestions = JSON.stringify({
  noReply: false,
  suggestions: [{ kind: "text", strategy: "clarify", vibe: "curious", text: "what time works?", reaction: "none", targetMessageGuid: "", targetPartIndex: 0, basisMessageGuids: [], decisionOption: false, introducesCommitment: false }],
  event: { found: false, title: "", start: "", durationMinutes: 0, location: "" },
});

const { app, dispose } = await createApp({
  config,
  bb,
  db,
  now: () => FIXTURE_NOW,
  names: identity,
  identity,
  backgroundServices: false,
  staticRoot: Bun.env.IMSG_FIXTURE_DIST ?? join(fixtureDirectory, "dist"),
  configureFixtureRoutes: (fixtureApp, controls) => {
    const resetConvex = registerConvexFixture(fixtureApp, { ...controls, ai }, bb, db, identity, {
      "comma/history:messageWindow": (args) => fixtureMessageWindow(bb, identity, args),
    });
    let lastModelRequest: unknown = null;
    fixtureApp.get("/__fixture/identity", (c) => c.json({
      nonce: Bun.env.IMSG_FIXTURE_NONCE ?? null,
      port,
    }));
    fixtureApp.post("/__fixture/reset", (c) => {
      bb.reset(fixtureSeed());
      ai.modelDelayMs = null;
      lastModelRequest = null;
      resetOverlay();
      resetConvex();
      return c.json({ ok: true, now: FIXTURE_NOW });
    });

    fixtureApp.post("/__fixture/receive", async (c) => {
      const body = (await c.req.json()) as { chatGuid?: string; text?: string; handle?: string };
      if (!body.chatGuid || !body.text?.trim()) {
        return c.json({ error: "chatGuid and text are required" }, 400);
      }
      const message = bb.receiveMessage(body.chatGuid, body.text.trim(), body.handle);
      return c.json({ ok: true, message });
    });

    fixtureApp.post("/__fixture/tapback", async (c) => {
      const body = (await c.req.json()) as { chatGuid?: string; targetGuid?: string; reaction?: string; handle?: string };
      if (!body.chatGuid || !body.targetGuid || !body.reaction) {
        return c.json({ error: "chatGuid, targetGuid and reaction are required" }, 400);
      }
      const handle = body.handle ?? body.chatGuid.split(";").at(-1) ?? "";
      const message = bb.receiveTapback(body.chatGuid, body.targetGuid, body.reaction, handle);
      return c.json({ ok: true, message });
    });

    fixtureApp.post("/__fixture/emoji-reactions", async (c) => {
      const body = (await c.req.json()) as { enabled?: boolean | null };
      bb.setEmojiReactions(body.enabled ?? null);
      return c.json({ ok: true });
    });

    fixtureApp.post("/__fixture/typing", async (c) => {
      const body = (await c.req.json()) as { chatGuid?: string; display?: boolean };
      if (!body.chatGuid || typeof body.display !== "boolean") {
        return c.json({ error: "chatGuid and display are required" }, 400);
      }
      bb.receiveTyping(body.chatGuid, body.display);
      return c.json({ ok: true });
    });

    fixtureApp.post("/__fixture/send-timing", async (c) => {
      const body = (await c.req.json()) as { delayMs?: number; echo?: boolean };
      bb.setSendTiming(typeof body.delayMs === "number" ? { delayMs: body.delayMs, echo: body.echo === true } : null);
      return c.json({ ok: true });
    });

    // The Anthropic messages route the live suggestion path calls; it answers after `/__fixture/model`'s delay.
    fixtureApp.get("/__fixture/model/last", (c) => c.json(lastModelRequest));
    fixtureApp.post("/__fixture/model/v1/messages", async (c) => {
      lastModelRequest = await c.req.json();
      const signal = c.req.raw.signal;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, ai.modelDelayMs ?? 0);
        signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
      });
      return c.json({ id: "fixture", type: "message", role: "assistant", model: "fixture", stop_reason: "end_turn",
        content: [{ type: "text", text: modelSuggestions }], usage: { input_tokens: 1, output_tokens: 1 } });
    });

    fixtureApp.post("/__fixture/model", async (c) => {
      const body = (await c.req.json()) as { delayMs?: number | null };
      ai.modelDelayMs = typeof body.delayMs === "number" ? body.delayMs : null;
      return c.json({ ok: true, delayMs: ai.modelDelayMs });
    });

    fixtureApp.post("/__fixture/fault", async (c) => {
      const body = (await c.req.json()) as { method?: string | null; error?: string };
      if (body.method === null || body.method === undefined) {
        bb.setFault(null);
        return c.json({ ok: true, fault: null });
      }
      if (!faultableMethods.has(body.method as FaultableMethod)) {
        return c.json({ error: "unknown BlueBubbles method" }, 400);
      }
      bb.setFault(body.method as FaultableMethod, body.error);
      return c.json({ ok: true, fault: body.method });
    });
  },
});

const server = Bun.serve({
  hostname: config.hostname,
  port: config.port,
  idleTimeout: 120,
  fetch: app.fetch,
});

console.log(`imsg visual fixture on http://${server.hostname}:${server.port}`);

function shutdown(): void {
  dispose();
  server.stop(true);
  Date.now = originalDateNow;
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
