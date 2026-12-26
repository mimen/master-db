import { describe, expect, test } from "vitest";

import { cleanEmailHtml, htmlToText } from "./emailHtml";

const HOSTILE = `<!doctype html><html><head><title>t</title><meta http-equiv="refresh" content="0;url=https://evil.test">
<base href="https://evil.test/"><style>@import url(https://evil.test/a.css); .x { background: url(https://track.test/bg.png); color: red }</style>
<script>alert(1)</script></head><body onload="alert(2)">
<p class="x" onclick="alert(3)" style="color: blue; background-image: url('https://track.test/inline.png')">Hello <b>Milad</b></p>
<img src="https://track.test/open.gif?u=milad" width="1" height="1" alt="">
<img src="https://track.test/pixel.png" style="display:none">
<img src="https://cdn.test/photo.jpg" width="600" alt="Venue">
<img src="data:image/png;base64,iVBORw0KGgo=" alt="inline">
<img src="cid:logo@x" alt="logo">
<a href="javascript:alert(4)">bad link</a> <a href="https://auf.network/tix">tickets</a> <a href="mailto:a@b.co">mail</a>
<iframe src="https://evil.test"></iframe><form action="https://evil.test"><input name="pw"><button>Go</button></form>
<svg><script>alert(5)</script></svg><math><mi xlink:href="javascript:alert(6)">x</mi></math>
<object data="x.swf"></object><custom-tag>kept text</custom-tag><!-- a comment -->
</body></html>`;

describe("cleanEmailHtml", () => {
  const { html, blockedImages } = cleanEmailHtml(HOSTILE);

  test("a message with a script and a tracking pixel comes out with neither", () => {
    expect(html).not.toMatch(/<script|alert\(/i);
    expect(html).not.toContain("track.test/open.gif");
    expect(html).not.toContain("track.test/pixel.png");
    expect(html).toContain("Hello <b>Milad</b>");
  });

  test("handlers, javascript: links, frames, forms, base, meta, foreign content and comments go", () => {
    expect(html).not.toMatch(/onload|onclick|javascript:|<iframe|<form|<input|<button|<base|<meta|<svg|<math|<object|<title|<!--/i);
  });

  test("a 1px image hidden with !important or parked off-screen is a tracking pixel and goes", () => {
    const { html, blockedImages } = cleanEmailHtml(
      `<img src="https://track.test/p.gif" style="width:1px !important;height:1px !important">` +
      `<img src="https://track.test/q.gif" style="position:absolute;left:-9999px">`,
    );
    expect(html).not.toContain("track.test");
    expect(blockedImages).toBe(0);
  });

  test("remote images wait behind data-comma-src; inline data images stay; cid images go", () => {
    expect(blockedImages).toBe(1);
    expect(html).toContain('<img width="600" alt="Venue" data-comma-src="https://cdn.test/photo.jpg">');
    expect(html).not.toMatch(/ src="https:/);
    expect(html).toContain('src="data:image/png;base64,iVBORw0KGgo="');
    expect(html).not.toContain("cid:");
  });

  test("CSS keeps its look but loses every remote fetch", () => {
    expect(html).toContain("color: red");
    expect(html).not.toMatch(/@import|url\(/i);
    expect(html).toContain('style="color: blue; background-image: none"');
  });

  test("links open in a new tab without an opener; unknown tags unwrap", () => {
    expect(html).toContain('<a href="https://auf.network/tix" target="_blank" rel="noopener noreferrer">tickets</a>');
    expect(html).toContain('<a href="mailto:a@b.co" target="_blank" rel="noopener noreferrer">mail</a>');
    expect(html).toContain("<a>bad link</a>");
    expect(html).toContain("kept text");
    expect(html).not.toContain("custom-tag");
  });

  test("Outlook's quoted tail, from the rule above its reply header to the end, is wrapped for the reader to fold", () => {
    const outlook = `<div>Works for us.</div><div id="appendonsend"></div><hr style="display:inline-block;width:98%">
<div id="divRplyFwdMsg"><b>From:</b> Sam Lee<br><b>Sent:</b> Monday</div><div>Can you do the 16th?</div>`;
    const { html } = cleanEmailHtml(outlook);
    expect(html).toMatch(/^<div>Works for us\.<\/div><div class="comma-quote"><div><\/div><hr [^>]*>\s*<div><b>From:<\/b> Sam Lee/);
    expect(html).toMatch(/Can you do the 16th\?<\/div><\/div>$/);
    expect(html).not.toContain("divRplyFwdMsg");
    expect(cleanEmailHtml("<p>No reply here</p>").html).not.toContain("comma-quote");
  });

  test("text that looks like markup stays text", () => {
    expect(cleanEmailHtml("<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>").html).toBe("<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>");
  });

  test("a style block that could break out into raw HTML or fetch via image-set is stripped", () => {
    const { html } = cleanEmailHtml(
      `<style>.a { background: image-set("https://track.test/x.png" 1x); color: green }</style>` +
      `<style>/*</style*/<script>alert(1)</script></style><p>Safe</p>`,
    );
    expect(html).not.toMatch(/<script|alert\(|image-set|track\.test/i);
    expect(html).toContain("<p>Safe</p>");
  });

  test("CSS hex escapes, unclosed url()/image-set(), and comment-split tracking pixels are neutralized", () => {
    const { html, blockedImages } = cleanEmailHtml(
      `<style>@\\69mport "https://evil.test/x.css"; .b{background:\\75rl(https://track.test/a.gif)}</style>` +
      `<style>\\3c /style><script>alert(1)</script></style>` +
      `<div style="background-image: url(https://track.test/unclosed.gif"></div>` +
      `<div style="background-image: \\69mage-set('https://track.test/set.gif' 1x"></div>` +
      `<img src="https://track.test/p1.gif" style="width:/*c*/1px;height:/*c*/1px">` +
      `<img src="https://track.test/p2.gif" style="display:/*c*/none">` +
      `<img src="https://track.test/p3.gif" style="w\\69 dth:1px">` +
      `<p>Clean</p>`,
    );
    expect(html).not.toContain("evil.test");
    expect(html).not.toContain("track.test");
    expect(html).not.toMatch(/<script|alert\(/i);
    expect(blockedImages).toBe(0);
    expect(html).toContain("<p>Clean</p>");
  });
});

describe("htmlToText", () => {
  const reply = `<div dir="ltr">Sounds good, see you at 8.<div><br></div><div class="gmail_signature" data-smartmail="gmail_signature">Sam<br>AUF</div></div>
<br><div class="gmail_quote"><div class="gmail_attr">On Fri, Nov 6, 2026 at 9:00 AM Milad wrote:<br></div><blockquote class="gmail_quote">Doors at 8?</blockquote></div>`;

  test("blocks become lines, and scripts and styles are not text", () => {
    expect(htmlToText("<style>p{}</style><p>One</p><p>Two <b>three</b></p><script>x()</script>")).toBe("One\n\nTwo three");
  });

  test("newOnly leaves out Gmail's quote and signature", () => {
    expect(htmlToText(reply, { newOnly: true })).toBe("Sounds good, see you at 8.");
    expect(htmlToText(reply)).toContain("Doors at 8?");
  });

  test("newOnly keeps answers written between the lines of Gmail's quote, and only those", () => {
    const quote = (inside: string) => `<div dir="ltr">Answers below.</div><br><div class="gmail_quote gmail_quote_container"><div class="gmail_attr">On Fri, Nov 6, 2026 at 9:00 AM Milad wrote:<br></div>${inside}</div>`;
    const answered = quote(`<blockquote class="gmail_quote"><div>Doors at 8?</div></blockquote><div><br></div><div>Yes, 8.</div><blockquote class="gmail_quote">Parking?<div class="gmail_quote"><blockquote>Older</blockquote>Older answer</div></blockquote><div>Behind the venue.</div>`);
    expect(htmlToText(answered, { newOnly: true })).toBe("Answers below.\n\nYes, 8.\n\nBehind the venue.");
    // A signature under the quote is no answer.
    expect(htmlToText(quote(`<blockquote>Doors?</blockquote><br><div class="gmail_signature">Sam</div>`), { newOnly: true })).toBe("Answers below.");
    // Nobody wrote anything in a forward.
    const forward = `<div>FYI</div><div class="gmail_quote"><div class="gmail_attr">---------- Forwarded message ---------<br>From: Sam</div><blockquote>Terms?</blockquote><div>I agree to pay 4000.</div></div>`;
    expect(htmlToText(forward, { newOnly: true })).toBe("FYI");
    const nested = "<div class=gmail_quote><blockquote>q</blockquote>".repeat(200);
    expect(htmlToText(`${nested}Deep answer`, { newOnly: true })).toBe("Deep answer");
  });

  test("a deep quote around a huge blank stretch is read in moments, so no email can hold up its mailbox", () => {
    const depth = 400;
    const html = `${"<div class=gmail_quote><blockquote></blockquote>".repeat(depth)}${" ".repeat(500_000)}Deep answer`;
    expect(htmlToText(html, { newOnly: true })).toBe("Deep answer");
  });
});
