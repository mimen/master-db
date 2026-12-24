import { afterEach, describe, expect, test } from "bun:test";
import { ConvexProvider, type ConvexReactClient } from "convex/react";
import { getFunctionName, type FunctionReference } from "convex/server";
import { JSDOM } from "jsdom";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import type { ConversationId } from "@shared/types";
import { createCopyRuntime } from "@/device-copy/boot";
import type { CopyLink } from "@/device-copy/link";
import type { Answer, CopyStatus, Question } from "@/device-copy/port";
import { createSideBySide } from "@/device-copy/side-by-side";
import { ChatDirectoryContext, useConversation } from "@/hooks/use-chat-directory";
import type { ConvexConversation } from "./convex-adapters";
import { conversationStateVia } from "./conversation-state";
import {
  applyCopyEmailOverlays,
  applyCopyOverlays,
  applyCopyOverlayToRow,
  getCopyOverlays,
  rememberCopyEmailRow,
  resetCopyOverlaysForTests,
} from "./copy-overlays";
import { resetCopyForTests, setCopyRuntimeForTests } from "./copy-start";

const makeRow = (overrides: Partial<ConvexConversation> = {}): ConvexConversation => ({
  _id: "conv-1" as ConversationId,
  primaryChatGuid: "iMessage;-;+15550001",
  displayName: "Alex",
  participants: [{ address: "+15550001" }],
  unreadCount: 2,
  lastMessage: { guid: "m1", text: "hi", dateCreated: 100 },
  flags: { unresponded: true, unread: true },
  ...overrides,
});

afterEach(() => {
  resetCopyOverlaysForTests();
  resetCopyForTests();
});

describe("copy-overlays + conversationStateVia", () => {
  test("in-flight settle, unsettle, pin, markUnread, snooze, unsnooze, followUp, clearFollowUp, and read match Convex optimistic store with 0 sideBySide shortDiffs", async () => {
    const initialA = makeRow({
      _id: "conv-a" as ConversationId,
      lastMessage: { guid: "m1", text: "inbound", dateCreated: 100 },
      flags: { unresponded: true, unread: true },
      unreadCount: 2,
    });
    const initialB = makeRow({
      _id: "conv-b" as ConversationId,
      lastMessage: { guid: "m2", text: "outbound", dateCreated: 200, isFromMe: true },
      flags: { waiting: true },
      unreadCount: undefined,
    });

    let committedRows: ConvexConversation[] = [initialA, initialB];
    let liveRows: ConvexConversation[] = committedRows;
    const rawCopyRows = () => committedRows;

    const sbs = createSideBySide({ store: null, flushAfterMs: 0, now: () => 1_750_000_000_000 });

    type Ref = FunctionReference<"query"> | FunctionReference<"mutation">;
    const makeStore = () => ({
      getQuery: () => undefined,
      getAllQueries: (ref: Ref) =>
        getFunctionName(ref) === "comma/queries:listConversations"
          ? [{ args: { paginationOpts: { numItems: 50, cursor: null } }, value: { page: liveRows, isDone: true, continueCursor: "" } }]
          : [],
      setQuery: (ref: Ref, _args: unknown, value: { page: ConvexConversation[] }) => {
        if (getFunctionName(ref) === "comma/queries:listConversations") liveRows = value.page;
      },
    });

    let inflight: { resolve: () => void; reject: (err: Error) => void } | null = null;
    const client = {
      watchQuery: () => ({
        onUpdate: () => () => undefined,
        localQueryResult: () => ({ status: "sent", commandId: "cmd-1", clientKey: "k-1", result: { kind: "markRead" } }),
      }),
      mutation: async (_ref: unknown, args: unknown, options?: { optimisticUpdate?: (s: unknown, a: unknown) => void }) => {
        options?.optimisticUpdate?.(makeStore(), args);
        try {
          await new Promise<void>((resolve, reject) => {
            inflight = { resolve, reject };
          });
          committedRows = liveRows;
        } catch (err) {
          liveRows = committedRows;
          throw err;
        }
        return null;
      },
    };

    const state = conversationStateVia(client as never);

    const verifyInFlight = async (
      label: string,
      start: () => Promise<unknown>,
      assertOverlay: (patched: ConvexConversation[]) => void,
    ) => {
      const promise = start();
      const copyWithOverlays = applyCopyOverlays(rawCopyRows(), getCopyOverlays())!;
      assertOverlay(copyWithOverlays);
      const cmp = sbs.compare({
        key: "conversations",
        conversationIds: copyWithOverlays.map((r) => r._id),
        copyValue: copyWithOverlays,
        liveValue: liveRows,
        ready: true,
      });
      expect(cmp, `${label} in-flight comparison`).toEqual({ useCopy: true, differed: false, fallenBack: false });
      inflight!.resolve();
      await promise;
      expect(getCopyOverlays().length, `${label} overlay cleaned up`).toBe(0);
    };

    await verifyInFlight("settle", () => state.settle(initialA._id, "m1"), (rows) => {
      expect(rows[0]!.flags?.unresponded).toBeUndefined();
    });
    await verifyInFlight("unsettle", () => state.unsettle(initialA._id), (rows) => {
      expect(rows[0]!.flags?.unresponded).toBe(true);
    });
    await verifyInFlight("pin", () => state.pin(initialA._id, true), (rows) => {
      expect(rows[0]!.flags?.pinned).toBe(true);
    });
    await verifyInFlight("read", () => state.read(initialA._id, 100), (rows) => {
      expect(rows[0]!.flags?.unread).toBeUndefined();
      expect(rows[0]!.unreadCount).toBeUndefined();
    });
    await verifyInFlight("markUnread", () => state.markUnread(initialA._id), (rows) => {
      expect(rows[0]!.flags?.unread).toBe(true);
    });
    await verifyInFlight("snooze", () => state.snooze(initialA._id, 9_999), (rows) => {
      expect(rows[0]!.later?.snoozedUntil).toBe(9_999);
      expect(rows[0]!.flags?.unresponded).toBeUndefined();
    });
    await verifyInFlight("unsnooze", () => state.unsnooze(initialA._id), (rows) => {
      expect(rows[0]!.later?.snoozedUntil).toBeUndefined();
      expect(rows[0]!.flags?.unresponded).toBe(true);
    });
    await verifyInFlight("followUp", () => state.followUp(initialB._id, 8_888), (rows) => {
      expect(rows[1]!.later?.followUp).toEqual({ at: 8_888, since: 200, due: false });
    });
    await verifyInFlight("clearFollowUp", () => state.clearFollowUp(initialB._id), (rows) => {
      expect(rows[1]!.later?.followUp).toBeUndefined();
    });

    const record = sbs.readRecord();
    const totalShortDiffs = Object.values(record.days).reduce((sum, d) => sum + d.shortDiffs, 0);
    const totalLongDiffs = Object.values(record.days).reduce((sum, d) => sum + d.longDiffs, 0);
    expect(totalShortDiffs).toBe(0);
    expect(totalLongDiffs).toBe(0);
  });

  test("rejected mutations remove only their own token and roll back copyRows immediately while concurrent overlays stay intact", async () => {
    const base = makeRow({ _id: "conv-1" as ConversationId, flags: { unresponded: true } });
    const pending: Array<{ resolve: () => void; reject: (err: Error) => void }> = [];
    const client = {
      watchQuery: () => { throw new Error("unused"); },
      mutation: async () => {
        await new Promise<void>((resolve, reject) => {
          pending.push({ resolve, reject });
        });
        return null;
      },
    };
    const state = conversationStateVia(client as never);

    // Launch two concurrent mutations on the same conversation: pin (token 1) + markUnread (token 2).
    const pinP = state.pin(base._id, true);
    const unreadP = state.markUnread(base._id);

    const both = applyCopyOverlayToRow(base, getCopyOverlays())!;
    expect(both.flags?.pinned).toBe(true);
    expect(both.flags?.unread).toBe(true);

    // Reject pin -> pin rolls back immediately, while markUnread remains active!
    pending[0]!.reject(new Error("pin refused"));
    await expect(pinP).rejects.toThrow("pin refused");

    const onlyUnread = applyCopyOverlayToRow(base, getCopyOverlays())!;
    expect(onlyUnread.flags?.pinned).toBeUndefined();
    expect(onlyUnread.flags?.unread).toBe(true);

    // Reject markUnread -> rolls back completely to untouched base row!
    pending[1]!.reject(new Error("unread refused"));
    await expect(unreadP).rejects.toThrow("unread refused");

    expect(getCopyOverlays()).toEqual([]);
    expect(applyCopyOverlayToRow(base, getCopyOverlays())).toBe(base);
  });

  test("applyCopyEmailOverlays restores a known archived Gmail thread on unsettle and rolls back on refusal", async () => {
    const archivedEmail = makeRow({
      _id: "mail-archived" as ConversationId,
      platform: "gmail",
      flags: undefined,
      lastMessage: { guid: "g2", text: "See you Saturday", dateCreated: 500 },
    });
    const inboxEmail = makeRow({
      _id: "mail-inbox" as ConversationId,
      platform: "gmail",
      flags: { unresponded: true },
      lastMessage: { guid: "g1", text: "Earlier", dateCreated: 200 },
    });
    rememberCopyEmailRow(archivedEmail);

    let rejectUnsettle!: (err: Error) => void;
    const client = {
      watchQuery: () => { throw new Error("unused"); },
      mutation: async () => {
        await new Promise<void>((_resolve, reject) => { rejectUnsettle = reject; });
        return null;
      },
    };
    const state = conversationStateVia(client as never);

    const p = state.unsettle(archivedEmail._id);
    const patched = applyCopyEmailOverlays([inboxEmail], getCopyOverlays())!;
    expect(patched.map((r) => r._id as string)).toEqual(["mail-archived", "mail-inbox"]);
    expect(patched[0]!.flags?.unresponded).toBe(true);

    rejectUnsettle(new Error("refused"));
    await expect(p).rejects.toThrow("refused");
    const rolledBack = applyCopyEmailOverlays([inboxEmail], getCopyOverlays())!;
    expect(rolledBack.map((r) => r._id as string)).toEqual(["mail-inbox"]);
  });

  test("useConversation reflects in-flight copy overlay immediately and rolls back on refusal with zero shortDiffs", async () => {
    const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>");
    const prevDoc = Object.getOwnPropertyDescriptor(globalThis, "document");
    const prevWin = Object.getOwnPropertyDescriptor(globalThis, "window");
    const prevAct = Object.getOwnPropertyDescriptor(globalThis, "IS_REACT_ACT_ENVIRONMENT");
    Object.defineProperty(globalThis, "document", { value: dom.window.document, configurable: true, writable: true });
    Object.defineProperty(globalThis, "window", { value: dom.window, configurable: true, writable: true });
    Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { value: true, configurable: true, writable: true });

    const baseRow = makeRow({ _id: "conv-live" as ConversationId, flags: { unresponded: true } });
    let liveQueryVal: ConvexConversation | null = baseRow;
    const queryListeners = new Set<() => void>();
    const sbs = createSideBySide({ store: null, flushAfterMs: 0, now: () => 1_750_000_000_000 });

    const status: CopyStatus = { loaded: true, filled: true, caughtUp: true };
    const copyLink: CopyLink = {
      ask: async () => ({ value: baseRow, complete: true }),
      act: async () => null,
      follow: (_q: Question, onAnswer: (a: Answer) => void) => {
        onAnswer({ value: baseRow, complete: true });
        return () => undefined;
      },
      status: () => status,
      onStatus: () => () => undefined,
    };
    setCopyRuntimeForTests(createCopyRuntime(copyLink, sbs));

    let rejectPin!: (err: Error) => void;
    const fakeClient = {
      watchQuery: () => ({
        onUpdate: (cb: () => void) => {
          queryListeners.add(cb);
          return () => { queryListeners.delete(cb); };
        },
        localQueryResult: () => liveQueryVal,
        localQueryLogs: () => [],
      }),
      mutation: async (_ref: unknown, args: unknown, options?: { optimisticUpdate?: (s: unknown, a: unknown) => void }) => {
        const store = {
          getQuery: () => liveQueryVal,
          getAllQueries: () => [],
          setQuery: (_r: unknown, _a: unknown, next: ConvexConversation) => {
            liveQueryVal = next;
            for (const fn of queryListeners) fn();
          },
        };
        options?.optimisticUpdate?.(store, args);
        try {
          await new Promise<void>((_res, rej) => { rejectPin = rej; });
        } catch (err) {
          liveQueryVal = baseRow;
          for (const fn of queryListeners) fn();
          throw err;
        }
        return null;
      },
    } as unknown as ConvexReactClient;

    const state = conversationStateVia(fakeClient as never);
    let seenPinned: boolean | undefined;
    function Probe() {
      const chat = useConversation(baseRow._id);
      seenPinned = chat?.flags.pinned;
      return null;
    }

    const root = createRoot(dom.window.document.getElementById("root")!);
    try {
      await act(async () => {
        root.render(
          createElement(
            ConvexProvider,
            { client: fakeClient },
            createElement(ChatDirectoryContext.Provider, { value: null }, createElement(Probe)),
          ),
        );
      });
      expect(seenPinned).toBe(false);

      let pinPromise!: Promise<void>;
      await act(async () => {
        pinPromise = state.pin(baseRow._id, true);
      });
      expect(seenPinned).toBe(true);

      await act(async () => {
        rejectPin(new Error("server refused"));
        await pinPromise.catch(() => undefined);
      });
      expect(seenPinned).toBe(false);

      const record = sbs.readRecord();
      const shortDiffs = Object.values(record.days).reduce((sum, d) => sum + d.shortDiffs, 0);
      expect(shortDiffs).toBe(0);
    } finally {
      await act(async () => { root.unmount(); });
      const restore = (key: string, desc: PropertyDescriptor | undefined) => {
        if (desc) Object.defineProperty(globalThis, key, desc);
        else Reflect.deleteProperty(globalThis, key);
      };
      restore("document", prevDoc);
      restore("window", prevWin);
      restore("IS_REACT_ACT_ENVIRONMENT", prevAct);
      dom.window.close();
    }
  });
});
