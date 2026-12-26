/**
 * What surrounds the device copy, and what it answers. The Mac app runs the copy in a Web Worker, the iPhone runs it in
 * the app's own engine, and the run's judge runs it with every one of these dependencies misbehaving. Its own copy of
 * these types lives with it, so a change here has to be agreed there.
 */

/* ------------------------------------------------------------------ what the judge gives the copy */

/** The copy's only way to reach the server. The judge may delay, drop, repeat, reorder or refuse anything here. */
export interface DeviceServer {
  /** One read at one moment. Rejects when there is no connection. Names look like "comma/copy:follow". */
  query(name: string, args: Record<string, unknown>): Promise<unknown>;
  /**
   * A live read, as Convex gives one: `onValue` runs with the first answer and again whenever the answer changes.
   * While disconnected it is silent, and after a reconnect it answers again. Returns a function that stops it.
   */
  watch(name: string, args: Record<string, unknown>, onValue: (value: unknown) => void, onError: (error: Error) => void): () => void;
  /** Something the user did. Rejects when the server refuses it. While disconnected it waits and is sent once connected. */
  mutate(name: string, args: Record<string, unknown>): Promise<unknown>;
  connected(): boolean;
  /** Runs on every change of `connected()`. Returns a function that stops it. */
  onConnection(run: () => void): () => void;
}

export interface StoredWrite {
  store: string;
  key: string;
  /** null deletes. */
  value: Uint8Array | null;
}

/** What survives a crash. Two windows of the app are two copies over one storage. */
export interface DeviceStorage {
  get(store: string, key: string): Promise<Uint8Array | null>;
  entries(store: string): Promise<Array<[key: string, value: Uint8Array]>>;
  /**
   * All or nothing. With `only`, it writes nothing and answers false unless that key still holds exactly those bytes,
   * checked in the same transaction, so of two windows writing at once one always loses and has to look again.
   */
  commit(writes: readonly StoredWrite[], only?: StoredWrite): Promise<boolean>;
  /** Removes everything the copy ever stored. */
  clear(): Promise<void>;
  /** Tells the other windows that something was committed, and hears it from them. Messages may be late, never needed. */
  tellOthers(): void;
  onOthers(run: () => void): () => void;
}

/** What is stored passes through here first. The judge can use a plain one, or a real one to look for readable text. */
export interface DeviceCipher {
  seal(bytes: Uint8Array): Promise<Uint8Array>;
  /** Rejects when the bytes were changed or were sealed with another key. */
  open(bytes: Uint8Array): Promise<Uint8Array>;
}

export interface DeviceDeps {
  server: DeviceServer;
  storage: DeviceStorage;
  cipher: DeviceCipher;
  /** Milliseconds since 1970 by this device's clock, which may be wrong by a day. */
  now(): number;
  /** Runs once, later. Returns a function that cancels it. */
  after(ms: number, run: () => void): () => void;
}

/* ------------------------------------------------------------------ what a person can see */

/**
 * The same questions the app asks the server today. Each answer has the shape of the old function's result, with the
 * pages joined: rows in the old function's order, each row deeply equal to the old one once everything is quiet.
 *
 * One field is excepted: `gmail.historyId` on a conversation, Gmail's own bookmark. The server moves it about 47,000
 * times a day without telling devices, because each notice would make every device read again. No screen shows it and
 * no client code reads it (`grep -rn historyId apps/imsg/client apps/imsg/shared` finds nothing). Drop it from both sides.
 */
export type Question =
  /** Every row of `comma/queries:listConversations`. */
  | { ask: "conversations" }
  /** Every row of `comma/queries:listEmailThreads`. */
  | { ask: "emailThreads" }
  /** `comma/queries:getConversation`, a row or null. */
  | { ask: "conversation"; conversationId: string }
  /** The newest `count` rows of `comma/queries:listMessages`, newest first, and whether that is all of them. */
  | { ask: "messages"; conversationId: string; count: number }
  /** `comma/history:messageWindow` with the same arguments. */
  | { ask: "window"; conversationId: string; around?: number; before?: number; after?: number }
  /**
   * The newest `count` messages containing all the words, with the totals. Not the old search: that one stops at 50. The words and
   * messages it matches are described in "Search" below.
   */
  | { ask: "search"; query: string; count: number; conversationId?: string; from?: "me" | "them"; platform?: "imessage" | "slack" | "gmail"; exceptPlatform?: "imessage" | "slack" | "gmail" };

export interface Answer {
  /**
   * For "conversations", "emailThreads" and "window", rows. For "messages", `{ rows, done }`. For "conversation", a row
   * or null. For "search", `{ rows, total, conversationIds }`: rows as `comma/queries:searchMessages` returns them, how
   * many messages match in all, and every conversation with a match, the one with the newest match first. Asking with a
   * larger `count` reaches the rest.
   */
  value: unknown;
  /**
   * False when the device knows it may be missing something here: still filling, a gap it noticed, or a damaged record.
   * The app then waits for the server or says so. An answer that is missing something and says `true` is the worst
   * fault there is.
   */
  complete: boolean;
}

/**
 * Search. The query is split on whitespace. A message matches when its `text` contains every word, ignoring case and
 * accents (NFD with marks removed, then lower case). Words match anywhere in the text, so "lem" finds "lemon".
 * Unsent messages and associated ones (tapbacks) never match. Equal dates order by `_creationTime`, newest first.
 * Everything the old search returns must be in the answer, except where it matched by its own stemming or typo rules.
 */

/** What the user can do that shows at once and the server may still refuse. Names and arguments are today's mutations. */
export interface Act {
  mutation: string;
  args: Record<string, unknown>;
}

export interface CopyStatus {
  /** Everything stored has been read, so answers no longer wait on the disk. */
  loaded: boolean;
  /** The first fill, or a refill, has finished. */
  filled: boolean;
  /** Connected, and nothing the server has reported is still on its way to the answers. The app shows its offline bar until this is true. */
  caughtUp: boolean;
}

export interface DeviceCopy {
  /** Reads what is stored and starts following the server. Resolves once stored answers are available, connected or not. */
  start(): Promise<void>;
  /** Answers from the device alone. It never waits for the server. */
  ask(question: Question): Promise<Answer>;
  /** Runs `onAnswer` with the current answer and again whenever it changes. Returns a function that stops it. */
  follow(question: Question, onAnswer: (answer: Answer) => void): () => void;
  /**
   * Shows the result at once and sends the mutation. Resolves when the server accepted it and the answers include the
   * server's own version of it. Rejects when the server refused it, by which time the answers no longer show it.
   */
  act(act: Act): Promise<unknown>;
  status(): CopyStatus;
  onStatus(run: () => void): () => void;
  /**
   * Resolves when everything received so far is in the answers and in storage. For tests. With a full disk it waits for
   * room; what needs a connection it doesn't wait for while there is none.
   */
  idle(): Promise<void>;
  /** Stops following and lets go of everything. Whatever was not committed is lost, as in a crash. */
  stop(): void;
}

export type CreateDeviceCopy = (deps: DeviceDeps) => DeviceCopy;
