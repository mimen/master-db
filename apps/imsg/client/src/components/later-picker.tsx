import { useMemo, useSyncExternalStore, type ReactElement } from "react";
import { clearPickRequest, deferChat, getPickRequest, subscribePickRequest } from "@/lib/later";
import { ScheduleEditor } from "./schedule-editor";

/** Later's and Follow up's Pick date card, opened from either menu wherever it was raised. */
export function LaterPicker(): ReactElement | null {
  const request = useSyncExternalStore(subscribePickRequest, getPickRequest, getPickRequest);
  const initialSendAt = useMemo(() => (request ? Date.now() + 86_400_000 : 0), [request]);
  if (!request) return null;
  const later = request.kind === "later";
  return (
    <ScheduleEditor
      visible
      title={later ? `Snooze ${request.chat.displayName} until` : `Follow up with ${request.chat.displayName} if no reply by`}
      initialText=""
      initialSendAt={initialSendAt}
      textEditable={false}
      failure={later ? "Couldn't snooze" : "Couldn't set the follow-up"}
      onClose={clearPickRequest}
      onSubmit={async (_text, at) => {
        deferChat(request.chat, request.kind, at);
        request.onPicked?.();
      }}
    />
  );
}
