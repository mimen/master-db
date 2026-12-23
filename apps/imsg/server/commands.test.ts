import { expect, spyOn, test } from "bun:test";
import { FakeBlueBubbles } from "./bluebubbles-fake";
import { ChatCommands } from "./commands";
import { ContactBook } from "./contacts";

const CHAT = "iMessage;-;+15550001111";
const SMS = "SMS;-;+15550001111";

test("shared send validates text and passes the client key", async () => {
  const bb = new FakeBlueBubbles({ chats: [{ guid: CHAT, participants: [{ address: "+15550001111" }], messages: [] }] });
  const commands = new ChatCommands(bb, new ContactBook(bb));
  expect(await commands.send(CHAT, { text: " " }, "key")).toMatchObject({ ok: false, status: 400 });
  const result = await commands.send(CHAT, { text: "hello" }, "key");
  expect(result).toMatchObject({ ok: true, value: { text: "hello", isFromMe: true } });
  const messages = await bb.chatMessages(CHAT);
  expect(messages).toMatchObject({ ok: true, value: [{ tempGuid: "key" }] });
});

test("mark read sends the receipt on every sibling it is given", async () => {
  const bb = new FakeBlueBubbles({ chats: [] });
  const commands = new ChatCommands(bb, new ContactBook(bb));
  expect(await commands.markRead([CHAT, SMS])).toBe(true);
  expect(bb.markReadCalls).toEqual([CHAT, SMS]);
});

test("createChat defaults to iMessage and supports explicit SMS (including RCS chats)", async () => {
  const bb = new FakeBlueBubbles({ chats: [] });
  const create = spyOn(bb, "createChat");
  const commands = new ChatCommands(bb, new ContactBook(bb));

  const imsg = await commands.createChat({ addresses: ["+15550001111"], text: "Blue" });
  expect(create).toHaveBeenCalledWith(["+15550001111"], "Blue", "iMessage");
  expect(imsg).toMatchObject({
    ok: true,
    value: {
      chat: { guid: "iMessage;-;+15550001111" },
      message: { text: "Blue", service: "iMessage", isFromMe: true },
    },
  });

  const sms = await commands.createChat({ addresses: ["+15550002222"], text: "Green", service: "SMS" });
  expect(create).toHaveBeenCalledWith(["+15550002222"], "Green", "SMS");
  expect(sms).toMatchObject({
    ok: true,
    value: {
      chat: { guid: "SMS;-;+15550002222" },
      message: { text: "Green", service: "SMS", isFromMe: true },
    },
  });

  create.mockResolvedValueOnce({
    ok: true,
    value: {
      guid: "RCS;-;+15550003333",
      participants: [{ address: "+15550003333", service: "RCS" }],
      lastMessage: { guid: "m-rcs", text: "RCS hi", isFromMe: true, chats: [{ guid: "RCS;-;+15550003333" }] },
    },
  });
  const rcs = await commands.createChat({ addresses: ["+15550003333"], text: "RCS hi", service: "SMS" });
  expect(rcs).toMatchObject({
    ok: true,
    value: {
      chat: { guid: "RCS;-;+15550003333" },
      message: { text: "RCS hi", service: "SMS", isFromMe: true },
    },
  });

  create.mockResolvedValueOnce({
    ok: true,
    value: {
      guid: "iMessage;-;+15550004444",
      participants: [{ address: "+15550004444", service: "iMessage" }],
      lastMessage: { guid: "m-wrong", text: "Wrong", isFromMe: true, chats: [{ guid: "iMessage;-;+15550004444" }] },
    },
  });
  expect(await commands.createChat({ addresses: ["+15550004444"], text: "Wrong", service: "SMS" }))
    .toMatchObject({ ok: false, error: "created chat is not a one-to-one SMS chat" });
});
