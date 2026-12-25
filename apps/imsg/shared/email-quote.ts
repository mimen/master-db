/**
 * The lines where a reply's quoted history starts, as Gmail, Apple Mail and Outlook write them. A line of underscores
 * can be a blank to sign on, so it counts only above a header in any language, a Teams invite or a mailing list's footer,
 * and not above the labels of a signature block.
 */
export const QUOTE_START = [
  /^On .+(\n.+)?wrote:\s*$/m,
  /^-{2,}\s*(Original Message|Forwarded message)\s*-{2,}/im,
  /^_{10,}[^\S\n]*\n(?:[^\S\n]*\n)*[^\S\n]*(?:(?!(?:Name|Print|Signature|Signed|By|Title|Date|Company|Address|Phone|Email|Tenant|Landlord|Witness|Buyer|Seller|Client|Agenda|Notes)\b)\*?\p{L}{2,12}\s?[:：]|Microsoft Teams|\S.* mailing list)/mu,
  /^From: .+\n(Sent|Date): /m,
];

/** Each line naming who wrote the `>` lines under it, over one line or two. For `replaceAll` only: `test` and `exec` would remember where they stopped. */
export const MARKED_ATTRIBUTION = /^On .+(\n.+)?wrote:[^\S\n]*\n(?:[^\S\n]*\n)*(?=>)/gm;
/** Something written under a `>` line: an answer between the quoted lines. */
export const INLINE_ANSWER = /^>.*\n(?:[^\S\n]*\n)*(?!>)[^\S\n]*\S/m;

/**
 * A plain-text email split where its quoted history starts: the first attribution line or `>` line. Null when it quotes
 * nothing, when the quote is all there is (as in a bare forward), or when the sender wrote inline answers between `>`
 * quoted lines (so neither the reader nor models lose those answers behind a fold).
 */
export function splitQuote(text: string): { fresh: string; quote: string } | null {
  const normal = text.replace(/\r\n/g, "\n");
  const starts = [...QUOTE_START, /^>/m].flatMap((pattern) => pattern.exec(normal)?.index ?? []);
  if (!starts.length) return null;
  const at = Math.min(...starts);
  const fresh = normal.slice(0, at).trimEnd();
  if (!fresh.trim()) return null;
  const quote = normal.slice(at);
  // Keep inline replies between `>` quoted lines visible to readers and models.
  if (INLINE_ANSWER.test(quote)) return null;
  return { fresh, quote };
}
