/** Search over every message's text, held in memory. A plain scan is fast enough, and it can't miss a match. */

export interface Entry {
  readonly id: string;
  readonly conversationId: string;
  readonly date: number;
  readonly created: number;
  /** Folded text: case and accents gone. */
  readonly text: string;
  readonly fromMe: boolean;
  readonly platform: string;
}

export interface SearchFilter {
  conversationId?: string;
  from?: "me" | "them";
  platform?: string;
  exceptPlatform?: string;
}

const ASCII = /^[\u0000-\u007f]*$/;

export function fold(text: string): string {
  return ASCII.test(text) ? text.toLowerCase() : text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

/** Zero only for the same message, so a place found by it is that message's own. */
const newerFirst = (a: Entry, b: Entry) => b.date - a.date || b.created - a.created || (a.id === b.id ? 0 : a.id < b.id ? 1 : -1);

export class SearchIndex {
  private readonly byId = new Map<string, Entry>();
  private ordered: Entry[] = [];
  private sorted = true;
  /** What the last query matched. Typing one more letter can only narrow it. */
  private last: { words: string[]; matches: Entry[] } | null = null;

  clear(): void {
    this.byId.clear();
    this.ordered = [];
    this.last = null;
  }

  /** Adds without keeping order, for loading many at once. */
  load(entry: Entry): void {
    this.byId.set(entry.id, entry);
    this.ordered.push(entry);
    this.sorted = false;
    this.last = null;
  }

  put(entry: Entry): void {
    this.remove(entry.id);
    this.byId.set(entry.id, entry);
    this.last = null;
    this.ordered.splice(this.position(entry), 0, entry);
  }

  remove(id: string): void {
    const old = this.byId.get(id);
    if (!old) return;
    this.byId.delete(id);
    this.last = null;
    this.ordered.splice(this.position(old), 1);
  }

  search(query: string, filter: SearchFilter, count: number): { ids: Entry[]; total: number; conversationIds: string[] } {
    const words = fold(query).split(/\s+/).filter(Boolean);
    if (words.length === 0) return { ids: [], total: 0, conversationIds: [] };
    this.sort();
    const narrows = this.last !== null && this.last.words.every((word) => words.some((next) => next.includes(word)));
    const matches = (narrows ? this.last!.matches : this.ordered).filter((entry) => words.every((word) => entry.text.includes(word)));
    this.last = { words, matches };
    const ids: Entry[] = [];
    const conversations = new Set<string>();
    let total = 0;
    for (const entry of matches) {
      if (filter.conversationId !== undefined && entry.conversationId !== filter.conversationId) continue;
      if (filter.from !== undefined && entry.fromMe !== (filter.from === "me")) continue;
      if (filter.platform !== undefined && entry.platform !== filter.platform) continue;
      if (filter.exceptPlatform !== undefined && entry.platform === filter.exceptPlatform) continue;
      total++;
      if (ids.length < count) ids.push(entry);
      conversations.add(entry.conversationId);
    }
    return { ids, total, conversationIds: [...conversations] };
  }

  private sort(): void {
    if (this.sorted) return;
    this.ordered.sort(newerFirst);
    this.sorted = true;
  }

  /** Where an entry is, or belongs. */
  private position(entry: Entry): number {
    this.sort();
    let low = 0;
    let high = this.ordered.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (newerFirst(this.ordered[middle]!, entry) < 0) low = middle + 1;
      else high = middle;
    }
    return low;
  }
}
