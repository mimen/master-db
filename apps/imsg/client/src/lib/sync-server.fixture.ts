/**
 * A made-up Convex server for the real client: it speaks the sync protocol over a fake socket, so batching, instant
 * updates and confirmations are the client's own. Nothing is delivered until the test says so.
 */
type Json = Record<string, unknown>;
type Added = { type: "Add"; queryId: number; udfPath: string; args: Json[] } | { type: "Remove"; queryId: number };
type FromClient =
  | { type: "Connect" | "Event" | "Authenticate" }
  | { type: "ModifyQuerySet"; baseVersion: number; newVersion: number; modifications: Added[] }
  | { type: "Mutation"; requestId: number; udfPath: string; args: Json[] };

const encoded = (ts: number) => {
  const bytes = Buffer.alloc(8);
  bytes.writeBigUInt64LE(BigInt(ts));
  return bytes.toString("base64");
};

/** `mutate` refuses a write by throwing. */
export function syncServer(answer: (name: string, args: Json) => unknown, mutate: (name: string, args: Json) => unknown) {
  const queries = new Map<number, { name: string; args: Json; last: string }>();
  const outbox: Json[] = [];
  let at = { querySet: 0, ts: 0, identity: 0 };
  let socket: { onopen?: (event: unknown) => void; onmessage?: (event: { data: string }) => void } | null = null;
  const version = (v: typeof at) => ({ ...v, ts: encoded(v.ts) });
  const nameOf = (path: string) => path.replace(/\.js(?=:)/, "");
  const updated = (queryId: number) => {
    const query = queries.get(queryId)!;
    const value = answer(query.name, query.args);
    query.last = JSON.stringify(value);
    return { type: "QueryUpdated", queryId, value, logLines: [], journal: null };
  };
  const move = (next: typeof at, modifications: Json[]) => {
    outbox.push({ type: "Transition", startVersion: version(at), endVersion: version(next), modifications });
    at = next;
  };
  /** Everything whose answer is no longer the one last sent. */
  const changed = () => [...queries].filter(([, query]) => JSON.stringify(answer(query.name, query.args)) !== query.last).map(([id]) => updated(id));
  const hear = (message: FromClient) => {
    if (message.type === "ModifyQuerySet") {
      const added: Json[] = [];
      for (const change of message.modifications) {
        if (change.type === "Remove") queries.delete(change.queryId);
        else {
          queries.set(change.queryId, { name: nameOf(change.udfPath), args: change.args[0] ?? {}, last: "" });
          added.push(updated(change.queryId));
        }
      }
      move({ ...at, querySet: message.newVersion }, added);
    } else if (message.type === "Mutation") {
      let result: unknown;
      try {
        result = mutate(nameOf(message.udfPath), message.args[0] ?? {});
      } catch (error) {
        outbox.push({ type: "MutationResponse", requestId: message.requestId, success: false, result: String(error), logLines: [] });
        return;
      }
      const ts = at.ts + 1;
      outbox.push({ type: "MutationResponse", requestId: message.requestId, success: true, result, ts: encoded(ts), logLines: [] });
      move({ ...at, ts }, changed());
    }
  };
  class Socket {
    onopen?: (event: unknown) => void;
    onmessage?: (event: { data: string }) => void;
    onclose?: (event: unknown) => void;
    onerror?: (event: unknown) => void;
    constructor() {
      socket = this;
      setTimeout(() => this.onopen?.({}), 0);
    }
    send(data: string) { hear(JSON.parse(data) as FromClient); }
    close() {}
  }
  return {
    Socket: Socket as unknown as typeof WebSocket,
    /** How many live queries there are of one name. */
    asked: (name: string) => [...queries.values()].filter((query) => query.name === name).length,
    /** Something changed on the server by itself. */
    push: () => { const modifications = changed(); if (modifications.length) move({ ...at, ts: at.ts + 1 }, modifications); },
    /** Hands over what waits, or the first `most` of it, each message as its own event. Returns how many there were. */
    async deliver(most = Infinity): Promise<number> {
      const messages = outbox.splice(0, most);
      for (const message of messages) {
        socket?.onmessage?.({ data: JSON.stringify(message) });
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      return messages.length;
    },
  };
}
