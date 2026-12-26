import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import type { GenericId } from "convex/values";
import { useEffect, useRef, useState } from "react";
import type { ConversationId } from "@shared/types";
import { commaApi, commaDraftsApi } from "@/lib/convex-api";
import { useConvexAuth } from "@/lib/convex-auth";
import { createDraftSync } from "@/lib/draft-sync";
import { optimisticDraft } from "@/lib/draft-optimistic";
import { confirmDraft, draftsOpen, getConfirmedDraft, getDraft, hydrateDrafts, setDraft, storedDraft, subscribeDrafts } from "@/lib/drafts";
import { convexClient } from "@/lib/identity";
import { showToast } from "@/lib/toast";

export type RemoteDraftAttachment = NonNullable<
  NonNullable<FunctionReturnType<typeof commaApi.getDraft>>["attachments"]
>[number];

export function useComposerDraft(
  conversationId: ConversationId,
  editing: boolean,
  onRemote: (text: string) => void,
  onRemoteAttachments?: (attachments: readonly RemoteDraftAttachment[]) => void,
) {
  const { isAuthenticated: enabled } = useConvexAuth();
  const remote = useQuery(commaApi.getDraft, enabled ? { conversationId } : "skip");
  const sync = useRef<ReturnType<typeof createDraftSync> | null>(null);
  const focused = useRef(false);
  const [opened, setOpened] = useState(draftsOpen);
  const editingNow = useRef(editing);
  editingNow.current = editing;

  useEffect(() => {
    if (!opened) {
      // After a reload a composer can be there before the stored drafts are, and it began empty. The session waits for
      // them too: without them it would take Convex's text over a newer one that was never sent up.
      let active = true;
      void hydrateDrafts().then(() => {
        if (!active) return;
        const stored = storedDraft(conversationId);
        // A message being edited has the field; the composer reads the draft when that ends.
        if (stored && !editingNow.current) onRemote(stored);
        setOpened(true);
      });
      return () => { active = false; };
    }
    if (!enabled) return;
    const session = createDraftSync({
      text: getDraft(conversationId),
      confirmed: getConfirmedDraft(conversationId),
      write: async (text) => {
        await convexClient.mutation(commaDraftsApi.setDraft, { conversationId, text }, { optimisticUpdate: optimisticDraft.save });
        confirmDraft(conversationId, text);
      },
      onRemote: (text) => {
        setDraft(conversationId, text, "remote");
        onRemote(text);
      },
      onError: () => showToast("Draft kept on this device. Cloud sync failed."),
    });
    sync.current = session;
    if (focused.current) session.focus();
    const unsubscribe = subscribeDrafts((id, text) => {
      if (id === conversationId) session.save(text);
    });
    return () => {
      unsubscribe();
      void session.flush();
      sync.current = null;
    };
  }, [conversationId, enabled, onRemote, opened]);

  useEffect(() => {
    if (enabled && opened && !editing && remote !== undefined) sync.current?.receive(remote);
    if (remote && remote.conversationId === conversationId && remote.attachments?.length) {
      onRemoteAttachments?.(remote.attachments);
    }
  }, [conversationId, enabled, editing, opened, remote, onRemoteAttachments]);

  return {
    /** The conversation's stored draft, for its note and attachments. The text flows through onRemote. */
    draft: remote && remote.conversationId === conversationId ? remote : null,
    removeAttachment: (storageId: GenericId<"_storage">) => {
      void convexClient
        .mutation(commaDraftsApi.removeDraftAttachment, { conversationId, storageId }, { optimisticUpdate: optimisticDraft.removeAttachment })
        .catch(() => showToast("Couldn't remove the drafted attachment."));
    },
    onFocus: () => { focused.current = true; sync.current?.focus(); },
    onBlur: () => { focused.current = false; void sync.current?.blur(); },
  };
}
