import { afterEach, describe, expect, spyOn, test } from "bun:test";

import { BlueBubblesClient } from "./bluebubbles";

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
    expect(mismatch).toEqual({ ok: false, error: "created chat is not a one-to-one SMS chat" });
  });
});
