/**
 * The lines of the conversation lists, each remembered with everything it was made from, so that a change has only the
 * lines it touches made again. The list code reads through one `RowSource`, so what a line depends on is what it read.
 */
import { at, INDEXES, keyOf, type LocalTable, type Row, type RowSource } from "./local-db";

interface Line { made: Promise<unknown>; readonly reads: Set<string> }

/** A lookup, by the index and the values it fixes. */
function lookupKey(table: LocalTable, index: string, fixed: readonly unknown[]): string {
  // All the copy keeps in memory of a message leaves out its date, so a lookup by date counts as one of the whole conversation.
  return `${table}.${index}:${keyOf(index === "by_conversation_date" ? fixed.slice(0, 1) : fixed)}`;
}

export class Lines {
  private readonly lines = new Map<string, Line>();
  /** By row or lookup: the lines that read it. */
  private readonly readers = new Map<string, Set<string>>();

  has(conversationId: string): boolean {
    return this.lines.has(conversationId);
  }

  /** The line of a conversation. `make` has to read through the source it is given. */
  get<Made>(conversationId: string, source: RowSource, make: (source: RowSource) => Promise<Made>): Promise<Made> {
    const known = this.lines.get(conversationId);
    if (known) return known.made as Promise<Made>;
    const line: Line = { made: Promise.resolve(), reads: new Set() };
    this.lines.set(conversationId, line);
    // Noted before the read itself: a change that lands while the line is being made forgets it like a finished one.
    const note = (read: string) => {
      if (line.reads.has(read) || this.lines.get(conversationId) !== line) return;
      line.reads.add(read);
      const readers = this.readers.get(read);
      if (readers) readers.add(conversationId);
      else this.readers.set(read, new Set([conversationId]));
    };
    note(conversationId);
    const made = make({
      get: (table, id) => { note(id); return source.get(table, id); },
      find: (table, index, fields, fixed) => { note(lookupKey(table, index, fixed)); return source.find(table, index, fields, fixed); },
      has: (table, id) => { note(id); return source.has(table, id); },
      url: (storageId) => { note(storageId); return source.url(storageId); },
    });
    line.made = made;
    made.catch(() => { if (this.lines.get(conversationId) === line) this.forget(conversationId); });
    return made;
  }

  /** A row came, went or changed: forgets the lines that read it, or a lookup it was or now is part of. */
  changed(id: string, table: LocalTable | null, ...rows: readonly (Row | null | undefined)[]): void {
    // While an empty device fills, no line is made yet, and working out every lookup of every row would cost it time.
    if (this.lines.size === 0) return;
    this.touch(id);
    if (!table) return;
    for (const row of rows) {
      if (!row) continue;
      for (const [index, fields] of Object.entries(INDEXES[table]) as [string, readonly string[]][]) {
        for (let fixed = 0; fixed <= fields.length; fixed++) this.touch(lookupKey(table, index, fields.slice(0, fixed).map((field) => at(row, field))));
      }
    }
  }

  clear(): void {
    this.lines.clear();
    this.readers.clear();
  }

  private touch(read: string): void {
    for (const conversationId of [...this.readers.get(read) ?? []]) this.forget(conversationId);
  }

  private forget(conversationId: string): void {
    const line = this.lines.get(conversationId);
    this.lines.delete(conversationId);
    for (const read of line?.reads ?? []) {
      const readers = this.readers.get(read);
      readers?.delete(conversationId);
      if (readers?.size === 0) this.readers.delete(read);
    }
  }
}
