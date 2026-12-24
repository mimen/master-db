import { router, useGlobalSearchParams, usePathname } from "expo-router";
import type { JSX, ReactNode } from "react";
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { StyleSheet, View } from "react-native";

import {
  createDesktopShellStore,
  DesktopShellContext,
  type MessagesWorkspaceActions,
} from "@/components/desktop-shell-context";
import { DesktopUtilityPane } from "@/components/desktop-split";
import {
  AgentPane,
  ChatInfoContent,
  CommandPalette,
  ContactsWorkspace,
  MailWorkspace,
  ForwardContent,
  KeyboardHelp,
  NewChatContent,
  PersonContent,
  ScheduledContent,
  SearchContent,
  SettingsContent,
} from "@/components/lazy-surfaces";
import { MessagesWorkspace } from "@/components/messages-workspace";
import { OverlayShell } from "@/components/overlay-shell";
import { useAgentEnabled } from "@/hooks/use-agent";
import { useAgentToasts } from "@/hooks/use-agent-toasts";
import { useChatDirectory } from "@/hooks/use-chat-directory";
import { useLayoutMode } from "@/hooks/use-layout-mode";
import { useTheme } from "@/hooks/use-theme";
import { onOpenAgentPane } from "@/lib/agent-pane";
import { useMailSelection } from "@/lib/mail-selection";
import { onOpenChatInfo } from "@/lib/chat-info";
import { DEFAULT_INBOX_FILTERS } from "@/lib/inbox-model";
import { lensFilters } from "@/lib/palette/saved-views";
import type { ChatSummary, ConversationId, StateFilter, TypeFilter } from "@shared/types";
import {
  createInitialDesktopShellState,
  INITIAL_DESKTOP_SHELL_STATE,
} from "@/lib/desktop-coordinator/reducer";
import { projectDesktopRoute } from "@/lib/desktop-coordinator/route";
import { workspacePath, type WorkspaceId } from "@/lib/workspaces";
import type {
  DesktopRouteParams,
  DesktopRouteProjection,
  DesktopUtility,
} from "@/lib/desktop-coordinator/types";
import { onOpenPersonPane } from "@/lib/person-pane";
import { conversationRoute } from "@/lib/selection";
import { onOpenScheduledPane } from "@/lib/scheduled-pane";
import { onOpenSettingsPane } from "@/lib/settings-pane";
import { installNativeMenuBridge } from "@/lib/desktop-shell";
import { runEscapeClosers, setKeyboardRuntime } from "@/lib/keyboard/controller";
import { installKeyboardDispatcher } from "@/lib/keyboard/dispatcher";

function desktopProjection(
  pathname: string,
  params: DesktopRouteParams,
  previousWorkspace?: WorkspaceId,
): DesktopRouteProjection | null {
  const result = projectDesktopRoute(pathname, params, previousWorkspace);
  return result.ok ? result.value : null;
}

/** Room for round4 desk-settings: label and dropdown on one line in a 576px column. */
const SETTINGS_PANE_WIDTH = 640;
/** A transcript with question cards reads poorly at the 312 minimum. */
const AGENT_PANE_WIDTH = 420;

/** Mounted only while the palette is open so directory updates do not re-render the desktop shell. */
function PaletteOverlay({
  onClose,
  onOpenChat,
  onApplyState,
  onApplyType,
  onShowHelp,
}: {
  readonly onClose: () => void;
  readonly onOpenChat: (chat: ChatSummary) => void;
  readonly onApplyState: (next: StateFilter) => void;
  readonly onApplyType: (next: TypeFilter) => void;
  readonly onShowHelp: () => void;
}): JSX.Element {
  const chats = useChatDirectory() ?? [];
  return (
    <CommandPalette
      chats={chats}
      onClose={onClose}
      onOpenChat={onOpenChat}
      onApplyState={onApplyState}
      onApplyType={onApplyType}
      onShowHelp={onShowHelp}
    />
  );
}

/** Its own component so each agent list update re-renders only this, not the shell. */
function AgentToasts({ lookingAt }: { readonly lookingAt: string | null }): null {
  useAgentToasts(lookingAt);
  return null;
}

function utilityForPerson(
  workspace: WorkspaceId,
  target: { readonly address: string; readonly name?: string },
  backConversation?: ConversationId,
): DesktopUtility {
  return {
    kind: "person",
    workspace,
    target,
    ...(backConversation ? { backConversation } : {}),
  };
}

export function DesktopShellProvider({ children }: { readonly children: ReactNode }): JSX.Element {
  const pathname = usePathname();
  const params = useGlobalSearchParams() as DesktopRouteParams;
  const { wide } = useLayoutMode();
  const theme = useTheme();
  const [paletteOpen, setPaletteOpenState] = useState(false);
  const [helpOpen, setHelpOpenState] = useState(false);
  const paletteOpenRef = useRef(false);
  const helpOpenRef = useRef(false);
  const setPaletteOpen = useCallback((open: boolean): void => {
    paletteOpenRef.current = open;
    setPaletteOpenState(open);
  }, []);
  const setHelpOpen = useCallback((open: boolean): void => {
    helpOpenRef.current = open;
    setHelpOpenState(open);
  }, []);
  const [store] = useState(() => {
    const initialProjection = desktopProjection(pathname, params);
    return createDesktopShellStore(initialProjection ? createInitialDesktopShellState(initialProjection) : INITIAL_DESKTOP_SHELL_STATE);
  });
  const state = useSyncExternalStore(store.subscribe, store.getState);
  const dispatch = store.dispatch;
  // Keyed by content, so the projection changes only when the route does.
  const paramsKey = JSON.stringify(params);
  const routeParams = useMemo(() => JSON.parse(paramsKey) as DesktopRouteParams, [paramsKey]);
  const projection = useMemo(
    () => desktopProjection(pathname, routeParams, state.activeWorkspace),
    [pathname, routeParams, state.activeWorkspace],
  );
  const projectionKindRef = useRef(projection?.kind);
  const messagesActions = useRef<MessagesWorkspaceActions | null>(null);
  const activeWorkspace = projection?.workspace ?? state.activeWorkspace;
  // Contacts mounts on first visit, then stays mounted. Its people list is about 440 KB that
  // would otherwise share the boot socket with the first conversation page and first open.
  const [contactsVisited, setContactsVisited] = useState(false);
  if (activeWorkspace === "contacts" && !contactsVisited) setContactsVisited(true);
  // Mail, likewise: its chunk and its first page wait for the first visit.
  const [mailVisited, setMailVisited] = useState(false);
  if (activeWorkspace === "mail" && !mailVisited) setMailVisited(true);
  const shellOwnsRoute = wide && projection !== null;
  const agentEnabled = useAgentEnabled();
  const mailSelection = useMailSelection();
  // A pane hidden by a stale runner or the setting closes for real, so Esc and ⌘W are not spent on it.
  const agentHidden = state.utility?.kind === "agent" && !agentEnabled;
  useEffect(() => {
    if (agentHidden) dispatch({ type: "utility/closed" });
  }, [agentHidden, dispatch]);

  useEffect(() => {
    projectionKindRef.current = projection?.kind;
    if (projection === null) {
      if (wide) {
        dispatch({ type: "utility/closed" });
      }
      return;
    }
    dispatch({ type: "route/committed", route: projection });
  }, [projection, wide, dispatch]);

  useEffect(() => {
    if (!wide) return;
    const uninstallKeys = installKeyboardDispatcher();
    const uninstallMenu = installNativeMenuBridge();
    return () => {
      uninstallKeys();
      uninstallMenu();
      setKeyboardRuntime(null);
    };
  }, [wide]);

  const handleOpenChatInfo = useEffectEvent((conversationId: ConversationId) => {
    dispatch({
      type: "utility/toggled",
      utility: { kind: "chat-info", workspace: "messages", conversationId },
    });
  });
  const handleOpenPerson = useEffectEvent((target: { readonly address: string; readonly name?: string; readonly backConversation?: ConversationId }) => {
    dispatch({
      type: "utility/toggled",
      utility: utilityForPerson(
        activeWorkspace,
        { address: target.address, name: target.name },
        activeWorkspace === "messages" ? target.backConversation : undefined,
      ),
    });
  });
  const handleOpenScheduled = useEffectEvent(() => {
    dispatch({
      type: "utility/toggled",
      utility: { kind: "scheduled", workspace: activeWorkspace },
    });
  });
  const handleOpenSettings = useEffectEvent(() => {
    dispatch({
      type: "utility/toggled",
      utility: { kind: "settings", workspace: activeWorkspace },
    });
  });
  const handleOpenAgent = useEffectEvent(() => {
    if (store.getState().utility?.kind === "agent") return;
    dispatch({ type: "utility/toggled", utility: { kind: "agent", workspace: activeWorkspace === "mail" ? "mail" : "messages" } });
  });

  useEffect(() => {
    if (!shellOwnsRoute) return;
    const stopChatInfo = onOpenChatInfo(handleOpenChatInfo);
    const stopPerson = onOpenPersonPane(handleOpenPerson);
    const stopScheduled = onOpenScheduledPane(handleOpenScheduled);
    const stopSettings = onOpenSettingsPane(handleOpenSettings);
    const stopAgent = onOpenAgentPane(handleOpenAgent);
    return () => {
      stopAgent();
      stopChatInfo();
      stopPerson();
      stopScheduled();
      stopSettings();
    };
  }, [shellOwnsRoute]);

  const registerMessagesActions = useCallback((actions: MessagesWorkspaceActions | null): void => {
    messagesActions.current = actions;
  }, []);
  const openPalette = useCallback((): void => setPaletteOpen(true), [setPaletteOpen]);
  const openHelp = useCallback((): void => setHelpOpen(true), [setHelpOpen]);
  const closeProjectedRoute = useCallback((): void => {
    if (router.canGoBack()) router.back();
    else router.replace(workspacePath(store.getState().activeWorkspace));
  }, [store]);
  const closeTopSurface = useCallback((): boolean => {
    if (helpOpenRef.current) {
      setHelpOpen(false);
      return true;
    }
    if (paletteOpenRef.current) {
      setPaletteOpen(false);
      return true;
    }
    if (store.getState().routeOverlay) {
      closeProjectedRoute();
      return true;
    }
    return false;
  }, [closeProjectedRoute, setHelpOpen, setPaletteOpen, store]);
  const closeUtility = useCallback((): void => {
    dispatch({ type: "utility/closed" });
    if (projectionKindRef.current === "utility") closeProjectedRoute();
  }, [closeProjectedRoute, dispatch]);

  const closeContactsPanel = useEffectEvent((): boolean => {
    if (closeTopSurface() || runEscapeClosers()) return true;
    if (!store.getState().utility) return false;
    dispatch({ type: "utility/closed" });
    if (projection?.kind === "utility") router.replace(workspacePath(activeWorkspace));
    return true;
  });

  useEffect(() => {
    if (!shellOwnsRoute || activeWorkspace !== "contacts") return;
    setKeyboardRuntime({
      openPalette,
      openNewMessage: () => router.push({ pathname: "/new-chat", params: { workspace: "contacts" } }),
      openHelp,
      moveSelection: () => undefined,
      activateSelection: () => undefined,
      findInConversation: () => undefined,
      settleSelected: () => undefined,
      markUnreadSelected: () => undefined,
      deferSelected: () => undefined,
      toggleDetails: () => undefined,
      openAgent: () => undefined,
      focusListSearch: () => undefined,
      undoLast: () => undefined,
      escape: () => { closeContactsPanel(); },
      closePanel: closeContactsPanel,
    });
    return () => setKeyboardRuntime(null);
  }, [activeWorkspace, openHelp, openPalette, shellOwnsRoute]);

  const context = useMemo(
    () => ({
      store,
      closeTopSurface,
      closeUtility,
      dispatch,
      openHelp,
      openPalette,
      registerMessagesActions,
    }),
    [store, closeTopSurface, closeUtility, dispatch, openHelp, openPalette, registerMessagesActions],
  );
  const utilityIsGlobal = state.utility?.kind === "scheduled" || state.utility?.kind === "settings";
  // In Mail the pane follows the open email thread, fed the same way a chat feeds it.
  const agentConversation = !agentEnabled ? undefined
    : activeWorkspace === "mail" ? mailSelection ?? undefined : state.messages.selection?.conversationId;
  const utility =
    shellOwnsRoute && state.utility && (utilityIsGlobal || state.utility.workspace === activeWorkspace) &&
    (state.utility.kind !== "agent" || agentConversation !== undefined)
      ? state.utility
      : null;
  const phoneAgentConversation = pathname === "/agent" && typeof params.conversation === "string" ? params.conversation as ConversationId : null;
  const utilityContent = utility?.kind === "agent" && agentConversation ? (
    <AgentPane
      key={agentConversation}
      conversationId={agentConversation}
      requestedChatId={typeof params.chat === "string" ? params.chat : undefined}
      onClose={closeUtility}
    />
  ) : utility?.kind === "chat-info" ? (
    <ChatInfoContent
      key={utility.conversationId}
      conversationId={utility.conversationId}
      showHeader
      onClose={closeUtility}
      onOpenPerson={(address, name) => {
        dispatch({
          type: "utility/toggled",
          utility: utilityForPerson("messages", { address, name }, utility.conversationId),
        });
      }}
      onDeleted={() => {
        closeUtility();
        messagesActions.current?.clearSelection();
        messagesActions.current?.refresh();
      }}
    />
  ) : utility?.kind === "person" ? (
    <PersonContent
      key={utility.target.address}
      address={utility.target.address}
      name={utility.target.name}
      showHeader
      backLabel={utility.backConversation ? "Details" : undefined}
      onBack={utility.backConversation ? () => {
        dispatch({
          type: "utility/toggled",
          utility: { kind: "chat-info", workspace: "messages", conversationId: utility.backConversation! },
        });
      } : undefined}
      onClose={closeUtility}
    />
  ) : utility?.kind === "scheduled" ? (
    <ScheduledContent key="scheduled" showHeader onClose={closeUtility} />
  ) : utility?.kind === "settings" ? (
    <SettingsContent key="settings" showHeader onClose={closeUtility} />
  ) : null;
  const utilityPane = (
    <DesktopUtilityPane open={utility !== null} onClose={closeUtility} width={utility?.kind === "settings" ? SETTINGS_PANE_WIDTH : utility?.kind === "agent" ? AGENT_PANE_WIDTH : undefined}>
      {utilityContent}
    </DesktopUtilityPane>
  );
  const closeRouteSurface = closeProjectedRoute;
  const routeOverlay = shellOwnsRoute ? state.routeOverlay : null;
  const searchOverlay = routeOverlay?.kind === "search" ? (
    <SearchContent
      initialQuery={routeOverlay.query}
      scopeConversation={routeOverlay.conversationId}
      scopeLabel={routeOverlay.chatName}
      onClose={closeRouteSurface}
    />
  ) : null;
  // New message and Forward are compose sheets, which draw their own overlay.
  const composeOverlay = routeOverlay?.kind === "new-chat" ? (
    <NewChatContent
      initialContact={routeOverlay.initialContact
        ? {
            address: routeOverlay.initialContact.address,
            name: routeOverlay.initialContact.name ?? routeOverlay.initialContact.address,
          }
        : undefined}
      onClose={closeRouteSurface}
    />
  ) : routeOverlay?.kind === "forward" ? (
    <ForwardContent
      onClose={closeRouteSurface}
      onOpenChat={(chat) => {
        router.replace(conversationRoute(chat.conversationId));
      }}
    />
  ) : null;

  return (
    <DesktopShellContext.Provider value={context}>
      <View style={styles.root}>
        <AgentToasts lookingAt={wide ? (utility?.kind === "agent" ? agentConversation ?? null : null) : phoneAgentConversation} />
        <View
          style={shellOwnsRoute ? styles.hiddenRouteHost : styles.routeHost}
          accessibilityElementsHidden={shellOwnsRoute}
          importantForAccessibility={shellOwnsRoute ? "no-hide-descendants" : "auto"}
        >
          {children}
        </View>
        {wide ? (
          <View
            testID="desktop-shell"
            style={[styles.shell, !shellOwnsRoute && styles.inactiveShell]}
            {...({ dataSet: {
              utilityKind: state.utility?.kind ?? "",
              utilityWorkspace: state.utility?.workspace ?? "",
            } } as object)}
            accessibilityElementsHidden={!shellOwnsRoute}
            importantForAccessibility={shellOwnsRoute ? "auto" : "no-hide-descendants"}
          >
            <View style={styles.workspaceHost}>
              <View
                style={[styles.workspace, activeWorkspace !== "messages" && styles.inactiveWorkspace]}
                accessibilityElementsHidden={!shellOwnsRoute || activeWorkspace !== "messages"}
                importantForAccessibility={shellOwnsRoute && activeWorkspace === "messages" ? "auto" : "no-hide-descendants"}
              >
                <MessagesWorkspace
                  active={shellOwnsRoute && activeWorkspace === "messages"}
                  wide
                />
              </View>
              <View
                style={[styles.workspace, activeWorkspace !== "contacts" && styles.inactiveWorkspace]}
                accessibilityElementsHidden={activeWorkspace !== "contacts"}
                importantForAccessibility={activeWorkspace === "contacts" ? "auto" : "no-hide-descendants"}
              >
                {contactsVisited ? <ContactsWorkspace wide /> : null}
              </View>
              <View
                style={[styles.workspace, activeWorkspace !== "mail" && styles.inactiveWorkspace]}
                accessibilityElementsHidden={activeWorkspace !== "mail"}
                importantForAccessibility={activeWorkspace === "mail" ? "auto" : "no-hide-descendants"}
              >
                {mailVisited ? <MailWorkspace wide active={shellOwnsRoute && activeWorkspace === "mail"} /> : null}
              </View>
            </View>
            {utilityPane}
            <OverlayShell
              visible={searchOverlay !== null}
              onClose={closeRouteSurface}
              backdropStyle={styles.routeOverlayBackdrop}
              cardStyle={styles.routeOverlayCard}
            >
              {searchOverlay}
            </OverlayShell>
            {composeOverlay}
            <OverlayShell
              visible={paletteOpen}
              onClose={() => setPaletteOpen(false)}
              accessibilityLabel="Command palette"
              backdropStyle={styles.paletteBackdrop}
              // The palette draws its own popover card, radius and shadow included.
              card={false}
              cardStyle={styles.paletteCard}
            >
              <PaletteOverlay
                onClose={() => setPaletteOpen(false)}
                onOpenChat={(chat) => messagesActions.current?.openChat(chat)}
                onApplyState={(next) => {
                  messagesActions.current?.applyState(next);
                  dispatch({
                    type: "messages/filters-changed",
                    filters: { state: next, type: lensFilters(next, DEFAULT_INBOX_FILTERS.type).type },
                  });
                  if (activeWorkspace !== "messages") router.replace("/");
                }}
                onApplyType={(next) => {
                  messagesActions.current?.applyType(next);
                  dispatch({
                    type: "messages/filters-changed",
                    filters: { state: store.getState().messages.filters.state, type: next },
                  });
                  if (activeWorkspace !== "messages") router.replace("/");
                }}
                onShowHelp={() => setHelpOpen(true)}
              />
            </OverlayShell>
            <OverlayShell
              visible={helpOpen}
              accessibilityLabel="Keyboard shortcuts"
              onClose={() => setHelpOpen(false)}
              backdropStyle={[styles.paletteBackdrop, styles.helpBackdrop]}
              cardStyle={[styles.helpCard, { borderColor: theme.cardBorder }]}
            >
              <KeyboardHelp />
            </OverlayShell>
          </View>
        ) : null}
      </View>
    </DesktopShellContext.Provider>
  );
}

const styles = StyleSheet.create({
  hiddenRouteHost: {
    display: "none",
  },
  inactiveShell: {
    display: "none",
  },
  inactiveWorkspace: {
    display: "none",
  },
  root: {
    flex: 1,
  },
  routeHost: {
    flex: 1,
  },
  helpCard: {
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    maxHeight: "100%",
    maxWidth: "90%",
    paddingBottom: 10,
    paddingTop: 20,
    width: 360,
  },
  // No color here: OverlayShell's default is the scheme's scrim (tokens `backdrop`).
  paletteBackdrop: {
    justifyContent: "flex-start",
    paddingTop: 96,
  },
  helpBackdrop: { backgroundColor: "rgba(18,18,22,0.34)", paddingBottom: 48 },
  paletteCard: {
    maxHeight: "80%",
    maxWidth: 620,
    width: "90%",
  },
  routeOverlayBackdrop: {
    backgroundColor: "rgba(18,18,22,0.34)",
    padding: 48,
  },
  routeOverlayCard: {
    borderRadius: 16,
    height: "92%",
    maxHeight: 720,
    maxWidth: 720,
    overflow: "hidden",
    width: "92%",
  },
  shell: {
    ...StyleSheet.absoluteFill,
    flexDirection: "row",
  },
  workspace: {
    ...StyleSheet.absoluteFill,
  },
  workspaceHost: {
    flex: 1,
    minWidth: 0,
    position: "relative",
  },
});
