import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { toolSummary } from "./normalize";
import { commaTools, scratchPath } from "./tools";
import type { ConversationId, Port, Routes } from "./convex-port";
import { fakeId } from "./query-fake";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function harness(responses: Partial<{ [K in keyof Routes]: Routes[K][1] }> = {}) {
  const scratchDir = mkdtempSync(join(tmpdir(), "comma-agent-tools-"));
  roots.push(scratchDir);
  const calls: { route: string; body: unknown }[] = [];
  const uploads: { size: number; mime: string }[] = [];
  const port: Port = {
    post: async (route, body) => { calls.push({ route, body }); return (responses[route] ?? null) as never; },
    upload: async (bytes, mime) => { uploads.push({ size: bytes.length, mime }); return fakeId(`storage-${uploads.length}`); },
  };
  const png = new Uint8Array([137, 80, 78, 71]);
  const fetch = async (url: string) => url.endsWith("missing") ? new Response("no", { status: 404 }) : new Response(png, { headers: { "content-type": "image/png" } });
  const tools = commaTools({ port, chatId: fakeId("chat-1"), conversationId: fakeId("conv-1"), scratchDir, timeZone: "UTC", fetch });
  const call = (name: string, args: Record<string, unknown> = {}) => tools.find((t) => t.name === name)!.handler(args as never, {});
  return { tools, call, calls, uploads, scratchDir };
}

describe("comma tools", () => {
  test("scratch paths cannot escape the chat's folder", () => {
    expect(scratchPath("/s/chat", "flyer.png")).toBe("/s/chat/flyer.png");
    expect(scratchPath("/s/chat", "/s/chat/out/a.csv")).toBe("/s/chat/out/a.csv");
    expect(() => scratchPath("/s/chat", "../other/secret")).toThrow("outside the scratch folder");
    expect(() => scratchPath("/s/chat", "/etc/passwd")).toThrow("outside the scratch folder");
    expect(() => scratchPath("/s/chat", "/s/chat")).toThrow("outside the scratch folder");
  });

  test("attach_file uploads a scratch file and set_draft places it with the reply once", async () => {
    const h = harness({ agentRecordUpload: { storageId: fakeId("storage-1"), size: 4 }, agentDraft: { placed: "composer" } });
    writeFileSync(join(h.scratchDir, "flyer.png"), new Uint8Array([1, 2, 3, 4]));
    expect((await h.call("attach_file", { path: "flyer.png" })).isError).toBeUndefined();
    expect(h.calls[0]).toEqual({ route: "agentRecordUpload", body: { storageId: "storage-1", filename: "flyer.png", mimeType: "image/png" } });
    const placed = await h.call("set_draft", { text: "You're both on the list", note: "Added to Freaquency" });
    expect(placed.content).toEqual([{ type: "text", text: "The draft is in the composer." }]);
    expect(h.calls[1]).toMatchObject({ route: "agentDraft", body: { chatId: "chat-1", conversationId: "conv-1", text: "You're both on the list", note: "Added to Freaquency", attachments: ["storage-1"] } });
    await h.call("set_draft", { text: "second" });
    expect(h.calls[2].body).not.toHaveProperty("attachments");
  });

  test("set_draft reports a collision with Milad's typed text", async () => {
    const h = harness({ agentDraft: { placed: "pane" } });
    const result = await h.call("set_draft", { text: "hi" });
    expect(result.content[0]).toMatchObject({ text: expect.stringContaining("Use in composer") });
  });

  test("attach_file refuses a path outside the scratch folder without uploading", async () => {
    const h = harness();
    const result = await h.call("attach_file", { path: "../../etc/hosts" });
    expect(result.isError).toBe(true);
    expect(h.uploads).toEqual([]);
  });

  test("send_message only asks: it records a request for Milad to approve and never posts a send", async () => {
    const h = harness();
    const result = await h.call("send_message", { text: "See you there" });
    expect(h.calls).toEqual([{ route: "agentRequestSend", body: { chatId: "chat-1", conversationId: "conv-1", itemKey: expect.stringMatching(/^send-/), text: "See you there" } }]);
    expect(JSON.stringify(result)).toContain("Waiting for Milad");
  });

  test("get_attachment saves the file and returns images for the model to see", async () => {
    const h = harness({ agentAttachment: { url: "https://files/flyer", name: "flyer.png", mime: "image/png" } });
    const result = await h.call("get_attachment", { guid: "att-1" });
    expect(h.calls[0]).toEqual({ route: "agentAttachment", body: { conversationId: "conv-1", guid: "att-1" } });
    expect(result.content[0]).toEqual({ type: "image", data: Buffer.from([137, 80, 78, 71]).toString("base64"), mimeType: "image/png" });
    expect(await Bun.file(join(h.scratchDir, "flyer.png")).bytes()).toEqual(new Uint8Array([137, 80, 78, 71]));
  });

  test("get_attachment names unknown files by guid and refuses ones not yet in storage", async () => {
    const h = harness({ agentAttachment: { url: "https://files/x", name: null, mime: null } });
    expect((await h.call("get_attachment", { guid: "att-2" })).content[0]).toMatchObject({ type: "image", mimeType: "image/png" });
    expect(await Bun.file(join(h.scratchDir, "att-2")).exists()).toBe(true);
    const pending = harness({ agentAttachment: { url: null, name: "a.png", mime: "image/png" } });
    expect(await pending.call("get_attachment", { guid: "att-3" })).toMatchObject({ isError: true });
  });

  test("search_thread lists matches in the read_thread format", async () => {
    const h = harness({ agentSearch: [{ guid: "g", at: Date.UTC(2026, 9, 19, 18), fromMe: true, sender: "Me", text: "the list", attachments: [], reactions: [] }] });
    expect((await h.call("search_thread", { query: "list" })).content[0]).toMatchObject({ text: expect.stringContaining("Milad (me): the list") });
  });

  test("read_thread pages back from a timestamp", async () => {
    const h = harness({ agentContext: { title: "Jesse", participants: [], messages: [{ guid: "g", at: Date.UTC(2026, 9, 19, 18), fromMe: false, sender: "Jesse", text: "list?", attachments: [], reactions: [] }] } });
    const result = await h.call("read_thread", { beforeMessageAt: 5, limit: 10 });
    expect(h.calls[0]).toEqual({ route: "agentContext", body: { conversationId: "conv-1", beforeMessageAt: 5, limit: 10 } });
    expect(result.content[0]).toMatchObject({ text: expect.stringContaining("Jesse: list?") });
  });

  test("read_person reads the named person beyond this thread, fenced, with the paging point", async () => {
    const line = { conversationId: fakeId<ConversationId>("crew"), conversation: "Launch Crew", kind: "group" as const, platform: "imessage" as const, fromMe: false, sender: "Alex" };
    const h = harness({ agentPersonContext: { name: "Alex", more: true, lines: [{ ...line, at: 200, text: "coming?" }, { ...line, at: 100, text: "hi" }] } });
    const result = await h.call("read_person", { handle: "+15550001111", limit: 2 });
    expect(h.calls[0]).toEqual({ route: "agentPersonContext", body: { conversationId: "conv-1", address: "+15550001111", beforeAt: undefined, limit: 2, maxChars: 12_000 } });
    const text = (result.content[0] as { text: string }).text;
    expect(text).toStartWith("<person_messages>\n[");
    expect(text).toContain('Alex in group "Launch Crew" (imessage): coming?');
    expect(text).toEndWith("</person_messages>\n\n(oldest shown: 100; more before it)");
  });

  test("read_person in a group without a person asks for one", async () => {
    const result = await harness().call("read_person", { limit: 5 });
    expect(result).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("pass the person's handle or personId") }] });
  });

  test("a Comma tool's step reads in plain words", () => {
    expect(toolSummary("mcp__comma__search_thread", { query: "guest list" })).toBe("Searched: guest list");
  });
});
