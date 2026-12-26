/**
 * Convex's read API over rows held on the device, so the server's own view code (convex/comma/views.ts) runs here
 * unchanged. It covers what that code uses: get, normalizeId, and index queries with order, filter, first, unique,
 * take, collect and paginate. An index the schema doesn't declare here throws, so a new server query can't be answered
 * wrongly by accident.
 */

export type Row = { _id: string; _creationTime: number } & Record<string, unknown>;

/** The indexes the view code reads, by table: the fields in order. `_creationTime` always follows them. */
export const INDEXES = {
  comma_accounts: { by_platform_externalId: ["platform", "externalId"] },
  comma_conversations: {
    by_platform_account_key: ["platform", "accountId", "conversationKey"],
    by_platform_conversationKey: ["platform", "conversationKey"],
    by_unlisted_lastMessageAt: ["unlisted", "lastMessageAt"],
    by_gmailInbox_lastMessageAt: ["gmail.inInbox", "lastMessageAt"],
  },
  comma_conversation_state: { by_conversationId: ["conversationId"] },
  comma_chat_aliases: { by_chatGuid: ["chatGuid"], by_conversationId: ["conversationId"] },
  people: {},
  identities: { by_normalized: ["normalized"], by_source_contact: ["source", "source_contact_id"] },
  tags: { by_person: ["person_id"], by_conversation: ["conversation_id"] },
  chat_crm: { by_conversation: ["conversation_id"] },
  comma_messages: {
    by_conversation_date: ["conversationId", "dateCreated"],
    by_platform_account_guid: ["platform", "accountId", "guid"],
    by_guid: ["guid"],
  },
  comma_reactions: { by_targetKey: ["targetKey"], by_conversationId: ["conversationId"] },
  comma_attachments: { by_messageGuid: ["messageGuid"], by_conversationId: ["conversationId"], by_guid: ["guid"] },
} as const satisfies Record<string, Record<string, readonly string[]>>;

export type LocalTable = keyof typeof INDEXES;

export function at(row: Row, path: string): unknown {
  if (!path.includes(".")) return row[path];
  let value: unknown = row;
  for (const key of path.split(".")) value = value === null || typeof value !== "object" ? undefined : (value as Record<string, unknown>)[key];
  return value;
}

/** Convex's order between the kinds of value these indexes hold. */
const rank = (value: unknown) => value === undefined ? 0 : value === null ? 1 : typeof value === "number" ? 2 : typeof value === "boolean" ? 3 : 4;
export function compareValues(a: unknown, b: unknown): number {
  const kind = rank(a) - rank(b);
  if (kind !== 0) return kind;
  return a === b ? 0 : (a as string) < (b as string) ? -1 : 1;
}

function comparator(fields: readonly string[]) {
  return (a: Row, b: Row) => {
    for (const field of fields) {
      const order = compareValues(at(a, field), at(b, field));
      if (order !== 0) return order;
    }
    return a._creationTime - b._creationTime || (a._id < b._id ? -1 : a._id > b._id ? 1 : 0);
  };
}

export const keyOf = (values: readonly unknown[]) => JSON.stringify(values.map((value) => value === undefined ? ["u"] : value));

/** Rows of one table, with the lookups that have been asked for so far kept up to date. */
export class Table {
  readonly rows = new Map<string, Row>();
  /** By index and how many of its fields the lookup fixes: rows by those values, in index order once read. */
  private readonly lookups = new Map<string, { fields: readonly string[]; fixed: number; groups: Map<string, { rows: Row[]; sorted: boolean }> }>();

  put(row: Row): void {
    const old = this.rows.get(row._id);
    if (old) this.unlink(old);
    this.rows.set(row._id, row);
    for (const lookup of this.lookups.values()) this.link(lookup, row);
  }

  remove(id: string): void {
    const old = this.rows.get(id);
    if (!old) return;
    this.unlink(old);
    this.rows.delete(id);
  }

  find(index: string, fields: readonly string[], fixed: readonly unknown[]): readonly Row[] {
    const name = `${index}:${fixed.length}`;
    let lookup = this.lookups.get(name);
    if (!lookup) {
      lookup = { fields, fixed: fixed.length, groups: new Map() };
      this.lookups.set(name, lookup);
      for (const row of this.rows.values()) this.link(lookup, row);
    }
    const group = lookup.groups.get(keyOf(fixed));
    if (!group) return [];
    if (!group.sorted) {
      group.rows.sort(comparator(fields));
      group.sorted = true;
    }
    return group.rows;
  }

  private link({ fields, fixed, groups }: { fields: readonly string[]; fixed: number; groups: Map<string, { rows: Row[]; sorted: boolean }> }, row: Row): void {
    const key = keyOf(fields.slice(0, fixed).map((field) => at(row, field)));
    const group = groups.get(key);
    if (group) {
      group.rows.push(row);
      group.sorted = false;
    } else groups.set(key, { rows: [row], sorted: true });
  }

  private unlink(row: Row): void {
    for (const { fields, fixed, groups } of this.lookups.values()) {
      const key = keyOf(fields.slice(0, fixed).map((field) => at(row, field)));
      const group = groups.get(key);
      const position = group ? group.rows.indexOf(row) : -1;
      if (position < 0) continue;
      if (group!.rows.length === 1) groups.delete(key);
      // A new array: a query may still be walking the old one.
      else group!.rows = group!.rows.filter((_, i) => i !== position);
    }
  }
}

/** Where rows come from. Small tables answer at once; messages load a conversation at a time. */
export interface RowSource {
  get(table: LocalTable, id: string): Promise<Row | null>;
  /** Rows whose first `fixed.length` index fields equal `fixed`, in index order. */
  find(table: LocalTable, index: string, fields: readonly string[], fixed: readonly unknown[]): Promise<readonly Row[]>;
  has(table: LocalTable, id: string): boolean;
  url(storageId: string): string | null;
}

type Test = (row: Row) => unknown;
const lift = (value: unknown): Test => typeof value === "function" ? value as Test : () => value;
const filters = {
  field: (path: string): Test => (row) => at(row, path),
  eq: (a: unknown, b: unknown): Test => { const [l, r] = [lift(a), lift(b)]; return (row) => l(row) === r(row); },
  neq: (a: unknown, b: unknown): Test => { const [l, r] = [lift(a), lift(b)]; return (row) => l(row) !== r(row); },
  and: (...tests: unknown[]): Test => { const all = tests.map(lift); return (row) => all.every((test) => test(row)); },
  or: (...tests: unknown[]): Test => { const all = tests.map(lift); return (row) => all.some((test) => test(row)); },
};

type Bound = { value: unknown; open: boolean };

class LocalQuery {
  private fields: readonly string[] = [];
  private index = "";
  private readonly fixed: unknown[] = [];
  private low: Bound | null = null;
  private high: Bound | null = null;
  private descending = false;
  private readonly tests: Test[] = [];

  constructor(private readonly source: RowSource, private readonly table: LocalTable) {}

  withIndex(name: string, range?: (q: unknown) => unknown): this {
    const fields = (INDEXES[this.table] as Record<string, readonly string[]>)[name];
    if (!fields) throw new Error(`The device copy has no index ${this.table}.${name}`);
    this.index = name;
    this.fields = fields;
    const builder = {
      eq: (_field: string, value: unknown) => { this.fixed.push(value); return builder; },
      gt: (_field: string, value: unknown) => { this.low = { value, open: true }; return builder; },
      gte: (_field: string, value: unknown) => { this.low = { value, open: false }; return builder; },
      lt: (_field: string, value: unknown) => { this.high = { value, open: true }; return builder; },
      lte: (_field: string, value: unknown) => { this.high = { value, open: false }; return builder; },
    };
    range?.(builder);
    return this;
  }

  order(direction: "asc" | "desc"): this {
    this.descending = direction === "desc";
    return this;
  }

  filter(build: (q: typeof filters) => unknown): this {
    this.tests.push(lift(build(filters)));
    return this;
  }

  private async rows(limit = Infinity): Promise<Row[]> {
    if (!this.index) throw new Error(`The device copy reads ${this.table} by index only`);
    const found = await this.source.find(this.table, this.index, this.fields, this.fixed);
    const next = this.fields[this.fixed.length];
    const out: Row[] = [];
    for (let i = 0; i < found.length && out.length < limit; i++) {
      const row = found[this.descending ? found.length - 1 - i : i]!;
      if (next !== undefined && (this.low || this.high)) {
        const value = at(row, next);
        if (this.low) { const order = compareValues(value, this.low.value); if (order < 0 || (order === 0 && this.low.open)) continue; }
        if (this.high) { const order = compareValues(value, this.high.value); if (order > 0 || (order === 0 && this.high.open)) continue; }
      }
      if (this.tests.every((test) => test(row))) out.push(row);
    }
    return out;
  }

  collect(): Promise<Row[]> { return this.rows(); }
  take(count: number): Promise<Row[]> { return this.rows(count); }
  async first(): Promise<Row | null> { return (await this.rows(1))[0] ?? null; }
  async unique(): Promise<Row | null> {
    const rows = await this.rows(2);
    if (rows.length > 1) throw new Error(`unique() found more than one row in ${this.table}.${this.index}`);
    return rows[0] ?? null;
  }
  async paginate({ numItems }: { numItems: number }): Promise<{ page: Row[]; isDone: boolean; continueCursor: string }> {
    const rows = await this.rows(numItems + 1);
    return { page: rows.slice(0, numItems), isDone: rows.length <= numItems, continueCursor: "" };
  }
}

/** `ctx` for the server's view code, reading from `source`. */
export function localContext(source: RowSource): { db: unknown; storage: unknown } {
  const tableOf = (id: string) => (Object.keys(INDEXES) as LocalTable[]).find((table) => source.has(table, id));
  return {
    db: {
      query: (table: LocalTable) => new LocalQuery(source, table),
      get: async (...args: [string] | [LocalTable, string]) => {
        const id = args.length === 2 ? args[1] : args[0];
        const table = args.length === 2 ? args[0] : tableOf(id);
        return table ? await source.get(table, id) : null;
      },
      // The server checks an id's form here. A string that isn't an id finds no row either way, so it reads the same.
      normalizeId: (_table: LocalTable, id: string) => id,
    },
    storage: { getUrl: async (id: string) => source.url(id) },
  };
}
