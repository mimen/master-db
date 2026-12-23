import { expect, test } from "bun:test";
import { storeAttachmentVia, uploadAndSendAttachmentVia, type AttachmentUploadDeps } from "./attachment-upload";
import type { ConversationId, Message } from "@shared/types";

const conv = "conv-1" as ConversationId;

function harness() {
  const calls: unknown[] = [];
  const message = { guid: "sent" } as Message;
  const deps: AttachmentUploadDeps = {
    generateUploadUrl: async () => { calls.push("issue"); return "https://convex.test/upload"; },
    finalizeUpload: async (args) => { calls.push({ finalize: args }); },
    send: async (chat, payload) => { calls.push({ chat, payload }); return { message }; },
    fetch: (async (url: string | Request | URL, init?: RequestInit) => { calls.push({ url, type: new Headers(init?.headers).get("Content-Type"), body: await (init!.body as Blob).text() }); return Response.json({ storageId: "file" }); }) as unknown as typeof fetch,
    readUri: async (uri) => { calls.push({ uri }); return new Blob(["voice"]); },
  };
  return { calls, message, deps };
}

test("uploads raw bytes, finalizes before enqueue, and preserves caption and voice flag", async () => {
  const { deps, calls, message } = harness();
  const options = { uri: "file://memo.m4a", filename: "memo.m4a", mimeType: "audio/mp4", caption: "listen", isAudioMessage: true };
  expect(await uploadAndSendAttachmentVia(deps, conv, options)).toBe(message);
  expect(calls).toEqual([{ uri: options.uri }, "issue", { url: "https://convex.test/upload", type: "audio/mp4", body: "voice" }, { finalize: { storageId: "file", filename: "memo.m4a", mimeType: "audio/mp4" } }, { chat: "conv-1", payload: { kind: "sendAttachment", storageId: "file", filename: "memo.m4a", mimeType: "audio/mp4", caption: "listen", isAudioMessage: true } }]);
});

test("storing for an agent ask uploads and finalizes, reports the size, and sends nothing", async () => {
  const { deps, calls } = harness();
  expect(await storeAttachmentVia(deps, { blob: new Blob(["photo"]), filename: "photo.png", mimeType: "image/png" })).toEqual({ storageId: "file" as never, size: 5 });
  expect(calls).toEqual(["issue", { url: "https://convex.test/upload", type: "image/png", body: "photo" }, { finalize: { storageId: "file", filename: "photo.png", mimeType: "image/png" } }]);
});

test("accepts a blob without reading a URI", async () => {
  const { deps, calls } = harness();
  await uploadAndSendAttachmentVia(deps, conv, { blob: new Blob(["photo"]), filename: "photo.jpg", mimeType: "image/jpeg", isAudioMessage: false });
  expect(calls[0]).toBe("issue");
  expect(calls.at(-1)).toMatchObject({ payload: { isAudioMessage: false } });
});

test("failed upload, malformed response, or finalization never enqueues a send", async () => {
  for (const response of [new Response("failure", { status: 500 }), Response.json({}), Response.json({ storageId: "file" })]) {
    const { deps, calls } = harness();
    deps.fetch = (async () => response) as unknown as typeof fetch;
    deps.finalizeUpload = async () => { throw new Error("missing storage"); };
    await expect(uploadAndSendAttachmentVia(deps, conv, { blob: new Blob(["photo"]), filename: "photo.jpg", mimeType: "image/jpeg", isAudioMessage: false })).rejects.toThrow();
    expect(calls.some((a) => typeof a === "object" && a && "payload" in a)).toBe(false);
  }
});

test("native file URIs upload an ArrayBuffer without constructing a React Native Blob", async () => {
  const { deps, calls } = harness();
  const bytes = new Uint8Array([1, 2, 3]).buffer;
  deps.readUri = async () => bytes;
  deps.fetch = async (_, init) => { expect(init?.body).toBe(bytes); expect(new Headers(init?.headers).get("Content-Type")).toBe("audio/mp4"); return Response.json({ storageId: "file" }); };
  await uploadAndSendAttachmentVia(deps, conv, { uri: "file://memo.m4a", filename: "memo.m4a", mimeType: "audio/mp4", isAudioMessage: true });
  expect(calls.at(-1)).toMatchObject({ payload: { isAudioMessage: true } });
});

test("an already stored drafted attachment sends by reference without uploading again", async () => {
  const { deps, calls } = harness();
  await uploadAndSendAttachmentVia(deps, conv, { storageId: "drafted" as never, filename: "plan.pdf", mimeType: "application/pdf", caption: "here", isAudioMessage: false });
  expect(calls).toEqual([{ chat: "conv-1", payload: { kind: "sendAttachment", storageId: "drafted", filename: "plan.pdf", mimeType: "application/pdf", caption: "here", isAudioMessage: false } }]);
});

test("uploads extraFiles in order and handles Slack's ok receipt without crashing on a missing message", async () => {
  const { deps, calls } = harness();
  let seq = 0;
  deps.fetch = (async (url: string | Request | URL, init?: RequestInit) => {
    calls.push({ url, type: new Headers(init?.headers).get("Content-Type"), body: await (init!.body as Blob).text() });
    return Response.json({ storageId: `file-${++seq}` });
  }) as unknown as typeof fetch;
  deps.send = async (chat, payload) => {
    calls.push({ chat, payload });
    return { ok: true, guid: "D1:1800000001.000100" };
  };
  const result = await uploadAndSendAttachmentVia(deps, conv, {
    blob: new Blob(["png"]),
    filename: "flyer.png",
    mimeType: "image/png",
    caption: "Updated files",
    isAudioMessage: false,
    extraFiles: [
      { blob: new Blob(["zip"]), filename: "assets.zip", mimeType: "application/zip" },
      { storageId: "drafted-2" as never, filename: "notes.pdf", mimeType: "application/pdf" },
    ],
  });
  expect(result).toBeNull();
  expect(calls.at(-1)).toEqual({
    chat: "conv-1",
    payload: {
      kind: "sendAttachment",
      storageId: "file-1",
      filename: "flyer.png",
      mimeType: "image/png",
      caption: "Updated files",
      isAudioMessage: false,
      extraFiles: [
        { storageId: "file-2", filename: "assets.zip", mimeType: "application/zip" },
        { storageId: "drafted-2", filename: "notes.pdf", mimeType: "application/pdf" },
      ],
    },
  });
});
