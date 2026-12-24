import type { CommaScheduledDoc } from "../../../../../convex/schema/comma/validators";
import { useQuery } from "convex/react";
import { useCallback, useMemo } from "react";
import { api } from "@/lib/api";
import type { ConvexScheduled } from "@/lib/convex-adapters";
import { commaApi } from "@/lib/convex-api";
import { pendScheduled, usePendingScheduled } from "@/lib/pending-scheduled";
import { pendScheduledEdit, usePendingScheduledEdits } from "@/lib/pending-scheduled-edits";
import type { ScheduledItem } from "@/lib/scheduled";
import { useChatDirectory } from "./use-chat-directory";
import type { ChatSummary } from "@shared/types";

export { formatScheduledWhen } from "@/lib/scheduled";

/** `Sam Lee <sam@venue.test>` reads as Sam Lee; a bare address as itself. */
export function recipientName(recipient: string): string {
  return recipient.replace(/<[^>]*>/, "").replace(/"/g, "").trim() || recipient.replace(/[<>]/g, "").trim();
}

export function scheduledToScheduled(row: ConvexScheduled, chats: readonly ChatSummary[]): ScheduledItem {
  const email = row.payload?.email;
  const recipient = email?.to[0] ?? email?.cc[0];
  return {
    id: row._id,
    ...(row.bbId !== undefined ? { bbId: row.bbId } : {}),
    platform: row.platform ?? "imessage",
    ...(row.conversationId ? { conversationId: row.conversationId } : {}),
    ...(row.chatGuid ? { chatGuid: row.chatGuid } : {}),
    chatName: chats.find((c) => c.conversationId === row.conversationId)?.displayName ?? (recipient ? recipientName(recipient) : row.chatGuid ?? "Conversation"),
    ...(email ? { subject: email.subject } : {}),
    text: row.text,
    sendAt: row.sendAt,
    status: row.status,
    error: row.error ?? null,
    sentAt: row.sentAt ?? null,
  };
}

export interface UseScheduledResult {
  items: ScheduledItem[];
  loading: boolean;
  cancel: (item: ScheduledItem) => Promise<void>;
  sendNow: (item: ScheduledItem) => Promise<void>;
  edit: (item: ScheduledItem, text: string, sendAt: number) => Promise<void>;
}

export function useScheduled(): UseScheduledResult {
  const rows = useQuery(commaApi.listScheduled, {});
  const chats = useChatDirectory();
  return useScheduledState(rows, chats, api);
}

export function useScheduledState(
  rows: CommaScheduledDoc[] | undefined,
  chats: readonly ChatSummary[] | null,
  actions: Pick<typeof api, "cancelScheduled" | "sendScheduledNow" | "updateScheduled">,
): UseScheduledResult {
  const shown = usePendingScheduledEdits(usePendingScheduled(rows));
  const items = useMemo(() => (shown ?? []).map((row) => scheduledToScheduled(row, chats ?? [])), [shown, chats]);
  /** Takes the message off the queue at once, and puts it back if the command fails. */
  const pended = useCallback(async (item: ScheduledItem, run: () => Promise<void>): Promise<void> => {
    const pending = pendScheduled(item.id);
    try {
      await run();
      pending.confirm();
    } catch (error) {
      pending.rollback();
      throw error;
    }
  }, []);
  const cancel = useCallback((item: ScheduledItem) => pended(item, () => actions.cancelScheduled(item)), [actions, pended]);
  const sendNow = useCallback((item: ScheduledItem) => pended(item, () => actions.sendScheduledNow(item)), [actions, pended]);
  const edit = useCallback(async (item: ScheduledItem, text: string, sendAt: number): Promise<void> => {
    const pending = pendScheduledEdit(item.id, { text, sendAt });
    try {
      await actions.updateScheduled(item, text, sendAt);
      pending.confirm();
    } catch (error) {
      pending.rollback();
      throw error;
    }
  }, [actions]);
  return { items, loading: rows === undefined, cancel, sendNow, edit };
}
