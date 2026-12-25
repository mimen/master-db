import { describe, expect, test } from "bun:test";

import { splitQuote } from "./email-quote";

describe("splitQuote", () => {
  test("splits at Gmail's attribution line, keeping it with the quote", () => {
    expect(splitQuote("Sounds good.\r\n\r\nOn Sun, Mar 1, 2027 at 10:15 AM Jordan <j@a.test> wrote:\r\n> Hi\r\n> there")).toEqual({
      fresh: "Sounds good.",
      quote: "On Sun, Mar 1, 2027 at 10:15 AM Jordan <j@a.test> wrote:\n> Hi\n> there",
    });
  });

  test("splits at the first > line when no attribution precedes it", () => {
    expect(splitQuote("Yes.\n> Can you?")).toEqual({ fresh: "Yes.", quote: "> Can you?" });
  });

  test("an attribution wrapped over two lines still starts the quote", () => {
    expect(splitQuote("Ok\nOn Mon, Mar 2, 2027, Sam Lee\n<sam@venue.test> wrote:\n> hi")?.fresh).toBe("Ok");
  });

  test("Outlook's header block starts the quote", () => {
    expect(splitQuote("Done.\n\nFrom: Sam Lee\nSent: Monday\nTo: Milad")).toEqual({ fresh: "Done.", quote: "From: Sam Lee\nSent: Monday\nTo: Milad" });
  });

  test("nothing to fold: no quote, or a quote with nothing before it", () => {
    expect(splitQuote("Just a note.")).toBeNull();
    expect(splitQuote("---------- Forwarded message ---------\nFrom: x")).toBeNull();
    expect(splitQuote("\n\n> only quoted")).toBeNull();
  });

  test("inline replies written between > quoted lines stay visible instead of folding", () => {
    const inline = "Answers below:\n\n> Doors at 8?\nYes, 8pm sharp.\n\n> Parking?\nBehind the venue.";
    expect(splitQuote(inline)).toBeNull();
    const withAttr = "Inline:\n\nOn Sun, Mar 1, Sam wrote:\n> Question 1?\n\n  Answer 1.\n> Question 2?\nAnswer 2.";
    expect(splitQuote(withAttr)).toBeNull();
  });

  test("a line to sign on does not start the quote, and Outlook's line above its headers does", () => {
    expect(splitQuote("Terms:\n____________________\nPay 50% up front.")).toBeNull();
    expect(splitQuote("Please sign.\n____________________\nName:\nDate:\n\nThen send the deposit by Friday.")).toBeNull();
    expect(splitQuote("Please sign.\n____________________\nTenant: Sam\n\nThen send the deposit by Friday.")).toBeNull();
    for (const below of ["From: Sam\nSent: Friday", "*From:* Sam", "De : Sam", "Od: Sam", "\nVon: Sam", "Microsoft Teams meeting", "crew mailing list"]) {
      expect(splitQuote(`Done.\n\n________________________________\n${below}`)?.fresh).toBe("Done.");
    }
  });

  test("a hostile run of blank lines or spaces is read at once", () => {
    const started = performance.now();
    expect(splitQuote(`Hi\n${"_".repeat(10)}\n${"\n".repeat(20_000)}x`)).toBeNull();
    expect(splitQuote(`Hi\n${"_".repeat(10)}\n${" ".repeat(20_000)}x`)).toBeNull();
    expect(performance.now() - started).toBeLessThan(200);
  });
});
