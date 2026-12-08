// Ported from hub's convex/readCounter.helper.ts, which matched a production log exactly (2,130 documents).
// Named `.vitest.ts` so the Convex bundler skips it.
//
// Counts what Convex bills for reads inside convex-test: every index row a query examines up to its limit, filtered
// out or not, one read per db.get, and one read per patch or replace. Inserts and deletes are writes.
// convex-test 0.0.38 evaluates a whole index range eagerly and filters before slicing, so the counter replays the
// walk production makes: rows in index order, stopping when `take`/`first`/`unique` or the page fills.
export type Acc = {
  examined: number;
  examinedBytes: number;
  matches: number;
  gets: number;
  getBytes: number;
  patches: number;
  patchBytes: number;
  writes: number;
  writeBytes: number;
  queries: number;
  /** db.get on `_storage` (storage.getUrl) and `_scheduled_functions`; not in `docs`. */
  system: number;
};

export const emptyAcc = (): Acc => ({
  examined: 0, examinedBytes: 0, matches: 0, gets: 0, getBytes: 0, patches: 0, patchBytes: 0,
  writes: 0, writeBytes: 0, queries: 0, system: 0,
});

export const reads: { acc: Acc; counting: boolean; hooked: boolean } = { acc: emptyAcc(), counting: false, hooked: false };

/** The billed document count: examined index rows, gets, and patches. */
export const docsOf = (acc: Acc) => acc.examined + acc.gets + acc.patches;

type Doc = { _id: string };
type Operator = { filter?: unknown; limit?: number };
type Query = { source: unknown; operators: Operator[] };
type Fake = {
  get(id: string): Doc | null;
  patch(id: string, value: unknown): void;
  replace(id: string, value: unknown): void;
  insert(table: string, value: unknown): string;
  delete(id: string): void;
  paginate(args: { query: Query; cursor: string | null; pageSize: number }): unknown;
  getFile(id: string): unknown;
  commit(): void;
  _evaluateQuery(query: Query): Doc[];
  _iterateDocs(table: string, callback: (doc: Doc) => void): void;
  _documents: Record<string, Doc>;
  _writes: Record<string, Doc | null>[];
};

const tableOf = (id: string) => id.slice(id.indexOf(";") + 1);

// convex-test finds a table's rows by filtering every document id on every query, so a production-size fixture spends
// minutes there. Committed ids are kept per table instead; the rows and their order are unchanged.
const tables = new WeakMap<Fake, Map<string, Set<string>>>();
function committedIds(fake: Fake, table: string) {
  let byTable = tables.get(fake);
  if (!byTable) {
    byTable = new Map();
    for (const id of Object.keys(fake._documents)) committedSet(byTable, tableOf(id)).add(id);
    tables.set(fake, byTable);
  }
  return committedSet(byTable, table);
}
function committedSet(byTable: Map<string, Set<string>>, table: string) {
  let ids = byTable.get(table);
  if (!ids) byTable.set(table, (ids = new Set()));
  return ids;
}

// Documents carry bigints in component tables; bill them as decimals.
const billed = (doc: Doc) => JSON.stringify(doc, (_, v: unknown) => (typeof v === "bigint" ? v.toString() : v)).length;
const isSystem = (id: string) => id.endsWith(";_storage") || id.endsWith(";_scheduled_functions");

// The fake's own methods call get() and _evaluateQuery() internally; only the outermost call is the handler's.
let depth = 0;

/** Bills the walk from `cursor` until `limit` rows pass the query's filters. */
function walk(fake: Fake, evaluate: Fake["_evaluateQuery"], query: Query, limit: number | null, cursor: string | null) {
  const ordered = evaluate.call(fake, { ...query, operators: [] });
  const filtered = evaluate.call(fake, { ...query, operators: query.operators.filter((o) => "filter" in o) });
  const kept = new Set(filtered.map((d) => d._id));
  let start = 0;
  if (cursor !== null) start = ordered.findIndex((d) => d._id === cursor) + 1;
  let matches = 0;
  for (const doc of ordered.slice(start)) {
    reads.acc.examined += 1;
    reads.acc.examinedBytes += billed(doc);
    if (kept.has(doc._id) && ++matches === limit) break;
  }
  reads.acc.matches += matches;
  reads.acc.queries += 1;
  return filtered;
}

function install(proto: Fake & { __readCounter?: boolean }) {
  if (proto.__readCounter) return;
  proto.__readCounter = true;
  const { get, patch, replace, insert, paginate, getFile, commit, _evaluateQuery: evaluate } = proto;
  proto.commit = function (this: Fake) {
    const writes = this._writes.length === 1 ? this._writes[0]! : {};
    commit.call(this);
    for (const [id, doc] of Object.entries(writes)) {
      if (doc === null) committedIds(this, tableOf(id)).delete(id);
      else committedIds(this, tableOf(id)).add(id);
    }
  };
  proto._iterateDocs = function (this: Fake, table, callback) {
    const ids = new Set(committedIds(this, table));
    for (const level of this._writes) for (const id of Object.keys(level)) if (tableOf(id) === table) ids.add(id);
    for (const id of ids) {
      const doc = this.get(id);
      if (doc !== null) callback(doc);
    }
  };
  const remove = proto.delete;
  const inner = <A extends unknown[], R>(fn: (this: Fake, ...args: A) => R) => function (this: Fake, ...args: A): R {
    depth += 1;
    try {
      return fn.apply(this, args);
    } finally {
      depth -= 1;
    }
  };
  const bill = (doc: Doc | null, kind: "patch" | "write") => {
    if (!reads.counting || doc === null || depth > 0) return;
    if (kind === "patch") {
      reads.acc.patches += 1;
      reads.acc.patchBytes += billed(doc);
    } else {
      reads.acc.writes += 1;
      reads.acc.writeBytes += billed(doc);
    }
  };
  proto.get = function (this: Fake, id) {
    const doc = get.call(this, id);
    if (reads.counting && depth === 0 && doc !== null) {
      if (isSystem(id)) reads.acc.system += 1;
      else {
        reads.acc.gets += 1;
        reads.acc.getBytes += billed(doc);
      }
    }
    return doc;
  };
  proto.patch = function (this: Fake, id, value) {
    bill(get.call(this, id), "patch");
    return inner(patch).call(this, id, value);
  };
  proto.replace = function (this: Fake, id, value) {
    bill(get.call(this, id), "patch");
    return inner(replace).call(this, id, value);
  };
  proto.delete = function (this: Fake, id) {
    bill(get.call(this, id), "write");
    return inner(remove).call(this, id);
  };
  proto.insert = function (this: Fake, table, value) {
    const id = inner(insert).call(this, table, value);
    bill(get.call(this, id), "write");
    return id;
  };
  proto.getFile = inner(getFile);
  proto._evaluateQuery = function (this: Fake, query) {
    if (!reads.counting || depth > 0) return inner(evaluate).call(this, query);
    // The fake's own result is the filtered rows cut to the limit, so the walk's filtered rows stand in for it.
    const limit = query.operators.find((o) => "limit" in o)?.limit ?? null;
    const filtered = inner(walk).call(this, this, evaluate, query, limit, null);
    return limit === null ? filtered : filtered.slice(0, limit);
  };
  proto.paginate = function (this: Fake, args) {
    if (reads.counting && depth === 0) inner(walk).call(this, this, evaluate, args.query, args.pageSize, args.cursor);
    return inner(paginate).call(this, args);
  };
}

/** Installs the counter on convex-test's database. Call after the first `convexTest(...)`. */
export function hookReads() {
  if (reads.hooked) return;
  const db = (globalThis as { Convex?: { components?: Record<string, { db?: object }> } }).Convex?.components?.[""]?.db;
  if (!db || !("_evaluateQuery" in db)) throw new Error("convex-test database not found; call convexTest() first");
  install(Object.getPrototypeOf(db) as Fake);
  reads.hooked = true;
}

/**
 * Runs `fn` with the counter on and returns its result with the counts. `errors` is how many errors the call logged;
 * a call that throws fails its test and prints no line.
 */
export async function countReads<T>(fn: () => Promise<T>) {
  hookReads();
  reads.acc = emptyAcc();
  reads.counting = true;
  let errors = 0;
  const logError = console.error;
  console.error = (...args: unknown[]) => {
    errors++;
    logError(...args);
  };
  try {
    const result = await fn();
    return { result, errors, ...reads.acc, docs: docsOf(reads.acc) };
  } finally {
    reads.counting = false;
    console.error = logError;
  }
}

/** One line per site; the metric is last so a runner can take it as an arm. */
export function report(site: string, fields: { rows: number; errors: number; work: number; docs: number } & Record<string, number>) {
  const { docs, ...rest } = fields;
  console.warn(`site=${site} ${Object.entries(rest).map(([k, v]) => `${k}=${v}`).join(" ")} docs=${docs}`);
}
