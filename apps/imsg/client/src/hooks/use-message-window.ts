import type { ConversationId, Message } from "@shared/types";
import { useConvex, useQuery } from "convex/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Question } from "@/device-copy/port";

import type { JumpTarget, UseMessagesResult } from "./use-messages";

import { messageToMessage, type ConvexMessage } from "@/lib/convex-adapters";
import { shouldUseCopy, useCopyFollow, useCopyLink, useCopyStatus, useSideBySideFallenBack } from "@/lib/copy-start";
import { messageWindow, type MessageWindowArgs } from "@/lib/history-api";
import { mergeWindow, reconcileWindow, settleTemp, upsertMessage } from "@/lib/message-window";
import { afterPaint } from "@/lib/after-paint";
import { markOpenRendered, markOpenStart } from "@/lib/open-timing";

export function useMessageWindow(conversationId: ConversationId | null, target: JumpTarget | null): UseMessagesResult {
  const convexClient = useConvex();
  const link = useCopyLink();
  const copyStatus = useCopyStatus();
  const fallenBack = useSideBySideFallenBack();
  const around = target?.dateCreated;
  const targetGuid = target?.guid;

  const canUseCopy = link !== null && copyStatus.filled && !fallenBack;
  const copyQuestion = useMemo<Question | null>(
    () => (canUseCopy && conversationId && around !== undefined ? { ask: "window", conversationId, around } : null),
    [canUseCopy, conversationId, around],
  );
  const copyAnswer = useCopyFollow(copyQuestion);
  const copyBatch = canUseCopy && copyAnswer?.complete ? (copyAnswer.value as ConvexMessage[]) : undefined;

  const liveBatch = useQuery(messageWindow, conversationId && around !== undefined
    ? { conversationId, around } : "skip");

  const useCopy = useMemo(() => {
    if (copyBatch === undefined || !conversationId || around === undefined) return false;
    if (liveBatch === undefined) return true;
    return shouldUseCopy({
      key: `window:${conversationId}:${around}`,
      conversationIds: [conversationId],
      copyValue: copyBatch,
      liveValue: liveBatch,
      ready: copyStatus.caughtUp,
    });
  }, [copyBatch, conversationId, around, liveBatch, copyStatus.caughtUp]);

  const batch = useCopy && copyBatch !== undefined ? copyBatch : liveBatch;

  const [messages, setMessages] = useState<Message[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [hasNewer, setHasNewer] = useState(false);
  const generation = useRef(0);
  const previousBatch = useRef<Message[] | undefined>(undefined);
  const pagingOlder = useRef(false);
  const pagingNewer = useRef(false);
  const loadedOlder = useRef(false);
  const loadedNewer = useRef(false);
  const pageSubscriptions = useRef(new Map<string, () => void>());

  useEffect(() => {
    generation.current++;
    pagingOlder.current = false;
    pagingNewer.current = false;
    previousBatch.current = undefined;
    loadedOlder.current = false;
    loadedNewer.current = false;
    setMessages([]);
    setHasMore(false);
    setHasNewer(false);
    if (conversationId) markOpenStart(conversationId);
    const subscriptions = pageSubscriptions.current;
    return () => {
      generation.current++;
      for (const unsubscribe of subscriptions.values()) unsubscribe();
      subscriptions.clear();
    };
  }, [conversationId, around, targetGuid]);

  useEffect(() => {
    if (!batch || !conversationId || around === undefined) return;
    const remote = batch.map(messageToMessage);
    const fetched = new Set(remote.map((message) => message.guid));
    const removed = new Set((previousBatch.current ?? []).filter((message) => !fetched.has(message.guid)).map((message) => message.guid));
    const initial = previousBatch.current === undefined;
    setMessages((current) => initial ? mergeWindow(current, remote)
      : reconcileWindow(current.filter((message) => !removed.has(message.guid)), remote));
    previousBatch.current = remote;
    if (!loadedOlder.current) setHasMore(remote.filter((message) => message.dateCreated <= around).length >= 40);
    if (!loadedNewer.current) setHasNewer(remote.filter((message) => message.dateCreated > around).length >= 40);
    afterPaint(() => markOpenRendered(conversationId, true));
  }, [batch, conversationId, around, targetGuid]);

  const load = useCallback((direction: "before" | "after") => {
    const latch = direction === "before" ? pagingOlder : pagingNewer;
    const edge = direction === "before" ? messages[0] : messages.at(-1);
    if (!conversationId || !edge || latch.current) return;
    const gen = generation.current;
    latch.current = true;
    const args = { conversationId: conversationId as MessageWindowArgs["conversationId"], [direction]: edge.dateCreated };
    const key = JSON.stringify(args);

    const applyConvex = () => convexClient.query(messageWindow, args).then((rows) => {
      if (generation.current !== gen) return;
      (direction === "before" ? loadedOlder : loadedNewer).current = true;
      const remote = rows.map(messageToMessage);
      setMessages((current) => reconcileWindow(current, remote));
      if (!pageSubscriptions.current.has(key)) {
        // Every loaded historical page stays live for edits, reactions and
        // retractions, including pages outside the original anchored window.
        let previous = remote;
        const watch = convexClient.watchQuery(messageWindow, args);
        const refresh = () => {
          if (generation.current !== gen) return;
          const nextBatch = watch.localQueryResult();
          if (!nextBatch) return;
          const next = nextBatch.map(messageToMessage);
          const fetched = new Set(next.map((message) => message.guid));
          const removed = new Set(previous.filter((message) => !fetched.has(message.guid)).map((message) => message.guid));
          previous = next;
          setMessages((current) => reconcileWindow(current.filter((message) => !removed.has(message.guid)), next));
        };
        const unsubscribe = watch.onUpdate(refresh);
        pageSubscriptions.current.set(key, unsubscribe);
        refresh();
      }
      (direction === "before" ? setHasMore : setHasNewer)(rows.length >= 40);
    });

    const run = async () => {
      if (canUseCopy && link) {
        const question: Question = { ask: "window", conversationId, [direction]: edge.dateCreated };
        const answer = await link.ask(question).catch(() => null);
        if (generation.current !== gen) return;
        if (answer?.complete) {
          const rows = answer.value as ConvexMessage[];
          (direction === "before" ? loadedOlder : loadedNewer).current = true;
          let previous = rows.map(messageToMessage);
          setMessages((current) => reconcileWindow(current, previous));
          if (!pageSubscriptions.current.has(key)) {
            const unsubscribe = link.follow(question, (nextAnswer) => {
              if (generation.current !== gen || !nextAnswer.complete) return;
              const next = (nextAnswer.value as ConvexMessage[]).map(messageToMessage);
              const fetched = new Set(next.map((message) => message.guid));
              const removed = new Set(previous.filter((message) => !fetched.has(message.guid)).map((message) => message.guid));
              previous = next;
              setMessages((current) => reconcileWindow(current.filter((message) => !removed.has(message.guid)), next));
            });
            pageSubscriptions.current.set(key, unsubscribe);
          }
          (direction === "before" ? setHasMore : setHasNewer)(rows.length >= 40);
          return;
        }
      }
      await applyConvex();
    };

    void run().catch(() => undefined).finally(() => {
      if (generation.current === gen) latch.current = false;
    });
  }, [canUseCopy, link, convexClient, conversationId, messages]);

  const loadOlder = useCallback(() => load("before"), [load]);
  const loadNewer = useCallback(() => load("after"), [load]);
  const upsert = useCallback((message: Message) => setMessages((current) => upsertMessage(current, message)), []);
  const replaceTemp = useCallback((tempGuid: string, message: Message) => setMessages((current) => settleTemp(current, tempGuid, message)), []);
  const remove = useCallback((guid: string) => setMessages((current) => current.filter((message) => message.guid !== guid)), []);
  const noop = useCallback(() => undefined, []);
  return {
    messages, loading: conversationId !== null && batch === undefined, failed: false,
    retry: noop, hasMore, hasNewer, loadOlder, loadNewer, upsert, replaceTemp, remove,
    newestMessages: [],
  };
}
