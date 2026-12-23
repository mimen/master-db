import { useSyncExternalStore, type ComponentProps, type ComponentType, type JSX } from "react";
import { StyleSheet, View } from "react-native";

import type { RowPan as RowPanComponent } from "@/components/row-pan";
import { clearPickRequest } from "@/lib/later";
import { showToast } from "@/lib/toast";

/**
 * Surfaces off the first-paint path load as their own web chunks. Until the chunk arrives the
 * surface renders an empty view that fills the pane, card or screen it would fill, so nothing
 * around it moves. A plain state update shows it, not Suspense: a lazy boundary inside an overlay
 * portal stayed on its fallback after another lazy surface had loaded.
 */
function afterFirstPaint(run: () => void): void {
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(run, 0)));
  } else {
    setTimeout(run, 0);
  }
}

export function deferred<P extends object>(
  load: () => Promise<ComponentType<P>>,
  Fallback: (props: P) => JSX.Element = () => <View style={styles.fill} />,
  onLoadError?: () => void,
  waitForPaint = false,
) {
  let loaded: ComponentType<P> | null = null;
  let pending: Promise<ComponentType<P>> | null = null;
  const listeners = new Set<() => void>();
  const preload = (): Promise<ComponentType<P>> =>
    (pending ??= load().then(
      (Component) => {
        loaded = Component;
        for (const listener of listeners) listener();
        return Component;
      },
      (error: unknown) => {
        pending = null;
        throw error;
      },
    ));
  const start = (): void => {
    void preload().catch(() => {
      onLoadError?.();
    });
  };
  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener);
    if (!loaded) {
      if (waitForPaint) afterFirstPaint(start);
      else start();
    }
    return () => {
      listeners.delete(listener);
    };
  };
  const getSnapshot = (): ComponentType<P> | null => loaded;
  function Deferred(props: P): JSX.Element {
    const Component = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
    return Component ? <Component {...props} /> : <Fallback {...props} />;
  }
  return Object.assign(Deferred, { preload });
}

export const AgentPane = deferred(() => import("@/components/agent/agent-pane").then((m) => m.AgentPane));
export const ChatInfoContent = deferred(() => import("@/components/chat-info-content").then((m) => m.ChatInfoContent));
export const CommandPalette = deferred(() => import("@/components/command-palette").then((m) => m.CommandPalette));
export const ContactsWorkspace = deferred(() => import("@/components/contacts-workspace").then((m) => m.ContactsWorkspace));
/** Its own chunk: the Mail list and reader load on the first visit, off the first-visit bundle. */
export const MailWorkspace = deferred(() => import("@/components/mail-workspace").then((m) => m.MailWorkspace));
/** The Mail reader in the Messages pane, for an email row Today ranks. Same chunk as the Mail workspace. */
export const EmailReader = deferred(() => import("@/components/mail-workspace").then((m) => m.EmailReader));
const loadTalkPerson = () => import("@/components/conversations/talk-person-detail");
export const TalkPersonDetail = deferred(() => loadTalkPerson().then((m) => m.TalkPersonDetail));
/** Person-only rows in the To talk to lens. Same chunk as TalkPersonDetail so first visit stays lean. */
export const TalkPersonRow = deferred(
  () => loadTalkPerson().then((m) => m.TalkPersonRow),
  () => <></>,
);
export const ForwardContent = deferred(() => import("@/components/forward-content").then((m) => m.ForwardContent));
export const NewChatContent = deferred(() => import("@/components/new-chat-content").then((m) => m.NewChatContent));
export const PersonContent = deferred(() => import("@/components/person-content").then((m) => m.PersonContent));
export const ScheduledContent = deferred(() => import("@/components/scheduled-content").then((m) => m.ScheduledContent));
/** Loaded on first "Pick date…" tap so LaterPicker and ScheduleEditor stay off the first-visit bundle. */
export const LaterPicker = deferred(
  () => import("@/components/later-picker").then((m) => m.LaterPicker),
  () => <></>,
  () => {
    clearPickRequest();
    showToast("Couldn't open date picker. Try again.");
  },
);
export const SearchContent = deferred(() => import("@/components/search-content").then((m) => m.SearchContent));
/** A conversation opens right after the list paints, so its chunk preloads right after first paint. */
export const ThreadView = deferred(() => import("@/components/thread-view").then((m) => m.ThreadView));
afterFirstPaint(() => { void ThreadView.preload().catch(() => undefined); });
export const ThreadBeside = deferred(() => import("@/components/thread-view").then((m) => m.ThreadBeside));
export const SettingsContent = deferred(() => import("@/components/settings-content").then((m) => m.SettingsContent));
/** Until the gesture chunk lands a phone row renders still, so the list never waits on swiping. */
export const RowPan = deferred(
  () => import("@/components/row-pan").then((m) => m.RowPan),
  ({ children }: ComponentProps<typeof RowPanComponent>) => <>{children}</>,
);
/** Off the first-visit path: loads on first long-press or right-click. */
export const TapbackTray = deferred(() => import("@/components/tapback-tray").then((m) => m.TapbackTray), () => <></>);
/** Loads on first filter open instead of on cold boot, then stays mounted so close animations finish. */
/** Empty state for To review / Unread once cleared; never shown on the Today first paint. */
export const EmptyLens = deferred(
  () => import("@/components/empty-lens").then((m) => m.EmptyLens),
  () => <></>,
);
export const ConversationFiltersPanel = deferred(
  () => import("@/components/conversation-filters-panel").then((m) => m.ConversationFiltersPanel),
  () => <></>,
);
export const KeyboardHelp = deferred(() => import("@/components/keyboard-help").then((m) => m.KeyboardHelp), () => <></>);
export const UnknownSenderBanner = deferred(
  () => import("@/components/unknown-sender-banner").then((m) => m.UnknownSenderBanner),
  () => <></>,
);
export const ActionSheetModal = deferred(
  () => import("@/lib/action-sheet-modal").then((m) => m.ActionSheetModal),
  () => <></>,
);
export const LightboxModal = deferred(
  () => import("@/lib/lightbox-modal").then((m) => m.LightboxModal),
  () => <></>,
);
export const ReleaseUpdateBanners = deferred(
  () => import("@/components/release-update-banners").then((m) => m.ReleaseUpdateBanners),
  () => <></>,
  undefined,
  true,
);
/** Dev and fixture only, so it is not preloaded. */
export const UiGallery = deferred(() => import("@/components/ui-gallery").then((m) => m.UiGallery));

const styles = StyleSheet.create({ fill: { flex: 1 } });
