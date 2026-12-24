/** The lines where a reply's quoted history starts, as Gmail, Apple Mail and Outlook write them. */
export const QUOTE_START = [
  /^On .+(\n.+)?wrote:\s*$/m,
  /^-{2,}\s*(Original Message|Forwarded message)\s*-{2,}/im,
  /^From: .+\n(Sent|Date): /m,
  /^_{10,}\s*$/m,
];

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
  // If the quote uses `>` markers and non-empty non-`>` reply lines appear after a `>` line, keep inline replies visible.
  const lines = quote.split("\n");
  const firstQuoted = lines.findIndex((line) => line.startsWith(">"));
  if (firstQuoted >= 0 && lines.slice(firstQuoted + 1).some((line) => line.trim() !== "" && !line.startsWith(">"))) {
    return null;
  }
  return { fresh, quote };
}
