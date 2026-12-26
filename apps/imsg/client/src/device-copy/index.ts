/**
 * The device's own copy of Comma's messages. It fills once, follows the server's change log (convex/comma/copy.ts),
 * and answers what the screens ask by running the server's own view code over its rows (convex/comma/views.ts).
 *
 * The rules that keep it right:
 * - A change and the copy's new place in the log are stored in one commit, and only then shown. After a crash the copy
 *   is at a moment the server was in, never behind something the user already saw. Only a disk without room breaks this
 *   (see `commit`).
 * - An answer from the server is applied whole or not at all, and never when it is older than what the copy has.
 * - The copy knows what it should hold. Anything missing or unreadable makes the answers say so and the copy fill again.
 *
 * Nothing here touches the network, the disk, the clock or the page except through `DeviceDeps`.
 */
import type { PaginationOptions } from "convex/server";

import { FOLLOWED } from "../../../../../convex/comma/followed";
import * as views from "../../../../../convex/comma/views";
import { VIEWS_VERSION } from "../../../shared/views-version";
import { rowAfter } from "../lib/row-after";

import { Lines } from "./lines";
import { localContext, Table, type LocalTable, type Row, type RowSource } from "./local-db";
import type { Act, Answer, CopyStatus, CreateDeviceCopy, DeviceCopy, DeviceDeps, Question, StoredWrite } from "./port";
import { fold, SearchIndex } from "./search";

/** Raise it when what is stored changes shape; an older copy is thrown away and filled again. */
const FORMAT = 1;
const BUCKETS = 64;
/** Rows gathered before the first fill writes them, so a conversation isn't rewritten for every message. */
const FILL_ROWS = 2_000;
const OPEN_CONVERSATIONS = 40;
/** How long another window's fill may stand still before this one takes it over. */
const FILL_STALL_MS = 10_000;
const RETRY_MS = 1_000;
/** A disk that stays full is tried less and less often, down to this. */
const SAVE_AGAIN_MS = 60_000;
/**
 * Lines made in one go, a millisecond or two of work. A list that lacks more, as after a start, lets others go first in
 * between. Opening a conversation takes several turns, and waits for one such go at each of them.
 */
const LINES_AT_ONCE = 20;
const EVERYTHING: PaginationOptions = { numItems: Number.MAX_SAFE_INTEGER - 1, cursor: null };
/** A sign-in being renewed can be refused for a moment. Refused this often, this far apart, access is gone. */
const DENIED_AFTER = 3;
const DENIED_EVERY_MS = 60_000;

const FOLLOW = "comma/copy:follow";
const FILL = "comma/copy:fill";
const STORES = ["meta", "rows", "messages", "html"] as const;
/** Signed file addresses, kept like a table of their own. */
const URLS = "urls";
type StoredTable = LocalTable | typeof URLS;
const SMALL = [...FOLLOWED.filter((table) => table !== "comma_messages"), URLS] as Exclude<StoredTable, "comma_messages">[];

type Place = readonly number[];

interface Meta {
  format: number;
  version: number;
  place: Place;
  filled: boolean;
  /** Where a first fill has got to, so a restart carries on. */
  fill?: { table: number; cursor: string | null };
  /** Every record that must exist: `table:bucket` for rows, and the buckets of the message counts. */
  rows: string[];
  counts: number[];
}

interface Followed {
  version: number;
  place: Place;
  rows: { table: LocalTable; id: string; row: Row | null }[];
  urls: Record<string, string>;
  /** With `more`: how much of the next line this part already gave. */
  within?: { shard: number; rows: number };
  more: boolean;
  refill: boolean;
}
interface Filled { rows: Row[]; urls: Record<string, string>; cursor: string; done: boolean }

type Change = { table: LocalTable; id: string; row: Row | null };
type MessageRow = Row & { conversationId: string; guid: string; gmail?: { html?: string; storedHtml?: true } };

const STORAGE_FIELDS = ["photoStorageId", "groupPhotoStorageId", "thumbStorageId", "originalStorageId"] as const;

/** What must be done before anything is built on the copy, from the least to the most thorough. */
const [NOTHING, READ, ERASE, GIVE_UP] = [0, 1, 2, 3];

type ListName = "conversations" | "emailThreads";
type ViewCtx = Parameters<typeof views.conversationsPage>[0];
type ListLine = Awaited<ReturnType<typeof views.withConversationState>>;

class Damaged extends Error {}
/** The disk moved on under this copy: another window wrote it. What is in memory no longer matches, so read it again. */
class Replaced extends Error {
  /** `older`: this window has everything the other one stored, and more. */
  constructor(readonly older = false) { super(); }
}

const isRefusal = (error: unknown) => error instanceof Error && /unauthorized/i.test(error.message);

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function bucketOf(id: string): number {
  let hash = 0;
  for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) | 0;
  return (hash >>> 0) % BUCKETS;
}

/** Whether `a` has seen everything `b` has. Places come from one log, so of two, one always has. */
const reaches = (a: Place, b: Place) => a.length === b.length && a.every((seq, shard) => seq >= b[shard]!);

/** What each instant update does to a conversation's row, by the mutation it belongs to. */
const INSTANT: Partial<Record<string, (row: never, args: never) => unknown>> = {
  "comma/triage:settle": (row, args: { anchor?: string }) => rowAfter.settle(row, args.anchor),
  "comma/triage:unsettle": (row) => rowAfter.unsettle(row),
  "comma/triage:setPinned": (row, args: { pinned: boolean }) => rowAfter.pin(row, args.pinned),
  "comma/triage:markUnread": (row) => rowAfter.markUnread(row),
  "comma/triage:markRead": (row, args: { at: number }) => rowAfter.read(row, args.at),
  "comma/later:snooze": (row, args: { until: number }) => rowAfter.snooze(row, args.until),
};

class Copy implements DeviceCopy {
  private readonly tables = new Map<StoredTable, Table>(SMALL.map((table) => [table, new Table()]));
  /** Each small table's rows by bucket, the unit they are stored in. */
  private readonly buckets = new Map<string, Map<string, Row>>();
  /** Messages by conversation, for the conversations read lately. */
  private readonly open = new Map<string, Table>();
  /** How many messages each conversation holds, by bucket. */
  private readonly counts = new Map<number, Map<string, number>>();
  /** What the list needs of every message: who sent it, how many replies it has, and where it lives. */
  private readonly facts = new Map<string, Row & { conversationId: string }>();
  private readonly byGuid = new Map<string, Set<string>>();
  private readonly index = new SearchIndex();
  /** The lines of both lists, changed in the same step as the rows they were made from. */
  private readonly lines = new Lines();
  /** Each list as of one generation, so that whoever else asks, or saves it, doesn't work it out again. */
  private readonly lists = new Map<ListName, { generation: number; list: Promise<ListLine[] | null> }>();

  private meta: Meta | null = null;
  /** The stored bytes this copy last read or wrote, which its next commit replaces. */
  private metaBytes: Uint8Array | null = null;
  /** Records changed in memory whose commit failed; the next one carries them. */
  private readonly unsaved = new Map<string, StoredWrite>();
  /** The last commit failed, so the disk is behind memory. `unsaved` can't tell: a place also moves without a record. */
  private diskBehind = false;
  private saveAgainSoon: (() => void) | null = null;
  private saveAgainMs = RETRY_MS;

  /** The list as last shown, read first so a launch doesn't wait for the rows. */
  private saved: { conversations: unknown[]; emailThreads: unknown[] } | null = null;
  private loaded: Promise<void> = Promise.resolve();
  private indexed: Promise<void> = Promise.resolve();
  private isLoaded = false;
  /** The last read of the disk found a record missing or unreadable. */
  private damaged = false;
  /** Read the disk again, erase the copy, or erase it because access is gone. It stays until that has succeeded. */
  private needs = NOTHING;
  /** A step that fills or follows is in the queue, or waiting to try again. */
  private fillWaits = false;
  /** The newest copy already shown, if it has been read again since. */
  private shown: Meta | null = null;
  private caughtUp = false;
  /** How many times in a row the server said this device may not read. */
  private refusals = 0;
  /** One refusal a minute counts, however often it is repeated. */
  private mayCountRefusal = true;
  /** This copy, not another window's, is doing the first fill. */
  private filling = false;
  private stopped = false;
  /** Counts applied changes; an answer computed across one is computed again. */
  private generation = 0;

  private queue: Promise<void> = Promise.resolve();
  /** Steps waiting to try again after a failure. One the server refuses isn't counted: it may never succeed. */
  private retrying = 0;
  private stopWatch: (() => void) | null = null;
  private readonly cleanups: (() => void)[] = [];
  private readonly overlays = new Set<{ conversationId: string; apply: (row: unknown) => unknown }>();
  private readonly followers = new Set<{ question: Question; onAnswer: (answer: Answer) => void; last: string | null }>();
  private readonly statusListeners = new Set<() => void>();
  private saveViewsSoon: (() => void) | null = null;

  constructor(private readonly deps: DeviceDeps) {}

  /* ---------------------------------------------------------------- starting and stopping */

  async start(): Promise<void> {
    this.cleanups.push(this.deps.server.onConnection(() => {
      if (!this.deps.server.connected()) this.setCaughtUp(false);
      else if (this.diskBehind) {
        this.saveAgainMs = RETRY_MS;
        this.saveAgainLater();
      }
    }));
    const early = this.load(true);
    // Every step waits until the disk has been read, so nothing is applied over rows that are still coming in.
    void this.enqueue(async () => {
      this.changed();
      void this.makeLines();
    });
    this.fillSoon();
    await early;
  }

  /**
   * Reads the disk into memory, all of it as one commit left it: if another window writes meanwhile, it reads again.
   * Answers wait for `loaded`, and for `indexed` where they need every message, because an empty table is not an empty
   * list. Resolves as soon as anything can be answered.
   */
  private load(first = false): Promise<void> {
    this.forget();
    this.meta = null;
    let ready = () => {};
    const early = new Promise<void>((resolve) => { ready = resolve; });
    const rows = async () => {
      for (;;) {
        this.metaBytes = await this.deps.storage.get("meta", "meta");
        const meta = this.metaBytes && await this.decode(this.metaBytes).then((value) => value as Meta, () => null);
        this.meta = meta && meta.format === FORMAT ? meta : null;
        if (!this.meta) break;
        if (first && this.meta.filled) {
          const views = await this.deps.storage.get("meta", "views");
          const saved = views && await this.decode(views).then((value) => value as { place: Place; code?: string; conversations: unknown[]; emailThreads: unknown[] }, () => null);
          // Saved after a commit, so a crash in between leaves an older one, which must not be shown. Nor may one that other
          // view code drew: after an update it would stay on screen until the next change arrives.
          if (saved && saved.code === VIEWS_VERSION && JSON.stringify(saved.place) === JSON.stringify(this.meta.place)) {
            this.saved = saved;
            ready();
          }
        }
        await this.loadRows(this.meta);
        if (await this.diskIsOurs()) break;
        this.forget();
      }
      // A question asked before this began may have looked since, and found every conversation empty.
      this.open.clear();
      this.isLoaded = true;
      this.statusChanged();
      ready();
    };
    this.loaded = rows();
    this.indexed = this.loaded.then(async () => {
      if (!this.meta) return;
      await this.loadMessages();
      if (this.stopped || await this.diskIsOurs()) return;
      await this.load();
      await this.indexed;
    });
    this.loaded.catch(ready);
    this.indexed.catch(() => {});
    return early;
  }

  /**
   * Waits until the disk has been read, and then does what the copy needs before anything is built on it. When that
   * fails, `needs` still says so, and whatever step comes next tries again.
   */
  private async putRight(): Promise<void> {
    await this.indexed.catch(() => { this.need(READ); });
    if (this.damaged) this.need(ERASE);
    if (this.needs === NOTHING) return;
    this.stopWatching();
    this.setCaughtUp(false);
    while (this.needs !== NOTHING) {
      if (this.needs === READ) {
        void this.load();
        await this.indexed;
        if (this.needs === READ) this.needs = this.damaged ? ERASE : NOTHING;
      } else await this.startOver();
    }
    this.changed();
    this.fillSoon();
  }

  private need(what: number): void {
    this.needs = Math.max(this.needs, what);
  }

  private async loadRows(meta: Meta): Promise<void> {
    const stored = new Map(await this.deps.storage.entries("rows"));
    await Promise.all(meta.rows.map(async (key) => {
      const [table, bucket] = [key.slice(0, key.indexOf(":")) as StoredTable, new Map<string, Row>()];
      const bytes = stored.get(key);
      const rows = bytes && await this.decode(bytes).then((value) => value as Row[], () => null);
      if (!rows) {
        this.damaged = true;
        return;
      }
      for (const row of rows) {
        bucket.set(row._id, row);
        this.tables.get(table)!.put(row);
      }
      this.buckets.set(key, bucket);
    }));
    await Promise.all(meta.counts.map(async (bucket) => {
      const bytes = stored.get(`counts:${bucket}`);
      const counts = bytes && await this.decode(bytes).then((value) => value as Record<string, number>, () => null);
      if (counts) this.counts.set(bucket, new Map(Object.entries(counts)));
      else this.damaged = true;
    }));
  }

  /** Finds every message once: where it lives, its guid, and its text for search. */
  private async loadMessages(): Promise<void> {
    const stored = new Map(await this.deps.storage.entries("messages"));
    for (const counts of this.counts.values()) {
      for (const [conversationId, count] of counts) {
        const bytes = stored.get(conversationId);
        const rows = bytes && await this.decode(bytes).then((value) => value as MessageRow[], () => null);
        if (!rows || rows.length !== count) {
          this.damaged = true;
          continue;
        }
        for (const row of rows) this.locate(row, (entry) => this.index.load(entry));
        stored.delete(conversationId);
        if (this.stopped) return;
      }
    }
  }

  stop(): void {
    this.stopped = true;
    this.stopWatch?.();
    this.saveViewsSoon?.();
    this.saveAgainSoon?.();
    for (const cleanup of this.cleanups) cleanup();
    this.followers.clear();
    this.statusListeners.clear();
  }

  /* ---------------------------------------------------------------- following the server */

  /**
   * Runs one step at a time, and resolves once this one has run. A step that fails leaves the copy as it was, and runs
   * again once that is put right. One that needs the server steps aside meanwhile, so nothing local waits for it.
   * Only here is it known that the disk is not merely a step ahead, with a write of this window's own on its way.
   */
  private enqueue(step: () => Promise<void>): Promise<void> {
    return new Promise((resolve) => {
      const attempt = () => {
        this.queue = this.queue.then(async () => {
          while (!this.stopped) {
            try {
              await this.putRight();
              await step();
              break;
            } catch (error) {
              if (this.stopped) break;
              if (error instanceof Replaced) this.need(READ);
              else if (error instanceof Damaged) this.need(ERASE);
              else {
                const refused = isRefusal(error);
                if (!refused) this.retrying++;
                this.cleanups.push(this.deps.after(refused ? DENIED_EVERY_MS : RETRY_MS, () => {
                  if (!refused) this.retrying--;
                  attempt();
                }));
                return;
              }
            }
          }
          resolve();
        });
      };
      attempt();
    });
  }

  /** Whoever is already waiting to fill does it for everyone. */
  private fillSoon(): void {
    if (this.fillWaits) return;
    this.fillWaits = true;
    void this.enqueue(async () => {
      await this.fillAndWatch();
      this.fillWaits = false;
    });
  }

  private async fillAndWatch(): Promise<void> {
    if (!this.meta?.filled) await this.fill();
    if (!this.stopWatch) this.watch();
  }

  private watch(): void {
    this.stopWatching();
    if (this.stopped || !this.meta) return;
    const after = this.meta.place;
    let failed = false;
    let stop: (() => void) | null = null;
    const cancel = () => { stop?.(); stop = null; };
    stop = this.deps.server.watch(FOLLOW, { after }, (value) => {
      if (failed) return;
      this.refusals = 0;
      void this.enqueue(() => this.receive(value as Followed, after));
    }, (error) => {
      // The server refused the read, for example while it deploys. A failed read repeats itself, so it is let go.
      if (failed) return;
      failed = true;
      cancel();
      this.stopWatching();
      this.setCaughtUp(false);
      if (isRefusal(error)) this.refused();
      else this.refusals = 0;
      this.stopWatch = this.deps.after(RETRY_MS, () => this.watch());
    });
    if (failed) cancel();
    else this.stopWatch = cancel;
  }

  /** One read. Refused, it counts like a refused live read: during a first fill there is no other. */
  private async read<T>(name: string, args: Record<string, unknown>): Promise<T> {
    try {
      const value = await this.deps.server.query(name, args) as T;
      this.refusals = 0;
      return value;
    } catch (error) {
      if (isRefusal(error)) this.refused();
      throw error;
    }
  }

  /** Refused often enough, this device may no longer read these messages, so it keeps none. */
  private refused(): void {
    if (!this.mayCountRefusal) return;
    this.mayCountRefusal = false;
    this.cleanups.push(this.deps.after(DENIED_EVERY_MS, () => { this.mayCountRefusal = true; }));
    if (++this.refusals < DENIED_AFTER) return;
    this.refusals = 0;
    // Without a copy too: the list saved beside it may still be there. Unsent drafts live elsewhere and stay. If access
    // comes back, it fills again.
    this.need(GIVE_UP);
    void this.enqueue(async () => {});
  }

  private stopWatching(): void {
    this.stopWatch?.();
    this.stopWatch = null;
  }

  /** `after` is the place it was asked from: it holds only what changed since then. */
  private async receive(first: Followed, after: Place): Promise<void> {
    const meta = this.meta;
    if (!meta?.filled) return await this.fillAndWatch();
    // Reading the disk again can land on an older place than this was asked from. Applied there, it would skip every
    // change in between and never be noticed. The copy has asked again from where it is.
    if (first.version === meta.version && !reaches(meta.place, after)) return;
    // Late, repeated or out of order: the copy already has all of it.
    if (first.version < meta.version || (first.version === meta.version && !first.refill && !reaches(first.place, meta.place))) return;
    const all = await this.gather(first, meta.version);
    if (!all) {
      // Ask again before throwing anything away: the answer may have been an old one.
      const now = await this.read<Followed>(FOLLOW, { after: meta.place });
      if (now.version === meta.version && !now.refill) return await this.receive(now, meta.place);
      this.need(ERASE);
      await this.putRight();
      return await this.fillAndWatch();
    }
    const moved = !reaches(meta.place, all.place);
    if (all.changes.length > 0 || moved) await this.apply(all.changes, all.urls, { ...meta, place: all.place });
    if (moved) this.watch();
    this.setCaughtUp(this.deps.server.connected());
  }

  /** All of an answer that came in parts. Applying one part would show a moment the server was never in. Null: fill again. */
  private async gather(first: Followed, version: number): Promise<{ changes: Change[]; urls: Record<string, string>; place: Place } | null> {
    const changes = new Map<string, Change>();
    const urls: Record<string, string> = {};
    for (let answer = first; ;) {
      if (answer.version !== version || answer.refill) return null;
      for (const change of answer.rows) changes.set(change.id, change);
      Object.assign(urls, answer.urls);
      if (!answer.more) return { changes: [...changes.values()], urls, place: answer.place };
      answer = await this.read<Followed>(FOLLOW, { after: answer.place, ...(answer.within ? { within: answer.within } : {}) });
    }
  }

  /** The first fill: note the place, read every table, then catch up from that place before calling it filled. */
  private async fill(): Promise<void> {
    if (!this.meta) {
      await this.sweep();
      const start = await this.read<Followed>(FOLLOW, {});
      const meta: Meta = { format: FORMAT, version: start.version, place: start.place, filled: false, fill: { table: 0, cursor: null }, rows: [], counts: [] };
      await this.commit([], meta);
      this.meta = meta;
    } else if (!this.filling) {
      // Another window may be filling. Let it, unless it stopped.
      for (let before = this.metaBytes; ;) {
        await this.wait(FILL_STALL_MS);
        const now = await this.deps.storage.get("meta", "meta");
        if (!sameBytes(now, before)) {
          const theirs = now && await this.decode(now).then((value) => value as Meta, () => null);
          if (!theirs || theirs.filled) throw new Replaced();
          before = now;
          continue;
        }
        // It stopped. Carry on from what it stored, which this window has to have read.
        if (!sameBytes(now, this.metaBytes)) throw new Replaced();
        break;
      }
    }
    this.filling = true;
    let gathered: Change[] = [];
    let urls: Record<string, string> = {};
    let { table, cursor } = this.meta.fill ?? { table: 0, cursor: null };
    while (table < FOLLOWED.length) {
      const name = FOLLOWED[table]!;
      const page = await this.read<Filled>(FILL, { table: name, cursor });
      if (this.stopped) return;
      for (const row of page.rows) gathered.push({ table: name, id: row._id, row });
      Object.assign(urls, page.urls);
      if (page.done) { table++; cursor = null; } else cursor = page.cursor;
      if (gathered.length >= FILL_ROWS || table === FOLLOWED.length) {
        await this.apply(gathered, urls, { ...this.meta, fill: { table, cursor } });
        gathered = [];
        urls = {};
      }
    }
    // The pages were read at different moments; this brings all of them to one.
    const { fill: _fill, ...meta } = this.meta;
    const all = await this.gather(await this.read<Followed>(FOLLOW, { after: meta.place }), meta.version);
    if (!all) throw new Damaged();
    await this.apply(all.changes, all.urls, { ...meta, place: all.place, filled: true });
    this.filling = false;
  }

  /**
   * Removes what no place accounts for: what an older format stored, or an erase that was cut short. A fill would write
   * over only some of it, and a device that lost access never fills, so this asks the server nothing.
   */
  private async sweep(): Promise<void> {
    const left = await Promise.all(STORES.map(async (store) => (await this.deps.storage.entries(store)).map(([key]): StoredWrite => ({ store, key, value: null }))));
    if (left.every((some) => some.length === 0)) return;
    // Another window may have begun a copy of its own meanwhile, and that one stays.
    if (!await this.deps.storage.commit(left.flat(), { store: "meta", key: "meta", value: this.metaBytes })) throw new Replaced();
    this.metaBytes = null;
  }

  /** Throws the copy away. Whoever asks next fills it again. */
  private async startOver(): Promise<void> {
    const what = this.needs;
    // Damage another window has already repaired is not a reason to throw its copy away, but revocation always erases.
    if (what === ERASE && this.metaBytes && !await this.diskIsOurs()) {
      if (this.needs === what) this.needs = READ;
      return;
    }
    await this.deps.storage.clear();
    this.forget();
    this.meta = null;
    this.metaBytes = null;
    this.loaded = this.indexed = Promise.resolve();
    // There is nothing left to read, also when the first read never succeeded.
    this.isLoaded = true;
    if (this.needs === what) this.needs = NOTHING;
  }

  /** Whether the disk still holds what this copy last read or wrote. */
  private async diskIsOurs(): Promise<boolean> {
    return sameBytes(await this.deps.storage.get("meta", "meta"), this.metaBytes);
  }

  private forget(): void {
    // Re-reading can land on an older place than was already shown, for example when this window couldn't write.
    if (this.meta?.filled && (!this.shown || reaches(this.meta.place, this.shown.place))) this.shown = this.meta;
    for (const table of this.tables.keys()) this.tables.set(table, new Table());
    for (const map of [this.buckets, this.open, this.counts, this.facts, this.byGuid, this.unsaved]) map.clear();
    this.index.clear();
    this.diskIsLevel();
    this.lines.clear();
    this.lists.clear();
    this.saved = null;
    this.damaged = false;
    this.filling = false;
    this.generation++;
  }

  /** False while the copy is behind something it has already shown. */
  private isCurrent(): boolean {
    if (!this.meta?.filled || this.damaged || this.needs !== NOTHING) return false;
    return !this.shown || this.shown.version !== this.meta.version || reaches(this.meta.place, this.shown.place);
  }

  /* ---------------------------------------------------------------- applying a change */

  /** Stores the rows and the new place in one commit, then shows them. */
  private async apply(changes: readonly Change[], urls: Record<string, string>, meta: Meta): Promise<void> {
    const small: { table: Exclude<StoredTable, "comma_messages">; id: string; row: Row | null }[] = [];
    const threads = new Map<string, Map<string, MessageRow>>();
    const thread = async (conversationId: string) => {
      let rows = threads.get(conversationId);
      if (!rows) threads.set(conversationId, rows = new Map(await this.messagesOf(conversationId)));
      return rows;
    };
    const html = new Map<string, string | null>();
    for (const change of changes) {
      for (const field of STORAGE_FIELDS) {
        const id = change.row?.[field];
        if (typeof id === "string") small.push({ table: URLS, id, row: { _id: id, _creationTime: 0, url: urls[id] ?? null } });
      }
      if (change.table !== "comma_messages") {
        small.push({ table: change.table, id: change.id, row: change.row });
        continue;
      }
      const row = change.row as MessageRow | null;
      const home = this.facts.get(change.id)?.conversationId;
      if (home !== undefined && home !== row?.conversationId) (await thread(home)).delete(change.id);
      if (row) (await thread(row.conversationId)).set(change.id, withoutHtml(row));
      if (row?.gmail?.html !== undefined) html.set(change.id, row.gmail.html);
      else if (home !== undefined) html.set(change.id, null);
    }

    const buckets = new Map<string, Map<string, Row>>();
    for (const { table, id, row } of small) {
      const key = `${table}:${bucketOf(id)}`;
      let bucket = buckets.get(key);
      if (!bucket) buckets.set(key, bucket = new Map(this.buckets.get(key)));
      if (row) bucket.set(id, row);
      else bucket.delete(id);
    }
    const counts = new Map<number, Map<string, number>>();
    for (const [conversationId, rows] of threads) {
      const key = bucketOf(conversationId);
      let bucket = counts.get(key);
      if (!bucket) counts.set(key, bucket = new Map(this.counts.get(key)));
      if (rows.size > 0) bucket.set(conversationId, rows.size);
      else bucket.delete(conversationId);
    }

    const keys = new Set(meta.rows);
    for (const [key, bucket] of buckets) if (bucket.size > 0) keys.add(key); else keys.delete(key);
    const countKeys = new Set(meta.counts);
    for (const [key, bucket] of counts) if (bucket.size > 0) countKeys.add(key); else countKeys.delete(key);
    const next: Meta = { ...meta, rows: [...keys], counts: [...countKeys] };

    const writes = await Promise.all([
      ...[...buckets].map(([key, bucket]) => this.write("rows", key, bucket.size > 0 ? [...bucket.values()] : null)),
      ...[...counts].map(([key, bucket]) => this.write("rows", `counts:${key}`, bucket.size > 0 ? Object.fromEntries(bucket) : null)),
      ...[...threads].map(([id, rows]) => this.write("messages", id, rows.size > 0 ? [...rows.values()] : null)),
      ...[...html].map(([id, text]) => this.write("html", id, text)),
    ]);
    if (this.stopped) return;
    await this.commit(writes, next);
    if (this.stopped) return;

    // Everything below runs in one go, so no answer sees half of it.
    this.meta = next;
    this.saved = null;
    for (const [key, bucket] of buckets) this.buckets.set(key, bucket);
    for (const { table, id, row } of small) {
      const rows = this.tables.get(table)!;
      this.lines.changed(id, table === URLS ? null : table, rows.rows.get(id), row);
      if (row) rows.put(row); else rows.remove(id);
    }
    for (const [key, bucket] of counts) this.counts.set(key, bucket);
    for (const change of changes) {
      if (change.table !== "comma_messages") continue;
      this.lines.changed(change.id, "comma_messages", this.facts.get(change.id), change.row);
      this.lose(change.id);
      if (change.row) this.locate(change.row as MessageRow, (entry) => this.index.put(entry), change.id);
    }
    for (const [conversationId, rows] of threads) {
      if (!this.open.has(conversationId)) continue;
      const table = new Table();
      for (const row of rows.values()) table.put(row);
      this.open.set(conversationId, table);
    }
    this.generation++;
    this.changed();
  }

  /**
   * Writes the records and the new place together, unless another window got there first. A change the disk has no room
   * for is stored later (`saveAgain`). Closed before that, the next start has the older copy, and without a connection
   * it shows what this window had already seen go. While the disk stays full, nothing can be stored to prevent that.
   */
  private async commit(writes: readonly StoredWrite[], meta: Meta): Promise<void> {
    // Kept apart until the disk has answered: `unsaved` is read as what memory is at, and memory hasn't moved yet.
    const all = new Map(this.unsaved);
    for (const write of writes) all.set(`${write.store}\n${write.key}`, write);
    const bytes = await this.encode(meta);
    let done: boolean;
    try {
      done = await this.deps.storage.commit([...all.values(), { store: "meta", key: "meta", value: bytes }],
        { store: "meta", key: "meta", value: this.metaBytes });
    } catch (error) {
      // A first fill can wait for room. A change can't: it is shown from memory, and the disk keeps the older,
      // whole copy until a commit goes through with everything it missed.
      if (!meta.filled) throw error;
      for (const [key, write] of all) this.unsaved.set(key, write);
      this.diskBehind = true;
      this.saveAgainLater();
      return;
    }
    if (done) {
      this.metaBytes = bytes;
      this.unsaved.clear();
      this.diskIsLevel();
      this.deps.storage.tellOthers();
      return;
    }
    const current = await this.deps.storage.get("meta", "meta");
    const theirs = current && await this.decode(current).then((value) => value as Meta, () => null);
    if (!theirs || theirs.format !== meta.format || theirs.version !== meta.version || !theirs.filled || !meta.filled) throw new Replaced();
    // The other window follows the same log, so at the same place it stored the same. At any other place memory has to
    // be read again. If the disk is ahead, `metaBytes` still says so. If it is behind, that window may have stored a
    // message that is gone since and that this one never heard of, and writing over it would leave it there.
    const older = reaches(meta.place, theirs.place);
    if (!older || !reaches(theirs.place, meta.place)) throw new Replaced(older);
    this.metaBytes = current;
    this.unsaved.clear();
    this.diskIsLevel();
  }

  private diskIsLevel(): void {
    this.diskBehind = false;
    this.saveAgainSoon?.();
    this.saveAgainSoon = null;
    this.saveAgainMs = RETRY_MS;
  }

  private saveAgainLater(): void {
    if (this.stopped || this.saveAgainSoon) return;
    this.saveAgainSoon = this.deps.after(this.saveAgainMs, () => {
      this.saveAgainSoon = null;
      void this.enqueue(() => this.saveAgain());
    });
    this.saveAgainMs = Math.min(this.saveAgainMs * 2, SAVE_AGAIN_MS);
  }

  /** Brings the disk up to memory after a commit that failed, also when the server has nothing new to say. */
  private async saveAgain(): Promise<void> {
    if (!this.diskBehind || !this.meta?.filled) return;
    try {
      await this.commit([], this.meta);
    } catch (error) {
      // Reading the disk again would take this window back to what another one stored, where a message that is gone may
      // still be. Without a connection it would stay there, so it keeps what it shows until there is one.
      if (!(error instanceof Replaced) || !error.older || this.deps.server.connected()) throw error;
    }
    if (!this.diskBehind) this.saveViewsLater();
  }

  /* ---------------------------------------------------------------- finding messages */

  private locate(row: MessageRow, index: (entry: Parameters<SearchIndex["put"]>[0]) => void, id = row._id): void {
    const { _id, _creationTime, conversationId, platform, accountId, guid, sender, replyCount } = row;
    this.facts.set(id, { _id, _creationTime, conversationId, platform, accountId, guid, sender, replyCount });
    let homes = this.byGuid.get(row.guid);
    if (!homes) this.byGuid.set(row.guid, homes = new Set());
    homes.add(id);
    const associated = row.isTapback === true || (row.imessage as { isAssociatedMessage?: boolean } | undefined)?.isAssociatedMessage === true;
    if (row.retracted === true || associated || typeof row.text !== "string") return;
    index({
      id, conversationId: row.conversationId, date: row.dateCreated as number, created: row._creationTime, text: fold(row.text),
      fromMe: row.isFromMe === true, platform: (row.platform as string | undefined) ?? "imessage",
    });
  }

  private lose(id: string): void {
    this.facts.delete(id);
    this.index.remove(id);
    // Ids of rows that are gone stay behind here; looking them up finds no home.
  }

  /** A conversation's messages as stored. An email's page is stored apart and put back only for an answer (`withHtml`). */
  private async messagesOf(conversationId: string): Promise<[string, MessageRow][]> {
    const open = this.open.get(conversationId);
    if (open) return [...open.rows] as [string, MessageRow][];
    const count = this.counts.get(bucketOf(conversationId))?.get(conversationId) ?? 0;
    if (count === 0) return [];
    const rows = await this.stored<MessageRow[]>("messages", conversationId);
    if (rows.length !== count) throw new Damaged();
    return rows.map((row) => [row._id, row]);
  }

  /** A record that must exist, as of the moment memory is at. */
  private async stored<T>(store: string, key: string): Promise<T> {
    const unsaved = this.unsaved.get(`${store}\n${key}`);
    const bytes = unsaved ? unsaved.value : await this.deps.storage.get(store, key);
    if (!unsaved && !await this.diskIsOurs()) throw new Replaced();
    const value = bytes && await this.decode(bytes).then((decoded) => decoded as T, () => null);
    if (value === null || value === undefined) throw new Damaged();
    return value;
  }

  private async withHtml<T>(rows: readonly T[]): Promise<T[]> {
    return await Promise.all(rows.map(async (row) => {
      const { _id, gmail } = row as unknown as MessageRow;
      if (!gmail?.storedHtml) return row;
      const { storedHtml: _storedHtml, ...rest } = gmail;
      return { ...row, gmail: { ...rest, html: await this.stored<string>("html", _id) } };
    }));
  }

  private async openConversation(conversationId: string): Promise<Table> {
    for (;;) {
      const held = this.open.get(conversationId);
      if (held) {
        this.open.delete(conversationId);
        this.open.set(conversationId, held);
        return held;
      }
      const generation = this.generation;
      const rows = await this.messagesOf(conversationId);
      // Read across a change: what came back may be older than what the copy holds now.
      if (generation !== this.generation) continue;
      const table = new Table();
      for (const [, row] of rows) table.put(row);
      this.open.set(conversationId, table);
      const oldest = this.open.keys().next();
      if (this.open.size > OPEN_CONVERSATIONS && !oldest.done) this.open.delete(oldest.value);
      return table;
    }
  }

  private readonly source: RowSource = {
    get: async (table, id) => {
      if (table !== "comma_messages") return this.tables.get(table)!.rows.get(id) ?? null;
      const home = this.facts.get(id)?.conversationId;
      return home === undefined ? null : (await this.openConversation(home)).rows.get(id) ?? null;
    },
    find: async (table, index, fields, fixed) => {
      if (table !== "comma_messages") return this.tables.get(table)!.find(index, fields, fixed);
      if (index === "by_conversation_date") return (await this.openConversation(String(fixed[0]))).find(index, fields, fixed);
      await this.indexed;
      const homes = new Set(this.withGuid(fields, fixed).map((fact) => fact.conversationId));
      const found = await Promise.all([...homes].map(async (home) => (await this.openConversation(home)).find(index, fields, fixed)));
      return found.flat().sort((a, b) => a._creationTime - b._creationTime);
    },
    has: (table, id) => table === "comma_messages" ? this.facts.has(id) : this.tables.get(table)!.rows.has(id),
    url: (storageId) => (this.tables.get(URLS)!.rows.get(storageId)?.url as string | null | undefined) ?? null,
  };

  private withGuid(fields: readonly string[], fixed: readonly unknown[]): (Row & { conversationId: string })[] {
    return [...this.byGuid.get(String(fixed[fields.indexOf("guid")])) ?? []].map((id) => this.facts.get(id))
      .filter((fact) => fact !== undefined).filter((fact) => fields.every((field, i) => fact[field] === fixed[i]))
      .sort((a, b) => a._creationTime - b._creationTime);
  }

  /** For lists: a message found by its guid is only its facts, so a list never opens a conversation. */
  private readonly listSource: RowSource = {
    ...this.source,
    find: async (table, index, fields, fixed) => {
      if (table !== "comma_messages" || index === "by_conversation_date") return await this.source.find(table, index, fields, fixed);
      await this.indexed;
      return this.withGuid(fields, fixed);
    },
  };

  /* ---------------------------------------------------------------- answering */

  private readonly ctx = localContext(this.source) as unknown as ViewCtx;
  private readonly listCtx = localContext(this.listSource) as unknown as ViewCtx;

  /**
   * A list as of `generation`, or null when something changed meanwhile. Which conversations it holds, and in what order,
   * is read again every time. Only their lines are remembered.
   */
  private list(name: ListName, generation: number): Promise<ListLine[] | null> {
    const known = this.lists.get(name);
    if (known?.generation === generation) return known.list;
    const list = this.makeList(name, generation);
    this.lists.set(name, { generation, list });
    list.catch(() => { if (this.lists.get(name)?.list === list) this.lists.delete(name); });
    return list;
  }

  private async makeList(name: ListName, generation: number): Promise<ListLine[] | null> {
    const { page } = await (name === "conversations" ? views.conversationsListed : views.emailThreadsListed)(this.listCtx, EVERYTHING);
    const lineOf = (conversation: (typeof page)[number]) => this.lines.get(conversation._id, this.listSource,
      (source) => views.withConversationState(localContext(source) as unknown as ViewCtx, conversation));
    const missing = page.filter(({ _id }) => !this.lines.has(_id));
    for (let from = 0; ; from += LINES_AT_ONCE) {
      // The rows moved on, or are being read again: a line made now from the conversation as it was would stay.
      if (generation !== this.generation) return null;
      if (from + LINES_AT_ONCE >= missing.length) return await Promise.all(page.map(lineOf));
      await Promise.all(missing.slice(from, from + LINES_AT_ONCE).map(lineOf));
      await this.letOthersGo();
    }
  }

  /**
   * Gives whatever waits its turn, such as a conversation being opened. The queue can wait for a list, so this may not
   * wait for a timer alone: those can be slowed down, or run only once the queue is empty. A message to itself needs no
   * timer, but in WebKit it passes through the page, which can be busy. Whichever comes first ends the pause.
   */
  private letOthersGo(): Promise<void> {
    return new Promise((resolve) => {
      const cancel = this.deps.after(0, resolve);
      // The iPhone app's engine has no such messages.
      if (typeof MessageChannel === "undefined") return;
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = () => {
        port1.close();
        cancel();
        resolve();
      };
      port2.postMessage(null);
    });
  }

  /** After a start the saved lists are shown, and the first change would find no line made. */
  private async makeLines(): Promise<void> {
    for (const name of ["conversations", "emailThreads"] as const) await this.list(name, this.generation).catch(() => null);
  }

  async ask(question: Question): Promise<Answer> {
    for (;;) {
      const generation = this.generation;
      try {
        const value = await this.answer(question, generation);
        if (generation === this.generation) return { value, complete: this.isCurrent() };
      } catch (error) {
        if (!(error instanceof Replaced) && !(error instanceof Damaged)) throw error;
        // While this window stores a change, the disk is a step ahead of memory. In the queue nothing is being stored, so
        // if it fails there too, the copy is put right first.
        await this.enqueue(async () => { await this.answer(question, this.generation); });
        if (!this.stopped) continue;
        const nothing = question.ask === "messages" ? { rows: [], done: false }
          : question.ask === "search" ? { rows: [], total: 0, conversationIds: [] } : question.ask === "conversation" ? null : [];
        return { value: nothing, complete: false };
      }
    }
  }

  private async answer(question: Question, generation: number): Promise<unknown> {
    if (this.saved && question.ask === "conversations") return this.overlaid(this.saved.conversations);
    if (this.saved && question.ask === "emailThreads") return this.overlaid(this.saved.emailThreads);
    await this.loaded;
    switch (question.ask) {
      case "conversations":
      case "emailThreads": return this.overlaid(await this.list(question.ask, generation) ?? []);
      case "conversation": {
        const row = await views.conversationById(this.listCtx, question.conversationId);
        return row && this.overlaid([row])[0];
      }
      case "messages": {
        const { page, isDone } = await views.messagesPage(this.ctx, question.conversationId, { ...EVERYTHING, numItems: question.count });
        return { rows: await this.withHtml(page), done: isDone };
      }
      case "window": {
        const { ask: _ask, ...args } = question;
        return await this.withHtml(await views.messageWindowRows(this.ctx, args));
      }
      case "search": {
        await this.indexed;
        const { ask: _ask, query, count, ...filter } = question;
        const { ids, total, conversationIds } = this.index.search(query, filter, count);
        const read = views.listReader(this.ctx);
        const rows = await Promise.all(ids.map(async (entry) => {
          const row = await this.source.get("comma_messages", entry.id);
          return row && await views.withSenderNames(this.ctx, row as never, read);
        }));
        return { rows: await this.withHtml(rows.filter((row) => row !== null)), total, conversationIds };
      }
    }
  }

  private overlaid(rows: readonly unknown[]): unknown[] {
    if (this.overlays.size === 0) return [...rows];
    return rows.map((row) => {
      let shown = row;
      for (const overlay of this.overlays) if ((row as Row)._id === overlay.conversationId) shown = overlay.apply(shown);
      return shown;
    });
  }

  follow(question: Question, onAnswer: (answer: Answer) => void): () => void {
    const follower = { question, onAnswer, last: null as string | null };
    this.followers.add(follower);
    void this.tell(follower);
    return () => { this.followers.delete(follower); };
  }

  private async tell(follower: { question: Question; onAnswer: (answer: Answer) => void; last: string | null }): Promise<void> {
    let answer: Answer;
    try {
      answer = await this.ask(follower.question);
    } catch {
      // The disk could not be read just now, and nothing else asks for this until something changes.
      this.cleanups.push(this.deps.after(RETRY_MS, () => { if (this.followers.has(follower)) void this.tell(follower); }));
      return;
    }
    const text = JSON.stringify(answer);
    if (this.stopped || !this.followers.has(follower) || text === follower.last) return;
    follower.last = text;
    follower.onAnswer(answer);
  }

  private changed(): void {
    if (this.stopped) return;
    for (const follower of this.followers) void this.tell(follower);
    this.statusChanged();
    this.saveViewsLater();
  }

  private saveViewsLater(): void {
    this.saveViewsSoon?.();
    this.saveViewsSoon = this.deps.after(500, () => { void this.enqueue(() => this.saveViews()); });
  }

  /** Keeps the list as shown, so the next launch paints it without reading the rows. */
  private async saveViews(): Promise<void> {
    this.saveViewsSoon = null;
    // Beside a place the disk hasn't reached, a start would not read it. It is saved once the disk is level.
    if (!this.meta?.filled || this.diskBehind || this.saved) return;
    // In the queue, so no change lands between these lists and the place they are saved under. After an instant update they
    // may be null, and it has asked for another save.
    const { generation, meta: { place } } = this;
    const [conversations, emailThreads] = [await this.list("conversations", generation), await this.list("emailThreads", generation)];
    if (!conversations || !emailThreads) return;
    const write = await this.write("meta", "views", { place, code: VIEWS_VERSION, conversations, emailThreads });
    await this.deps.storage.commit([write], { store: "meta", key: "meta", value: this.metaBytes }).catch(() => false);
  }

  /* ---------------------------------------------------------------- what the user does */

  async act({ mutation, args }: Act): Promise<unknown> {
    const instant = INSTANT[mutation];
    const overlay = instant && typeof args.conversationId === "string"
      ? { conversationId: args.conversationId, apply: (row: unknown) => instant(row as never, args as never) } : null;
    if (overlay) {
      this.overlays.add(overlay);
      this.generation++;
      this.changed();
    }
    try {
      const result = await this.deps.server.mutate(mutation, args);
      if (overlay) await this.catchUp();
      return result;
    } finally {
      if (overlay) {
        this.overlays.delete(overlay);
        this.generation++;
        this.changed();
      }
    }
  }

  /** Resolves once the copy holds everything the server had when this was called. */
  private async catchUp(): Promise<void> {
    await this.enqueue(async () => {
      if (!this.meta?.filled) return;
      const after = this.meta.place;
      await this.receive(await this.read<Followed>(FOLLOW, { after }), after);
    });
  }

  /* ---------------------------------------------------------------- status */

  status(): CopyStatus {
    return { loaded: this.isLoaded, filled: this.isCurrent(), caughtUp: this.caughtUp };
  }

  onStatus(run: () => void): () => void {
    this.statusListeners.add(run);
    return () => { this.statusListeners.delete(run); };
  }

  private setCaughtUp(value: boolean): void {
    if (this.caughtUp === value) return;
    this.caughtUp = value;
    this.statusChanged();
  }

  private statusChanged(): void {
    if (!this.stopped) for (const listener of this.statusListeners) listener();
  }

  async idle(): Promise<void> {
    while (!this.stopped) {
      const queue = this.queue;
      await queue;
      if (queue !== this.queue) continue;
      if ((this.retrying === 0 || !this.deps.server.connected()) && !this.saveAgainSoon) return;
      await this.wait(RETRY_MS);
    }
  }

  /* ---------------------------------------------------------------- bytes */

  private async write(store: string, key: string, value: unknown): Promise<StoredWrite> {
    return { store, key, value: value === null ? null : await this.encode(value) };
  }
  private async encode(value: unknown): Promise<Uint8Array> {
    return await this.deps.cipher.seal(encoder.encode(JSON.stringify(value)));
  }
  private async decode(bytes: Uint8Array): Promise<unknown> {
    return JSON.parse(decoder.decode(await this.deps.cipher.open(bytes)));
  }
  private wait(ms: number): Promise<void> {
    return new Promise((resolve) => { this.cleanups.push(this.deps.after(ms, resolve)); });
  }
}

function withoutHtml(row: MessageRow): MessageRow {
  if (row.gmail?.html === undefined) return row;
  const { html: _html, ...gmail } = row.gmail;
  return { ...row, gmail: { ...gmail, storedHtml: true } };
}

function sameBytes(a: Uint8Array | null, b: Uint8Array | null): boolean {
  return a === b || (a !== null && b !== null && a.length === b.length && a.every((byte, i) => byte === b[i]));
}

export const createDeviceCopy: CreateDeviceCopy = (deps) => new Copy(deps);
