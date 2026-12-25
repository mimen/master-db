import { describe, expect, test } from "vitest";

import { gmailModelText, isBulk, newContent, parseAddresses, parseGmailMessage, type RawGmailMessage } from "./gmailMessage";

const b64 = (text: string) => btoa(Array.from(new TextEncoder().encode(text), (byte) => String.fromCharCode(byte)).join("")).replace(/\+/g, "-").replace(/\//g, "_");

describe("parseAddresses", () => {
  test("reads names, quoted names with commas, bare addresses, and lowercases", () => {
    expect(parseAddresses(`"Lee, Sam" <Sam@Example.com>, ops@auf.network, Jo Park <jo@x.co>`)).toEqual([
      { address: "sam@example.com", name: "Lee, Sam" }, { address: "ops@auf.network", name: null }, { address: "jo@x.co", name: "Jo Park" },
    ]);
    expect(parseAddresses("undisclosed-recipients:;")).toEqual([]);
  });

  test("an unbalanced quote in a display name does not swallow later recipients", () => {
    expect(parseAddresses(`O"Brien <obrien@x.co>, Sam Lee <sam@x.co>, pat@y.co`)).toEqual([
      { address: "obrien@x.co", name: 'O"Brien' },
      { address: "sam@x.co", name: "Sam Lee" },
      { address: "pat@y.co", name: null },
    ]);
  });
});

describe("isBulk", () => {
  const headers = (entries: Record<string, string>) => new Map(Object.entries(entries));
  test("a list header, Precedence, Auto-Submitted, a category label or a machine sender makes mail bulk", () => {
    expect(isBulk(headers({ "list-unsubscribe": "<mailto:u@x>" }), [], "news@x.co")).toBe(true);
    expect(isBulk(headers({ precedence: "bulk" }), [], "sam@x.co")).toBe(true);
    expect(isBulk(headers({ "auto-submitted": "auto-generated" }), [], "sam@x.co")).toBe(true);
    expect(isBulk(headers({}), ["INBOX", "CATEGORY_PROMOTIONS"], "sam@x.co")).toBe(true);
    expect(isBulk(headers({}), [], "no-reply@shotgun.live")).toBe(true);
    expect(isBulk(headers({}), [], "noreply+billing@x.co")).toBe(true);
  });

  test("a person writing is not", () => {
    expect(isBulk(headers({ "auto-submitted": "no" }), ["INBOX", "CATEGORY_PERSONAL"], "sam@x.co")).toBe(false);
    expect(isBulk(headers({}), [], "newsome@x.co")).toBe(false);
  });
});

describe("newContent", () => {
  test("cuts Gmail and Apple quotes, Outlook headers, > lines and signatures", () => {
    expect(newContent("Yes, 8 works.\n\nOn Fri, Nov 6, 2026 at 9:00 AM Milad <m@x.co> wrote:\n> Doors at 8?")).toBe("Yes, 8 works.");
    expect(newContent("Yes.\r\n\r\nOn Fri, Nov 6, 2026 at 9:00 AM Milad\r\n<m@x.co> wrote:\r\n> Doors?")).toBe("Yes.");
    expect(newContent("Sure\n\nFrom: Milad\nSent: Friday\nSubject: x")).toBe("Sure");
    expect(newContent("Sure\n-- \nSam Lee\nAUF")).toBe("Sure");
    expect(newContent("See you\n\nSent from my iPhone")).toBe("See you");
  });

  test("keeps answers written between the quoted lines, without the lines", () => {
    expect(newContent("Answers below:\n\nOn Fri, Nov 6, 2026 at 9:00 AM Milad <m@x.co> wrote:\n> Doors?\n8pm.\n\n> Parking?\nBehind the venue.\n-- \nSam"))
      .toBe("Answers below:\n\n8pm.\n\nBehind the venue.");
    expect(newContent("On Tue, Ana wrote:\n> Doors?\n8pm.\n\nOn Wed, Sam wrote:\n> Parking?\nBehind the venue.")).toBe("8pm.\n\nBehind the venue.");
  });

  test("a quote without > lines is cut whole, even with an older > line inside it", () => {
    expect(newContent("I agree.\n\nOn Fri, Nov 6, 2026, Sam <s@x.co> wrote:\nPlease pay me 4000.\n> earlier line\nI will sue otherwise.")).toBe("I agree.");
  });

  test("a line to sign on is not a quote, and Outlook's line above its headers is", () => {
    expect(newContent("Terms:\n____________________\nPay 50% up front.")).toBe("Terms:\n____________________\nPay 50% up front.");
    expect(newContent("Done.\n\n________________________________\nFrom: Sam\nSent: Friday\nTo: Milad")).toBe("Done.");
  });
});

describe("parseGmailMessage", () => {
  const raw = (overrides: Partial<RawGmailMessage> & { headers?: Record<string, string> } = {}): RawGmailMessage => ({
    id: "m1", threadId: "t1", internalDate: "1700000000000", labelIds: ["INBOX"], snippet: "Yes, 8 works. On Fri&#39;s",
    payload: {
      mimeType: "multipart/alternative",
      headers: Object.entries({ From: "Sam Lee <sam@x.co>", To: "milad@auf.test", Subject: "Doors", ...overrides.headers })
        .map(([name, value]) => ({ name, value })),
      parts: [
        { mimeType: "text/plain", body: { data: b64("Yes, 8 works.\n\nOn Fri, Nov 6, 2026 Milad wrote:\n> Doors at 8? 🎉") } },
        { mimeType: "text/html", body: { data: b64('<div>Yes, 8 works.<img src="https://t.co/p.gif" width="1"></div><div class="gmail_quote">Doors at 8?</div><script>x()</script>') } },
      ],
    },
    ...overrides,
  });

  test("a person's reply keeps its plain text, cleaned HTML, subject and thread, and the model reads only the new part", () => {
    const message = parseGmailMessage(raw());
    expect(message).toMatchObject({
      id: "m1", threadId: "t1", internalDate: 1_700_000_000_000, from: { address: "sam@x.co", name: "Sam Lee" },
      to: [{ address: "milad@auf.test", name: null }], subject: "Doors", bulk: false, snippet: "Yes, 8 works. On Fri's",
      model: { modelText: "Yes, 8 works.", subject: "Doors", threadRef: "t1" },
    });
    expect(message.text).toContain("Doors at 8? 🎉");
    expect(message.html).not.toMatch(/script|t\.co/);
  });

  test("bulk mail is read as headers: the snippet stands in for the body and no HTML is kept", () => {
    const message = parseGmailMessage(raw({ headers: { "List-Unsubscribe": "<https://x.co/u>" } }));
    expect(message).toMatchObject({ bulk: true, text: "Yes, 8 works. On Fri's" });
    expect(message.html).toBeUndefined();
  });

  test("a numbered emoji in a snippet reads as that emoji, and half of one never gets in", () => {
    const bulk = { headers: { "List-Unsubscribe": "<https://x.co/u>" } };
    expect(parseGmailMessage({ ...raw(bulk), snippet: "Sale &#128512; now" }).snippet).toBe("Sale \u{1F600} now");
    expect(parseGmailMessage({ ...raw(bulk), snippet: "Sale &#55357; now" }).snippet).toBe("Sale \uFFFD now");
    expect(parseGmailMessage({ ...raw(bulk), snippet: "Sale &#9999999; now" }).snippet).toBe("Sale \uFFFD now");
  });

  test("gmailModelText falls back to the plain text, and names the thread", () => {
    expect(gmailModelText({ text: "Plain only", subject: "", threadId: "t9" })).toEqual({ threadRef: "t9" });
  });
});

describe("an odd email still arrives", () => {
  const raw = (parts: { mimeType: string; data: string }[], snippet = "Hello"): RawGmailMessage => ({
    id: "m", threadId: "t", internalDate: "1", labelIds: ["INBOX"], snippet,
    payload: { mimeType: "multipart/alternative", headers: [{ name: "From", value: "sam@x.co" }], parts: parts.map(({ mimeType, data }) => ({ mimeType, body: { data: b64(data) } })) },
  });

  test("HTML nested too deep to parse shows the plain text, or the snippet without one", () => {
    const deep = `${"<div>".repeat(20_000)}Hi${"</div>".repeat(20_000)}`;
    expect(parseGmailMessage(raw([{ mimeType: "text/plain", data: "Hi there" }, { mimeType: "text/html", data: deep }]))).toMatchObject({ text: "Hi there" });
    const bare = parseGmailMessage(raw([{ mimeType: "text/html", data: deep }]));
    expect(bare.text).toBe("Hello");
    expect(bare.html).toBeUndefined();
  });

  test("a huge email is cut to what one document holds, for the reader and for models, never through an emoji", () => {
    const message = parseGmailMessage(raw([{ mimeType: "text/html", data: `<p>${"a".repeat(19_999)}\u{1F389}${"b".repeat(400_000)}</p>` }]));
    expect(message.text).toBe("a".repeat(19_999));
    expect((message.model.modelText ?? "").length).toBeLessThanOrEqual(20_000);
    expect(new TextEncoder().encode(JSON.stringify(message)).length).toBeLessThan(1024 * 1024);
  });

  test("Reply-To is parsed, Apple Mail parts around an attachment are joined, and an attached email never replaces the body", () => {
    const apple: RawGmailMessage = {
      id: "m2", threadId: "t2", internalDate: "2", labelIds: ["INBOX"], snippet: "Before",
      payload: {
        mimeType: "multipart/mixed",
        headers: [
          { name: "From", value: "Form <bookings@venue.co>" },
          { name: "Reply-To", value: "Sam Lee <sam@venue.co>" },
        ],
        parts: [
          { partId: "0", mimeType: "text/html", body: { data: b64("<p>Before photo</p>") } },
          { partId: "1", mimeType: "image/jpeg", filename: "stage.jpg", body: { attachmentId: "a1", size: 500 } },
          { partId: "2", mimeType: "text/html", body: { data: b64("<p>After photo</p>") } },
          {
            partId: "3", mimeType: "message/rfc822", body: { attachmentId: "a2", size: 800 },
            parts: [{ partId: "3.0", mimeType: "text/html", body: { data: b64("<p>Attached email words</p>") } }],
          },
          { partId: "4", mimeType: "application/pdf", body: { attachmentId: "a3", size: 900 } },
        ],
      },
    };
    const parsed = parseGmailMessage(apple);
    expect(parsed.replyTo).toEqual([{ address: "sam@venue.co", name: "Sam Lee" }]);
    expect(parsed.html).toContain("Before photo");
    expect(parsed.html).toContain("After photo");
    expect(parsed.html).not.toContain("Attached email words");
    expect(parsed.attachments.map((file) => [file.partId, file.filename])).toEqual([
      ["1", "stage.jpg"],
      ["3", "attached-message.eml"],
      ["4", "attachment"],
    ]);
  });
});
