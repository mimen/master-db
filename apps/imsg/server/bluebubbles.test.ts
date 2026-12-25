import { afterEach, describe, expect, spyOn, test } from "bun:test";

import { NOT_SENT_AFTER_MS } from "../shared/pending-send";
import { BlueBubblesClient, redactBlueBubblesSecret } from "./bluebubbles";
import { createAndSendFaceTimeLink } from "./facetime";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("BlueBubblesClient transport recovery", () => {
  test("retries a dropped pooled connection with a fresh connection", async () => {
    const calls: RequestInit[] = [];
    globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      calls.push(init ?? {});
      if (calls.length === 1) throw new Error("The socket connection was closed unexpectedly");
      return new Response(JSON.stringify({ status: 200, data: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    const client = new BlueBubblesClient("http://127.0.0.1:1234", "test-password");
    const result = await client.queryChats();

    expect(result).toEqual({ ok: true, value: [] });
    expect(calls).toHaveLength(2);
    expect(new Headers(calls[1]?.headers).get("Connection")).toBe("close");
  });

  test("does not retry a mutating request after an ambiguous transport failure", async () => {
    let calls = 0;
    globalThis.fetch = (async (_input: string | URL | Request, _init?: RequestInit) => {
      calls += 1;
      throw new Error("The socket connection was closed unexpectedly");
    }) as unknown as typeof fetch;

    const client = new BlueBubblesClient("http://127.0.0.1:1234", "test-password");
    await expect(client.sendText("chat-guid", "hello")).rejects.toThrow(
      "The socket connection was closed unexpectedly",
    );
    expect(calls).toBe(1);
  });
});

describe("BlueBubblesClient message queries", () => {
  test("reconciliation date filter uses epoch milliseconds and includes raw attachments", async () => {
    const transport = spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ status: 200, data: [] }));
    try {
      const client = new BlueBubblesClient("http://127.0.0.1:1234", "test-password");
      await client.queryMessages({ limit: 1000, offset: 0, dateCreatedAfter: 123456789 });
      expect(JSON.parse(String(transport.mock.calls[0]?.[1]?.body))).toMatchObject({
        after: 123456789,
        with: ["chat", "attachment", "handle", "message.attributedBody", "message.messageSummaryInfo"],
      });
    } finally { transport.mockRestore(); }
  });
  test("backfill pages chats and queries bounded ROWIDs with raw metadata", async () => {
    const transport = spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ status: 200, data: [] }))
      .mockResolvedValueOnce(Response.json({ status: 200, data: [] }));
    try {
      const client = new BlueBubblesClient("http://127.0.0.1:1234", "test-password");
      await client.queryChats(1000, 1000);
      expect(JSON.parse(String(transport.mock.calls[0]?.[1]?.body))).toMatchObject({ limit: 1000, offset: 1000 });
      await client.queryMessages({ limit: 2000, offset: 0, rowidRange: { after: 1000, through: 2000 } });
      expect(JSON.parse(String(transport.mock.calls[1]?.[1]?.body))).toMatchObject({
        with: ["chat", "attachment", "handle", "message.attributedBody", "message.messageSummaryInfo"],
        where: [{ statement: "message.ROWID > :afterRowid AND message.ROWID <= :throughRowid",
          args: { afterRowid: 1000, throughRowid: 2000 } }],
      });
    } finally { transport.mockRestore(); }
  });
  test("unread inbound filter matches chat.db's is_read flag, not the always-zero date_read", async () => {
    const transport = spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ status: 200, data: [] })));
    try {
      const client = new BlueBubblesClient("http://127.0.0.1:1234", "test-password");
      await client.queryMessages({ limit: 1000, offset: 0, unreadInboundOnly: true });
      expect(JSON.parse(String(transport.mock.calls[0]?.[1]?.body)).where).toEqual([
        { statement: "message.is_from_me = :inbound", args: { inbound: 0 } },
        { statement: "message.is_read = :unread", args: { unread: 0 } },
      ]);
    } finally {
      transport.mockRestore();
    }
  });

  test("combines literal text, sender, and chat filters", async () => {
    const transport = spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ status: 200, data: [] })));
    try {
      const client = new BlueBubblesClient("http://127.0.0.1:1234", "test-password");
      await client.queryMessages({ limit: 50, offset: 0, text: "BURRITO_50%", from: "them", chatGuid: "RCS;-;+15550001111" });
      expect(JSON.parse(String(transport.mock.calls[0]?.[1]?.body))).toEqual({
        limit: 50,
        offset: 0,
        sort: "DESC",
        with: ["chat", "handle", "message.attributedBody"],
        chatGuid: "RCS;-;+15550001111",
        where: [
          {
            statement: "(message.text LIKE :t ESCAPE '\\' OR instr(lower(CAST(message.attributedBody AS TEXT)), :n) > 0)",
            args: { t: "%burrito\\_50\\%%", n: "burrito_50%" },
          },
          { statement: "message.is_from_me = :me", args: { me: 0 } },
        ],
      });
    } finally {
      transport.mockRestore();
    }
  });
});

describe("BlueBubblesClient createChat", () => {
  test("defaults service to iMessage and sends explicit SMS when requested", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      bodies.push(body);
      const service = String(body.service);
      const address = (body.addresses as string[])[0]!;
      const guid = `${service};-;${address}`;
      return Response.json({
        status: 200,
        data: {
          guid,
          participants: [{ address, service }],
          messages: [{ guid: "m1", tempGuid: body.tempGuid, text: body.message, isFromMe: true, chats: [{ guid }] }],
        },
      });
    }) as typeof fetch;

    const client = new BlueBubblesClient("http://127.0.0.1:1234", "test-password");
    const imsg = await client.createChat(["+15550001111"], "Hello");
    expect(imsg.ok && imsg.value.guid).toBe("iMessage;-;+15550001111");
    expect(bodies[0]?.service).toBe("iMessage");

    const sms = await client.createChat(["+15550002222"], "Green bubble", "SMS");
    expect(sms.ok && sms.value.guid).toBe("SMS;-;+15550002222");
    expect(bodies[1]?.service).toBe("SMS");
  });

  test("accepts RCS chat GUIDs when SMS is requested and rejects iMessage mismatch", async () => {
    let returnedPrefix = "RCS";
    globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      const address = (body.addresses as string[])[0]!;
      const guid = `${returnedPrefix};-;${address}`;
      return Response.json({
        status: 200,
        data: {
          guid,
          participants: [{ address, service: returnedPrefix }],
          messages: [{ guid: "m1", tempGuid: body.tempGuid, text: body.message, isFromMe: true, chats: [{ guid }] }],
        },
      });
    }) as typeof fetch;

    const client = new BlueBubblesClient("http://127.0.0.1:1234", "test-password");
    const rcs = await client.createChat(["+15550002222"], "Hi", "SMS");
    expect(rcs.ok && rcs.value.guid).toBe("RCS;-;+15550002222");

    returnedPrefix = "iMessage";
    const mismatch = await client.createChat(["+15550002222"], "Hi", "SMS");
    expect(mismatch).toEqual({ ok: false, error: "created chat is not a one-to-one SMS chat", unknown: true });
  });
});

describe("BlueBubblesClient slow sends", () => {
  /** The time limits one operation set, in order. */
  async function limitsOf(run: (client: BlueBubblesClient) => Promise<unknown>): Promise<number[]> {
    const limits = spyOn(AbortSignal, "timeout");
    const transport = spyOn(globalThis, "fetch").mockImplementation((async () =>
      Response.json({ status: 200, data: { link: "https://facetime.apple.com/join#x", guid: "m1" } })) as unknown as typeof fetch);
    try {
      await run(new BlueBubblesClient("http://127.0.0.1:1234", "test-password"));
      return limits.mock.calls.map(([ms]) => ms);
    } finally {
      limits.mockRestore();
      transport.mockRestore();
    }
  }
  const sum = (limits: number[]) => limits.reduce((total, ms) => total + ms, 0);

  test("a new chat and a FaceTime link outlast the default limit, but never a text waiting behind them", async () => {
    const [text] = await limitsOf((client) => client.sendText("chat-guid", "hi"));
    const newChat = await limitsOf((client) => client.createChat(["+15550001111"], "Hello"));
    const faceTime = await limitsOf((client) => createAndSendFaceTimeLink(client, "chat-guid"));
    expect(newChat).toHaveLength(1);
    expect(newChat[0]).toBeGreaterThan(text!);
    expect(faceTime).toHaveLength(2);
    expect(faceTime[0]).toBeGreaterThan(text!);
    for (const held of [sum(newChat), sum(faceTime)]) expect(held).toBeLessThan(NOT_SENT_AFTER_MS);
  });
});

describe("BlueBubblesClient sends Messages already has", () => {
  /** What a send returns when BlueBubbles answers 500 with this error. */
  async function answered(error: string, send: (client: BlueBubblesClient) => Promise<unknown>) {
    const transport = spyOn(globalThis, "fetch").mockImplementation((async () =>
      Response.json({ status: 500, message: "Message Send Error", error: { type: "iMessage Error", message: error } }, { status: 500 })) as unknown as typeof fetch);
    try {
      return await send(new BlueBubblesClient("http://127.0.0.1:1234", "test-password"));
    } finally {
      transport.mockRestore();
    }
  }
  const file = (client: BlueBubblesClient) => client.sendAttachment("iMessage;-;+15550001111", "a.txt", new Uint8Array([1, 2]));
  const newChat = (client: BlueBubblesClient) => client.createChat(["+15550001111"], "Hello");

  test("a file or new chat BlueBubbles handed over and then lost sight of is unknown, not failed", async () => {
    expect(await answered("Failed to send attachment! Attachment not found in database after 60 seconds!", file)).toMatchObject({ ok: false, unknown: true });
    expect(await answered("Message send timeout", newChat)).toMatchObject({ ok: false, unknown: true });
    expect(await answered("Failed to create new chat! Message not found after 30 seconds!", newChat)).toMatchObject({ ok: false, unknown: true });
    expect(await answered("Failed to create new chat! Chat not found!", newChat)).toMatchObject({ ok: false, unknown: true });
  });

  test("a send Messages refused is still failed", async () => {
    for (const error of ["Failed to send attachment!", "Failed to send message! See attached message error code."]) {
      expect(await answered(error, file)).not.toHaveProperty("unknown");
    }
  });
});

describe("BlueBubblesClient password redaction", () => {
  const secret = "s3cr3t!p@ss+9";
  const encoded = encodeURIComponent(secret);
  const queryEncoded = new URLSearchParams({ p: secret }).toString().slice(2);

  function assertNoSecret(value: unknown): void {
    const text = typeof value === "string" ? value : Bun.inspect(value);
    expect(text).not.toContain(secret);
    expect(text).not.toContain(encoded);
    expect(text).not.toContain(queryEncoded);
    expect(text).not.toMatch(/password=(?!\[REDACTED\])/i);
    expect(text).not.toMatch(/guid=(?!\[REDACTED\])/i);
  }

  test("redacts query parameters and raw or encoded secrets", () => {
    const raw = `GET http://127.0.0.1:1234/api/v1/server/info?password=${queryEncoded}&guid=${encoded} failed (${secret})`;
    const clean = redactBlueBubblesSecret(raw, secret);
    assertNoSecret(clean);
    expect(clean).toContain("password=[REDACTED]");
    expect(clean).toContain("guid=[REDACTED]");
  });

  test("connect returns a sanitized error result instead of throwing err.path with password", async () => {
    globalThis.fetch = (async (input: string | URL | Request) => {
      const err = new Error(`Unable to connect to ${String(input)}`) as Error & {
        path?: string;
        code?: string;
        errno?: number;
      };
      err.path = String(input);
      err.code = "ConnectionRefused";
      err.errno = 0;
      throw err;
    }) as unknown as typeof fetch;

    const client = new BlueBubblesClient("http://127.0.0.1:1234", secret);
    const result = await client.connect();
    expect(result.ok).toBe(false);
    if (!result.ok) assertNoSecret(result.error);
  });

  test("strips password from Bun-style transport errors across every HTTP method", async () => {
    globalThis.fetch = (async (input: string | URL | Request) => {
      const err = new Error("Unable to connect. Is the computer able to access the url?") as Error & {
        path?: string;
        code?: string;
        errno?: number;
      };
      err.path = String(input);
      err.code = "ConnectionRefused";
      err.errno = 0;
      throw err;
    }) as unknown as typeof fetch;

    const client = new BlueBubblesClient("http://127.0.0.1:1234", secret);
    const ops: Array<() => Promise<unknown>> = [
      () => client.queryChats(),
      () => client.sendText("iMessage;-;+15550001111", "hi"),
      () => client.renameGroup("iMessage;+;chat1", "Group"),
      () => client.deleteChat("iMessage;-;+15550001111"),
      () => client.deleteMessage("iMessage;-;+15550001111", "m1"),
      () => client.setTyping("iMessage;-;+15550001111", false),
      () => client.sendAttachment("iMessage;-;+15550001111", "a.txt", new Uint8Array([1, 2])),
      () => client.downloadAttachment("att-1"),
    ];

    for (const op of ops) {
      let caught: unknown = null;
      try {
        await op();
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(Error);
      assertNoSecret(caught);
      expect((caught as { code?: string }).code).toBe("ConnectionRefused");
      expect((caught as { path?: string }).path).toMatch(/^http:\/\/127\.0\.0\.1:1234\/api\/v1\//);
    }
  });

  test("preserves DOMException timeout name while stripping password", async () => {
    globalThis.fetch = (async (input: string | URL | Request) => {
      throw new DOMException(`Timed out fetching ${String(input)}`, "TimeoutError");
    }) as unknown as typeof fetch;

    const client = new BlueBubblesClient("http://127.0.0.1:1234", secret);
    let caught: unknown = null;
    try {
      await client.sendText("iMessage;-;+15550001111", "hi", undefined, undefined, "k1");
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(DOMException);
    expect((caught as DOMException).name).toBe("TimeoutError");
    assertNoSecret(caught);
  });

  test("strips password from a real Bun ConnectionRefused error on an unreachable port", async () => {
    // Bind and immediately close an ephemeral TCP port so Bun produces its real native ConnectionRefused error.
    const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("ok") });
    const closedPort = probe.port;
    probe.stop(true);

    const client = new BlueBubblesClient(`http://127.0.0.1:${closedPort}`, secret);
    let caught: unknown = null;
    try {
      await client.queryChats();
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(Error);
    assertNoSecret(caught);
    expect((caught as { path?: string }).path).toBe(`http://127.0.0.1:${closedPort}/api/v1/chat/query`);
  });

  test("starts socketConnected false, throws on post-200 malformed writes, and flags post-PUT reread failure as unknown", async () => {
    const client = new BlueBubblesClient("http://127.0.0.1:1234", secret);
    expect(client.isSocketConnected).toBe(false);

    const origFetch = globalThis.fetch;
    try {
      globalThis.fetch = (async () => new Response("null", { status: 200 })) as unknown as typeof fetch;
      await expect(client.sendText("iMessage;-;+15550001111", "hi")).rejects.toThrow("invalid JSON envelope");

      let calls = 0;
      globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
        calls++;
        if (init?.method === "PUT") return Response.json({ status: 200, data: { id: 7 } });
        return Response.json({ status: 500, error: "readback failed" }, { status: 500 });
      }) as unknown as typeof fetch;
      const updated = await client.updateScheduledMessage(7, "iMessage;-;+15550001111", "hi", Date.now() + 5000);
      expect(calls).toBe(2);
      expect(updated).toEqual({ ok: false, error: "500: readback failed", unknown: true });
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
