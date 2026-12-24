import { expect, mock, test } from "bun:test";
import type { ConversationId } from "@shared/types";

import type { ChatInfoData } from "./chat-info-optimistic";

if (process.env.COMMA_CHAT_INFO_CHILD !== "1") {
  test("Details shows the newest answer it has, with the user's own changes on top", async () => {
    const child = Bun.spawn([process.execPath, "test", import.meta.filename], {
      cwd: import.meta.dir, env: { ...process.env, COMMA_CHAT_INFO_CHILD: "1" }, stdout: "pipe", stderr: "pipe",
    });
    const [stdout, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    expect({ exit, output: exit ? stdout + stderr : "" }).toEqual({ exit: 0, output: "" });
  }, 30_000);
} else {
  const answers: { resolve: (info: ChatInfoData) => void; reject: (error: Error) => void }[] = [];
  mock.module("@/lib/api", () => ({ api: { chatInfo: () => new Promise((resolve, reject) => { answers.push({ resolve, reject }); }) } }));
  const { chatInfoSnapshot, refreshChatInfo, updateChatInfo } = await import("./chat-info-store");
  const named = (displayName: string): ChatInfoData => ({ displayName, isGroup: true, participants: [] });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  const name = (chat: ConversationId) => chatInfoSnapshot(chat)?.displayName;

  test("an answer asked for before a rename doesn't undo it, and one asked for after it lands", async () => {
    const chat = "renamed" as ConversationId;
    answers.length = 0;
    refreshChatInfo(chat);
    updateChatInfo(chat, (info) => ({ ...info, displayName: "New name" }), named("Old name"));
    answers[0]!.resolve(named("Old name"));
    await settle();
    expect(name(chat)).toBe("New name");
    refreshChatInfo(chat);
    answers[1]!.resolve(named("New name, trimmed"));
    await settle();
    expect(name(chat)).toBe("New name, trimmed");
  });

  test("the newer of two answers stays, whichever lands first, and a failed one doesn't cost the other", async () => {
    const chat = "refreshed" as ConversationId;
    answers.length = 0;
    refreshChatInfo(chat);
    refreshChatInfo(chat);
    answers[1]!.resolve(named("Newer"));
    await settle();
    answers[0]!.resolve(named("Older"));
    await settle();
    expect(name(chat)).toBe("Newer");
    refreshChatInfo(chat);
    refreshChatInfo(chat);
    answers[3]!.reject(new Error("offline"));
    answers[2]!.resolve(named("Good answer"));
    await settle();
    expect(name(chat)).toBe("Good answer");
  });
}
