import { beforeEach, expect, mock, test } from "bun:test";
import type { ConversationId } from "@shared/types";

if (process.env.COMMA_UPLOAD_DEADLINE_CHILD !== "1") {
  test("a send's deadline counts the wait for a connection, never the upload", async () => {
    const child = Bun.spawn([process.execPath, "test", import.meta.filename], {
      cwd: import.meta.dir, env: { ...process.env, COMMA_UPLOAD_DEADLINE_CHILD: "1" }, stdout: "pipe", stderr: "pipe",
    });
    const [stdout, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    expect({ exit, output: exit ? stdout + stderr : "" }).toEqual({ exit: 0, output: "" });
  }, 30_000);
} else {
  const { getFunctionName } = await import("convex/server");
  const { enqueueCommand } = await import("../../../../../convex/comma/enqueue");
  const MINUTE = 60_000;
  let platform: "ios" | "web" = "ios";
  /** What each step costs on the clock. */
  let takes = { url: 0, upload: 0, finalize: 0 };
  let clock = 0;
  const realNow = Date.now;
  Date.now = () => realNow() + clock;

  const imessage = { platform: "imessage", primaryChatGuid: "iMessage;-;+16195550101", isGroup: false };
  const slack = { platform: "slack", accountId: "acct", slack: { channel: "C1" }, isGroup: true };
  let conversation: object = imessage;
  const queued: string[] = [];
  const ctx = {
    db: {
      query: () => ({ withIndex: () => ({ unique: async () => null }) }),
      get: async () => conversation,
      insert: async (_table: string, row: { payload: { kind: string } }) => { queued.push(row.payload.kind); return "command"; },
    },
    scheduler: { runAfter: async () => undefined, runAt: async () => undefined },
  } as unknown as Parameters<typeof enqueueCommand>[0];
  const message = { guid: "SENT", chatGuid: "iMessage;-;+16195550101", text: "", dateCreated: 1, isFromMe: true, service: "iMessage", attachments: [], reactions: [] };
  mock.module("./identity", () => ({
    convexClient: {
      mutation: async (ref: never, args: never) => {
        const name = getFunctionName(ref);
        if (name.endsWith(":enqueue")) return (await enqueueCommand(ctx, args)).id;
        if (name.endsWith(":finalizeUpload")) { clock += takes.finalize; return null; }
        clock += takes.url;
        return "https://convex.test/upload";
      },
      watchQuery: () => ({
        localQueryResult: () => ({ commandId: "command", clientKey: "k", status: "sent", result: { kind: "sendAttachment", message } }),
        onUpdate: () => () => undefined,
      }),
    },
  }));
  const upload = async () => { clock += takes.upload; return Response.json({ storageId: "file" }); };
  mock.module("react-native", () => ({ Platform: { get OS() { return platform; } } }));
  mock.module("expo/fetch", () => ({ fetch: upload }));
  mock.module("expo-file-system", () => ({ File: class { arrayBuffer = async () => new ArrayBuffer(4); } }));
  globalThis.fetch = (async (url: string) => (url.startsWith("blob:") ? new Response("film") : upload())) as unknown as typeof fetch;

  const { uploadAndSendAttachment } = await import("./attachment-upload");
  const film = (extraFiles?: { uri: string; filename: string; mimeType: string }[]) => uploadAndSendAttachment("conv" as ConversationId, {
    uri: "blob:film", filename: "film.mov", mimeType: "video/quicktime", isAudioMessage: false, ...(extraFiles ? { extraFiles } : {}),
  });
  const more = { uri: "blob:more", filename: "more.mov", mimeType: "video/quicktime" };

  beforeEach(() => {
    queued.length = 0;
    conversation = imessage;
    takes = { url: 0, upload: 0, finalize: 0 };
  });

  for (const os of ["ios", "web"] as const) {
    test(`${os}: a file that takes four minutes to upload is sent`, async () => {
      platform = os;
      takes.upload = 4 * MINUTE;
      expect((await film())?.guid).toBe("SENT");
      expect(queued).toEqual(["sendAttachment"]);
    });

    test(`${os}: Slack files that upload one after another for longer than that are sent`, async () => {
      platform = os;
      conversation = slack;
      takes.upload = 2 * MINUTE;
      expect((await film([more, more]))?.guid).toBe("SENT");
      expect(queued).toEqual(["sendAttachment"]);
    });

    for (const step of ["url", "finalize"] as const) {
      test(`${os}: a file that waited four minutes offline for its ${step} is not sent late`, async () => {
        platform = os;
        takes[step] = 4 * MINUTE;
        await expect(film()).rejects.toThrow("not sent");
        expect(queued).toEqual([]);
      });
    }
  }
}
