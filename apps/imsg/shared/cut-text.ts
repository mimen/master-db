/**
 * The first `max` characters of `text`, without the first half of an emoji at the end. Convex refuses to store, take or
 * return half an emoji, so a plain slice fails the whole call.
 */
export function cutText(text: string, max: number): string {
  return text.slice(0, max > 0 && /[\uD800-\uDBFF]/.test(text[max - 1] ?? "") && text.length > max ? max - 1 : max);
}
