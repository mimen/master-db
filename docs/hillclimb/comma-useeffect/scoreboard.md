# Comma `useEffect` / `useLayoutEffect` Scoreboard

Baseline measured on `origin/main` (`e7958f75`) across all 319 non-test `.ts`/`.tsx` files in `apps/imsg/client/src` via TypeScript AST (`apps/imsg/scripts/use-effect-ratchet.test.ts`).

## Summary by category (baseline)

| Category | Count | Share | Target disposition |
|---|---:|---:|---|
| `derived-state` | 27 | 13.2% | Replace with render-time computation, `useMemo`, `useEffectEvent`, or direct state |
| `prop-to-state` | 18 | 8.8% | Replace with render-time derivation, controlled props, or reducer transitions |
| `reset-on-id` | 13 | 6.4% | Replace with React `key` resets, event handlers, or render-time previous-prop reset |
| `event-chain` | 26 | 12.7% | Move into user/data event handlers or imperative callbacks |
| `data-subscription` | 36 | 17.6% | Replace with `useSyncExternalStore`, `React.lazy`, or consolidated subscriptions |
| `external-system` | 84 | 41.2% | Keep genuine external-system syncs (DOM/window listeners, scroll/focus, Reanimated, media, native bridges); convert ref-bound DOM hooks where cleaner |
| **Total** | **204** (196 `useEffect`, 8 `useLayoutEffect`) | **100.0%** | Across **82** non-test files (237 files at 0) |

## File scoreboard (sorted by total calls)

| File | `useEffect` | `useLayoutEffect` | Total | Non-external | External |
|---|---:|---:|---:|---:|---:|
| `components/composer.tsx` | 17 | 0 | 17 | 10 | 7 |
| `components/messages-workspace.tsx` | 15 | 0 | 15 | 13 | 2 |
| `components/thread-view.tsx` | 12 | 1 | 13 | 8 | 5 |
| `components/conversation-list-pane.tsx` | 11 | 0 | 11 | 8 | 3 |
| `components/mail-workspace.tsx` | 9 | 0 | 9 | 8 | 1 |
| `components/desktop-shell-provider.tsx` | 8 | 0 | 8 | 6 | 2 |
| `lib/reanimated.web.tsx` | 3 | 3 | 6 | 1 | 5 |
| `components/suggestion-shelf.tsx` | 5 | 0 | 5 | 3 | 2 |
| `components/command-palette.tsx` | 4 | 0 | 4 | 2 | 2 |
| `components/ui/dropdown.tsx` | 4 | 0 | 4 | 1 | 3 |
| `hooks/use-messages.ts` | 4 | 0 | 4 | 3 | 1 |
| `lib/toast.tsx` | 4 | 0 | 4 | 3 | 1 |
| `lib/web-router/index.web.tsx` | 3 | 1 | 4 | 4 | 0 |
| `components/agent/agent-transcript.tsx` | 3 | 0 | 3 | 2 | 1 |
| `components/contacts-merge.tsx` | 3 | 0 | 3 | 2 | 1 |
| `components/motion/morph-send-button.tsx` | 3 | 0 | 3 | 1 | 2 |
| `components/new-chat-content.tsx` | 3 | 0 | 3 | 2 | 1 |
| `components/tapback-tray.tsx` | 3 | 0 | 3 | 1 | 2 |
| `lib/web-shims/audio.web.ts` | 3 | 0 | 3 | 1 | 2 |
| `components/agent/agent-input.tsx` | 2 | 0 | 2 | 0 | 2 |
| `components/agent/use-pane-chat.ts` | 2 | 0 | 2 | 2 | 0 |
| `components/bubble.tsx` | 2 | 0 | 2 | 2 | 0 |
| `components/chat-row.tsx` | 2 | 0 | 2 | 0 | 2 |
| `components/conversations/use-conversation-list-keyboard.ts` | 2 | 0 | 2 | 1 | 1 |
| `components/conversations/use-conversation-list-viewport.ts` | 2 | 0 | 2 | 0 | 2 |
| `components/conversations/use-conversation-search.ts` | 2 | 0 | 2 | 2 | 0 |
| `components/motion/blur-swap.tsx` | 1 | 1 | 2 | 1 | 1 |
| `components/motion/rolling-number.tsx` | 2 | 0 | 2 | 0 | 2 |
| `components/palette/palette-list.tsx` | 2 | 0 | 2 | 1 | 1 |
| `components/search-content.tsx` | 2 | 0 | 2 | 2 | 0 |
| `components/settings-content.tsx` | 2 | 0 | 2 | 2 | 0 |
| `components/today-header.tsx` | 2 | 0 | 2 | 0 | 2 |
| `hooks/use-agent-toasts.ts` | 2 | 0 | 2 | 2 | 0 |
| `hooks/use-chats.ts` | 2 | 0 | 2 | 1 | 1 |
| `hooks/use-composer-draft.ts` | 2 | 0 | 2 | 2 | 0 |
| `hooks/use-message-window.ts` | 2 | 0 | 2 | 2 | 0 |
| `lib/convex.fixture.ts` | 2 | 0 | 2 | 2 | 0 |
| `lib/web-shims/video.web.tsx` | 2 | 0 | 2 | 0 | 2 |
| `app/_layout.tsx` | 1 | 0 | 1 | 0 | 1 |
| `app/agent.tsx` | 1 | 0 | 1 | 1 | 0 |
| `components/agent/agent-pane.tsx` | 1 | 0 | 1 | 1 | 0 |
| `components/agent/copy-button.tsx` | 1 | 0 | 1 | 1 | 0 |
| `components/agent/question-card.tsx` | 1 | 0 | 1 | 0 | 1 |
| `components/agent/use-live-follow.ts` | 1 | 0 | 1 | 0 | 1 |
| `components/chat-info-content.tsx` | 1 | 0 | 1 | 1 | 0 |
| `components/compose-sheet.tsx` | 1 | 0 | 1 | 0 | 1 |
| `components/contacts-list-pane.tsx` | 1 | 0 | 1 | 1 | 0 |
| `components/contacts-theme.tsx` | 1 | 0 | 1 | 0 | 1 |
| `components/contacts-ui.tsx` | 1 | 0 | 1 | 0 | 1 |
| `components/conversation-filters-panel.tsx` | 1 | 0 | 1 | 0 | 1 |
| `components/desktop-split.tsx` | 1 | 0 | 1 | 0 | 1 |
| `components/empty-state.tsx` | 1 | 0 | 1 | 0 | 1 |
| `components/forward-content.tsx` | 1 | 0 | 1 | 1 | 0 |
| `components/later-picker.tsx` | 1 | 0 | 1 | 1 | 0 |
| `components/lazy-surfaces.tsx` | 1 | 0 | 1 | 1 | 0 |
| `components/link-preview-card.tsx` | 1 | 0 | 1 | 1 | 0 |
| `components/motion/collapse.tsx` | 1 | 0 | 1 | 0 | 1 |
| `components/motion/liquid-tabs.tsx` | 1 | 0 | 1 | 0 | 1 |
| `components/overlay-shell.tsx` | 1 | 0 | 1 | 0 | 1 |
| `components/person-relationship.tsx` | 1 | 0 | 1 | 1 | 0 |
| `components/release-update-banners.tsx` | 1 | 0 | 1 | 0 | 1 |
| `components/schedule-editor.tsx` | 1 | 0 | 1 | 1 | 0 |
| `components/sidebar/sidebar-header.tsx` | 1 | 0 | 1 | 1 | 0 |
| `components/state-strip.tsx` | 1 | 0 | 1 | 1 | 0 |
| `components/typing-indicator.tsx` | 1 | 0 | 1 | 0 | 1 |
| `hooks/use-ai.ts` | 1 | 0 | 1 | 0 | 1 |
| `hooks/use-airtable-search.ts` | 1 | 0 | 1 | 1 | 0 |
| `hooks/use-guest-lists.ts` | 1 | 0 | 1 | 1 | 0 |
| `hooks/use-keyboard-height.ts` | 1 | 0 | 1 | 1 | 0 |
| `hooks/use-receive-sound.ts` | 1 | 0 | 1 | 0 | 1 |
| `hooks/use-today.ts` | 1 | 0 | 1 | 0 | 1 |
| `lib/app-badge.native.ts` | 1 | 0 | 1 | 0 | 1 |
| `lib/app-badge.ts` | 1 | 0 | 1 | 0 | 1 |
| `lib/convex-commands.ts` | 1 | 0 | 1 | 0 | 1 |
| `lib/native-update.native.ts` | 1 | 0 | 1 | 0 | 1 |
| `lib/pending-renames.ts` | 1 | 0 | 1 | 1 | 0 |
| `lib/pending-scheduled.ts` | 1 | 0 | 1 | 1 | 0 |
| `lib/pending-sends.ts` | 1 | 0 | 1 | 1 | 0 |
| `lib/presence-api.ts` | 1 | 0 | 1 | 0 | 1 |
| `lib/use-web-context-menu.ts` | 1 | 0 | 1 | 0 | 1 |
| `lib/web-shims/image.web.tsx` | 0 | 1 | 1 | 0 | 1 |
| `lib/web-shims/safe-area.web.tsx` | 0 | 1 | 1 | 0 | 1 |

## Complete call-site inventory (204 calls)

| File | Line | Hook | Category | Purpose |
|---|---:|---|---|---|
| `components/composer.tsx` | 155 | `useEffect` | `external-system` | Reanimated spring opacity for reply/edit bar |
| `components/composer.tsx` | 211 | `useEffect` | `event-chain` | Debounced contact search in share-contact sheet |
| `components/composer.tsx` | 227 | `useEffect` | `reset-on-id` | Reset contact search query when sheet closes |
| `components/composer.tsx` | 340 | `useEffect` | `data-subscription` | Native Keyboard show/hide listener (share via useSyncExternalStore) |
| `components/composer.tsx` | 352 | `useEffect` | `event-chain` | SENT_HOLD_MS timer resetting sendStatus to idle |
| `components/composer.tsx` | 371 | `useEffect` | `external-system` | Unmount cleanup of pending attachment object URLs |
| `components/composer.tsx` | 379 | `useEffect` | `reset-on-id` | Reset composer state, draft, and attachments on conversationId change |
| `components/composer.tsx` | 390 | `useEffect` | `prop-to-state` | Copy editing.text into composer text state |
| `components/composer.tsx` | 400 | `useEffect` | `data-subscription` | Subscribe to onFillComposer event bus for conversationId |
| `components/composer.tsx` | 416 | `useEffect` | `external-system` | Register composer focus target (convertible to React 19 ref cleanup) |
| `components/composer.tsx` | 420 | `useEffect` | `external-system` | Web textarea keydown listener (Enter/Tab mention/send) |
| `components/composer.tsx` | 497 | `useEffect` | `external-system` | Web textarea scrollHeight auto-resize DOM sync |
| `components/composer.tsx` | 516 | `useEffect` | `derived-state` | Clear sentText ref when text diverges from last sent |
| `components/composer.tsx` | 669 | `useEffect` | `reset-on-id` | Reset stagedDraftAttachments set on conversationId change |
| `components/composer.tsx` | 670 | `useEffect` | `event-chain` | Stage fresh remote draft attachments into pending list |
| `components/composer.tsx` | 686 | `useEffect` | `external-system` | Web drag-and-drop file listeners on composer container/pane |
| `components/composer.tsx` | 991 | `useEffect` | `external-system` | Web Escape key listener while recording voice note |
| `components/messages-workspace.tsx` | 110 | `useEffect` | `data-subscription` | Subscribe to onSelectChat event bus |
| `components/messages-workspace.tsx` | 118 | `useEffect` | `prop-to-state` | Mirror shellSelection into local selectedId/jumpTarget/intent |
| `components/messages-workspace.tsx` | 131 | `useEffect` | `derived-state` | Push messages rail snapshot to desktop shell |
| `components/messages-workspace.tsx` | 135 | `useEffect` | `data-subscription` | Register messages workspace actions with desktop shell |
| `components/messages-workspace.tsx` | 175 | `useEffect` | `derived-state` | Publish queuePosition(order, selectedId) to external store |
| `components/messages-workspace.tsx` | 184 | `useEffect` | `derived-state` | Compute nextRef.current = advanceTarget(order, selectedId) |
| `components/messages-workspace.tsx` | 192 | `useEffect` | `derived-state` | Ref-mirror orderRef.current = order |
| `components/messages-workspace.tsx` | 212 | `useEffect` | `data-subscription` | Subscribe to onTriageSettling(advanceFrom) |
| `components/messages-workspace.tsx` | 215 | `useEffect` | `derived-state` | Ref-mirror allChatsRef and renderedRef |
| `components/messages-workspace.tsx` | 219 | `useEffect` | `prop-to-state` | Compute held conversation on selectedId/state/type change |
| `components/messages-workspace.tsx` | 228 | `useEffect` | `data-subscription` | Subscribe to onTriageSettling to clear held |
| `components/messages-workspace.tsx` | 246 | `useEffect` | `derived-state` | Ref-mirror selected/state/openChat/overlays for keyboard runtime |
| `components/messages-workspace.tsx` | 252 | `useEffect` | `external-system` | Install web keyboard runtime handlers while active |
| `components/messages-workspace.tsx` | 440 | `useEffect` | `prop-to-state` | Notify parent onChange when routeConversation changes |
| `components/messages-workspace.tsx` | 453 | `useEffect` | `external-system` | Reanimated entrance spring for detail pane |
| `components/thread-view.tsx` | 156 | `useEffect` | `event-chain` | Preload ActionSheetModal and TapbackTray on mount |
| `components/thread-view.tsx` | 240 | `useEffect` | `reset-on-id` | Reset replyTo/editing/searchOpen/searchText on conversationId change |
| `components/thread-view.tsx` | 248 | `useEffect` | `event-chain` | Mark conversation read on open/activation |
| `components/thread-view.tsx` | 255 | `useEffect` | `data-subscription` | Fetch chatInfo participants when headerChat absent |
| `components/thread-view.tsx` | 275 | `useEffect` | `data-subscription` | Subscribe to onOpenThreadSearch |
| `components/thread-view.tsx` | 277 | `useEffect` | `external-system` | Register Escape closer while thread search is open |
| `components/thread-view.tsx` | 307 | `useLayoutEffect` | `external-system` | Web scrollable node gutter + scroll listener for day chip |
| `components/thread-view.tsx` | 327 | `useEffect` | `event-chain` | Mark newly arrived inbound messages read while open |
| `components/thread-view.tsx` | 380 | `useEffect` | `reset-on-id` | Reset matchIndex to 0 when searchText changes |
| `components/thread-view.tsx` | 383 | `useEffect` | `external-system` | Scroll thread list to active search match index |
| `components/thread-view.tsx` | 394 | `useEffect` | `external-system` | Scroll thread list to jumpTarget message guid |
| `components/thread-view.tsx` | 408 | `useEffect` | `external-system` | Scroll thread list to first unread message when >=4 unread |
| `components/thread-view.tsx` | 1035 | `useEffect` | `prop-to-state` | Mirror name prop into shown state in ThreadHeader |
| `components/conversation-list-pane.tsx` | 85 | `useEffect` | `data-subscription` | 60s setInterval clock for relative timestamps (share via useSyncExternalStore) |
| `components/conversation-list-pane.tsx` | 166 | `useEffect` | `derived-state` | Ref-mirror selectLensRef and lensRef |
| `components/conversation-list-pane.tsx` | 170 | `useEffect` | `external-system` | Hydrate persisted inbox filters on mount |
| `components/conversation-list-pane.tsx` | 176 | `useEffect` | `event-chain` | Consume store.pending view switch request |
| `components/conversation-list-pane.tsx` | 183 | `useEffect` | `external-system` | Web Cmd/Ctrl+1..N lens shortcut listener on window |
| `components/conversation-list-pane.tsx` | 200 | `useEffect` | `data-subscription` | Subscribe to onTriageResolved and onTriageUndo |
| `components/conversation-list-pane.tsx` | 260 | `useEffect` | `derived-state` | Ref-mirror planRef for Today plan |
| `components/conversation-list-pane.tsx` | 340 | `useEffect` | `derived-state` | Publish rendered advancing order to queue store |
| `components/conversation-list-pane.tsx` | 341 | `useEffect` | `derived-state` | Clear published rendered order on unmount |
| `components/conversation-list-pane.tsx` | 355 | `useEffect` | `external-system` | Scroll selected conversation row into viewport when index changes |
| `components/conversation-list-pane.tsx` | 371 | `useEffect` | `derived-state` | Ref-mirror openChatRef = onOpenChat |
| `components/mail-workspace.tsx` | 103 | `useEffect` | `derived-state` | Publish selectedId to mail-selection store |
| `components/mail-workspace.tsx` | 109 | `useEffect` | `prop-to-state` | Mirror routed conversation id into local selection |
| `components/mail-workspace.tsx` | 129 | `useEffect` | `event-chain` | Debounced Gmail server search on needle change |
| `components/mail-workspace.tsx` | 178 | `useEffect` | `derived-state` | Ref-mirror live workspace snapshot for keyboard runtime |
| `components/mail-workspace.tsx` | 190 | `useEffect` | `data-subscription` | Subscribe to onTriageSettling(advanceFrom) |
| `components/mail-workspace.tsx` | 191 | `useEffect` | `external-system` | Install Mail web keyboard runtime while active |
| `components/mail-workspace.tsx` | 437 | `useEffect` | `event-chain` | Auto-open reply composer when remote draft arrives |
| `components/mail-workspace.tsx` | 453 | `useEffect` | `event-chain` | Mark email conversation read when opened |
| `components/mail-workspace.tsx` | 718 | `useEffect` | `data-subscription` | Fetch inline cid image attachments as data URLs |
| `components/desktop-shell-provider.tsx` | 133 | `useEffect` | `derived-state` | Close agent utility pane when agentHidden becomes true |
| `components/desktop-shell-provider.tsx` | 144 | `useEffect` | `derived-state` | Ref-mirror agentOpen and autoOpen context |
| `components/desktop-shell-provider.tsx` | 148 | `useEffect` | `event-chain` | Auto-open agent pane when selecting a chat that wants attention |
| `components/desktop-shell-provider.tsx` | 157 | `useEffect` | `prop-to-state` | Sync route projection into shell reducer state |
| `components/desktop-shell-provider.tsx` | 167 | `useEffect` | `external-system` | Install global keyboard dispatcher and native menu bridge |
| `components/desktop-shell-provider.tsx` | 178 | `useEffect` | `data-subscription` | Subscribe to chat-info, person-pane, agent-pane, and overlay buses |
| `components/desktop-shell-provider.tsx` | 231 | `useEffect` | `derived-state` | Ref-mirror latest shell state for shortcuts |
| `components/desktop-shell-provider.tsx` | 258 | `useEffect` | `external-system` | Install contacts workspace keyboard runtime |
| `lib/reanimated.web.tsx` | 383 | `useEffect` | `external-system` | Cancel shared value rAF animation on unmount |
| `lib/reanimated.web.tsx` | 408 | `useLayoutEffect` | `derived-state` | Ref-mirror prepare/react callbacks in useAnimatedReaction |
| `lib/reanimated.web.tsx` | 412 | `useEffect` | `external-system` | Subscribe to tracked SharedValues in useAnimatedReaction |
| `lib/reanimated.web.tsx` | 551 | `useLayoutEffect` | `external-system` | Sync animated DOM styles from SharedValues before paint |
| `lib/reanimated.web.tsx` | 580 | `useEffect` | `external-system` | Unsubscribe SharedValue listeners on unmount |
| `lib/reanimated.web.tsx` | 590 | `useLayoutEffect` | `external-system` | Run web entering animation transition on mount |
| `components/suggestion-shelf.tsx` | 78 | `useEffect` | `event-chain` | Delayed skeleton visibility timer while loading |
| `components/suggestion-shelf.tsx` | 108 | `useEffect` | `reset-on-id` | Reset suggestion state when conversation/mode/model changes |
| `components/suggestion-shelf.tsx` | 117 | `useEffect` | `data-subscription` | Consume precomputed suggestions or trigger auto fetch |
| `components/suggestion-shelf.tsx` | 135 | `useEffect` | `external-system` | Invalidate in-flight suggestion request counter on unmount |
| `components/suggestion-shelf.tsx` | 221 | `useEffect` | `external-system` | Web window keydown listener for alternate suggestion shortcuts |
| `components/command-palette.tsx` | 135 | `useEffect` | `event-chain` | Debounced message + contact search on searchText change |
| `components/command-palette.tsx` | 181 | `useEffect` | `reset-on-id` | Reset palette list selection cursor when query changes |
| `components/command-palette.tsx` | 258 | `useEffect` | `external-system` | Web keyboard navigation listener (ArrowUp/Down/Enter) |
| `components/command-palette.tsx` | 368 | `useEffect` | `external-system` | Reanimated entrance spring for palette dialog |
| `components/ui/dropdown.tsx` | 109 | `useEffect` | `external-system` | Web keyboard open listener on dropdown trigger |
| `components/ui/dropdown.tsx` | 207 | `useEffect` | `external-system` | Web keyboard navigation listener while menu visible |
| `components/ui/dropdown.tsx` | 223 | `useEffect` | `reset-on-id` | Reset measured size, progress, and pointerMoved when hidden |
| `components/ui/dropdown.tsx` | 233 | `useEffect` | `external-system` | Reanimated spring open + DOM focus once menu is placed |
| `hooks/use-messages.ts` | 50 | `useEffect` | `external-system` | Perf instrumentation markOpenRendered after first paint |
| `hooks/use-messages.ts` | 58 | `useEffect` | `derived-state` | Retire confirmed pending sends against mirrored messages |
| `hooks/use-messages.ts` | 111 | `useEffect` | `reset-on-id` | Reset optimistic edits map on conversationId change |
| `hooks/use-messages.ts` | 112 | `useEffect` | `derived-state` | Retire settled optimistic edits against selected messages |
| `lib/toast.tsx` | 52 | `useEffect` | `data-subscription` | Register focused screen toast anchor |
| `lib/toast.tsx` | 92 | `useEffect` | `data-subscription` | Native Keyboard frame listener (share via useSyncExternalStore) |
| `lib/toast.tsx` | 102 | `useEffect` | `data-subscription` | Subscribe to module-level showToast listener |
| `lib/toast.tsx` | 115 | `useEffect` | `external-system` | Reanimated toast enter/exit spring + clear callback |
| `lib/web-router/index.web.tsx` | 38 | `useEffect` | `data-subscription` | Load async lazy route screen module |
| `lib/web-router/index.web.tsx` | 62 | `useEffect` | `event-chain` | Redirect component calling router.replace(href) |
| `lib/web-router/index.web.tsx` | 188 | `useLayoutEffect` | `prop-to-state` | Push Stack.Screen options into header options store |
| `lib/web-router/index.web.tsx` | 192 | `useEffect` | `prop-to-state` | Clear Stack.Screen options store on unmount |
| `components/agent/agent-transcript.tsx` | 305 | `useEffect` | `external-system` | Dispose delayed status timer on unmount |
| `components/agent/agent-transcript.tsx` | 306 | `useEffect` | `event-chain` | Sync key/value into DelayedStatus controller |
| `components/agent/agent-transcript.tsx` | 322 | `useEffect` | `data-subscription` | 1s elapsed timer interval (share via useSyncExternalStore) |
| `components/contacts-merge.tsx` | 40 | `useEffect` | `prop-to-state` | Exit merge flow when duplicate pairs drop to 0 |
| `components/contacts-merge.tsx` | 44 | `useEffect` | `reset-on-id` | Reset keepOther toggle when active pair changes |
| `components/contacts-merge.tsx` | 46 | `useEffect` | `external-system` | Web j/k keyboard navigation listener for merge pairs |
| `components/motion/morph-send-button.tsx` | 48 | `useEffect` | `event-chain` | CHECK_HOLD_MS timer expiring sent checkmark |
| `components/motion/morph-send-button.tsx` | 55 | `useEffect` | `external-system` | Reanimated spring for disabled opacity |
| `components/motion/morph-send-button.tsx` | 95 | `useEffect` | `external-system` | Reanimated repeating spinner rotation |
| `components/new-chat-content.tsx` | 57 | `useEffect` | `event-chain` | Debounced contact search on needle change |
| `components/new-chat-content.tsx` | 93 | `useEffect` | `reset-on-id` | Reset palette selection cursor on needle change |
| `components/new-chat-content.tsx` | 147 | `useEffect` | `external-system` | Web keyboard navigation/submit listener for new chat |
| `components/tapback-tray.tsx` | 133 | `useEffect` | `derived-state` | Ref-mirror keyState for tapback keyboard handler |
| `components/tapback-tray.tsx` | 137 | `useEffect` | `external-system` | Reanimated entrance spring for tapback tray |
| `components/tapback-tray.tsx` | 141 | `useEffect` | `external-system` | Web focus active button + capture keydown listener |
| `lib/web-shims/audio.web.ts` | 178 | `useEffect` | `external-system` | Replace HTMLAudioElement source when uri changes |
| `lib/web-shims/audio.web.ts` | 185 | `useEffect` | `external-system` | Release HTMLAudioElement on unmount |
| `lib/web-shims/audio.web.ts` | 394 | `useEffect` | `data-subscription` | Poll/subscribe MediaRecorder status at intervalMs |
| `components/agent/agent-input.tsx` | 116 | `useEffect` | `external-system` | Register agent-input focus target (convertible to ref cleanup) |
| `components/agent/agent-input.tsx` | 118 | `useEffect` | `external-system` | Web textarea keydown/paste/drop listeners on agent input |
| `components/agent/use-pane-chat.ts` | 28 | `useEffect` | `data-subscription` | Subscribe to onOpenAgentPane requested chat bus |
| `components/agent/use-pane-chat.ts` | 70 | `useEffect` | `event-chain` | Mark unseen agent chat seen when watched |
| `components/bubble.tsx` | 244 | `useEffect` | `event-chain` | SLOW_SEND_MS timer showing slow send indicator |
| `components/bubble.tsx` | 466 | `useEffect` | `prop-to-state` | Notify parent onWaiting(true) when waiting becomes true |
| `components/chat-row.tsx` | 204 | `useEffect` | `external-system` | Web hover/focus-within DOM listeners on chat row |
| `components/chat-row.tsx` | 248 | `useEffect` | `external-system` | Reanimated swipe offset reset/slideHome sync |
| `components/conversations/use-conversation-list-keyboard.ts` | 37 | `useEffect` | `external-system` | Register list-search focus target |
| `components/conversations/use-conversation-list-keyboard.ts` | 43 | `useEffect` | `data-subscription` | Register list keyboard navigation adapter |
| `components/conversations/use-conversation-list-viewport.ts` | 78 | `useEffect` | `external-system` | Scroll list to top when viewKey changes |
| `components/conversations/use-conversation-list-viewport.ts` | 85 | `useEffect` | `external-system` | Restore web scrollTop via rAF after renderedChats update |
| `components/conversations/use-conversation-search.ts` | 63 | `useEffect` | `derived-state` | Ref-mirror filtersRef = args |
| `components/conversations/use-conversation-search.ts` | 69 | `useEffect` | `event-chain` | Debounced deep message search on normalizedQuery |
| `components/motion/blur-swap.tsx` | 27 | `useLayoutEffect` | `derived-state` | Ref-mirror rendered.current = children |
| `components/motion/blur-swap.tsx` | 84 | `useEffect` | `external-system` | Reanimated spring for enter/exit blur swap |
| `components/motion/rolling-number.tsx` | 28 | `useEffect` | `external-system` | Reanimated width spring when digit count changes |
| `components/motion/rolling-number.tsx` | 58 | `useEffect` | `external-system` | Reanimated vertical digit roll spring |
| `components/palette/palette-list.tsx` | 45 | `useEffect` | `derived-state` | Clamp selectedIndex when keys.length shrinks |
| `components/palette/palette-list.tsx` | 51 | `useEffect` | `external-system` | Scroll active palette row into view on selectedIndex change |
| `components/search-content.tsx` | 44 | `useEffect` | `prop-to-state` | Copy initialQuery prop into query state |
| `components/search-content.tsx` | 60 | `useEffect` | `event-chain` | Debounced search on query/scope/platform change |
| `components/settings-content.tsx` | 173 | `useEffect` | `data-subscription` | Fetch Slack channels action for accountId |
| `components/settings-content.tsx` | 351 | `useEffect` | `event-chain` | Preload ActionSheetModal on settings mount |
| `components/today-header.tsx` | 16 | `useEffect` | `external-system` | Reanimated repeating refresh spin animation |
| `components/today-header.tsx` | 66 | `useEffect` | `external-system` | Reanimated repeating progress sweep animation |
| `hooks/use-agent-toasts.ts` | 32 | `useEffect` | `derived-state` | Ref-mirror latest directory and lookingAt |
| `hooks/use-agent-toasts.ts` | 36 | `useEffect` | `event-chain` | Emit arrival toast when new agent summary arrives |
| `hooks/use-chats.ts` | 41 | `useEffect` | `data-subscription` | Auto-load next paginated conversations page while CanLoadMore |
| `hooks/use-chats.ts` | 53 | `useEffect` | `external-system` | Persist exhausted chat snapshot to localStorage |
| `hooks/use-composer-draft.ts` | 18 | `useEffect` | `data-subscription` | Create/dispose Convex draft sync session per conversationId |
| `hooks/use-composer-draft.ts` | 43 | `useEffect` | `prop-to-state` | Feed incoming remote draft text into draft sync session |
| `hooks/use-message-window.ts` | 29 | `useEffect` | `reset-on-id` | Reset window state and subscriptions on conversation/around/target change |
| `hooks/use-message-window.ts` | 48 | `useEffect` | `prop-to-state` | Merge incoming Convex batch into windowed messages state |
| `lib/convex.fixture.ts` | 162 | `useEffect` | `data-subscription` | Fixture useQuery subscription (replaceable with useSyncExternalStore) |
| `lib/convex.fixture.ts` | 216 | `useEffect` | `data-subscription` | Fixture connection state subscription (useSyncExternalStore) |
| `lib/web-shims/video.web.tsx` | 70 | `useEffect` | `external-system` | Replace HTMLVideoElement source when uri changes |
| `lib/web-shims/video.web.tsx` | 78 | `useEffect` | `external-system` | Pause HTMLVideoElement on unmount |
| `app/_layout.tsx` | 46 | `useEffect` | `external-system` | One-shot app boot hydration, shell bridge, and global file-drop guard |
| `app/agent.tsx` | 21 | `useEffect` | `prop-to-state` | Close standalone agent screen when disabled on narrow layout |
| `components/agent/agent-pane.tsx` | 66 | `useEffect` | `data-subscription` | Track visible agent chatId in module store |
| `components/agent/copy-button.tsx` | 22 | `useEffect` | `event-chain` | COPIED_MS timer resetting copied state |
| `components/agent/question-card.tsx` | 89 | `useEffect` | `external-system` | Web window digit shortcut listener for agent questions |
| `components/agent/use-live-follow.ts` | 34 | `useEffect` | `external-system` | Web wheel listener detecting user scroll session |
| `components/chat-info-content.tsx` | 124 | `useEffect` | `data-subscription` | Load chat info on mount/conversationId |
| `components/compose-sheet.tsx` | 58 | `useEffect` | `external-system` | Web Escape capture/closer for compose sheet |
| `components/contacts-list-pane.tsx` | 89 | `useEffect` | `prop-to-state` | Auto-select first contact when wide and none selected |
| `components/contacts-theme.tsx` | 19 | `useEffect` | `external-system` | Reanimated entrance spring for contacts detail |
| `components/contacts-ui.tsx` | 79 | `useEffect` | `external-system` | Reanimated spring for Toggle thumb position |
| `components/conversation-filters-panel.tsx` | 149 | `useEffect` | `external-system` | Reanimated scale/opacity spring for filter popover |
| `components/desktop-split.tsx` | 66 | `useEffect` | `external-system` | Reanimated slide width timing + mounted state toggle |
| `components/empty-state.tsx` | 70 | `useEffect` | `external-system` | Delayed spinner visibility timer on mount |
| `components/forward-content.tsx` | 58 | `useEffect` | `prop-to-state` | Close wide forward overlay if forwarded text is empty |
| `components/later-picker.tsx` | 8 | `useEffect` | `data-subscription` | Subscribe to onPickRequest bus (useSyncExternalStore) |
| `components/lazy-surfaces.tsx` | 28 | `useEffect` | `data-subscription` | Load deferred surface chunk into state |
| `components/link-preview-card.tsx` | 27 | `useEffect` | `data-subscription` | Fetch and cache link preview metadata for url |
| `components/motion/collapse.tsx` | 27 | `useEffect` | `external-system` | Reanimated collapse spring + completion callback |
| `components/motion/liquid-tabs.tsx` | 49 | `useEffect` | `external-system` | Reanimated liquid indicator left/right spring |
| `components/overlay-shell.tsx` | 80 | `useEffect` | `external-system` | Reanimated modal enter/exit spring + unmount callback |
| `components/person-relationship.tsx` | 176 | `useEffect` | `prop-to-state` | Mirror notes prop into draft state |
| `components/release-update-banners.tsx` | 130 | `useEffect` | `external-system` | Reanimated entrance spring for update banner |
| `components/schedule-editor.tsx` | 41 | `useEffect` | `reset-on-id` | Reset schedule form fields when editor opens |
| `components/sidebar/sidebar-header.tsx` | 22 | `useEffect` | `data-subscription` | Subscribe to watchDesktopFullscreen (useSyncExternalStore) |
| `components/state-strip.tsx` | 30 | `useEffect` | `data-subscription` | 60s setInterval clock (share via useSyncExternalStore) |
| `components/typing-indicator.tsx` | 79 | `useEffect` | `external-system` | Reanimated pulsing dot opacity animation |
| `hooks/use-ai.ts` | 27 | `useEffect` | `external-system` | Expiry timeout re-evaluating agent heartbeat freshness |
| `hooks/use-airtable-search.ts` | 41 | `useEffect` | `event-chain` | Debounced Airtable search action on needle change |
| `hooks/use-guest-lists.ts` | 9 | `useEffect` | `data-subscription` | Load guest list events on mount |
| `hooks/use-keyboard-height.ts` | 11 | `useEffect` | `data-subscription` | Native Keyboard height listener (share via useSyncExternalStore) |
| `hooks/use-receive-sound.ts` | 10 | `useEffect` | `external-system` | Play receive sound side-effect on new inbound messages |
| `hooks/use-today.ts` | 28 | `useEffect` | `external-system` | Midnight rollover timer updating Today window |
| `lib/app-badge.native.ts` | 17 | `useEffect` | `external-system` | Sync unread count to native iOS/Android app icon badge |
| `lib/app-badge.ts` | 9 | `useEffect` | `external-system` | Sync unread count to desktop/PWA navigator badge |
| `lib/convex-commands.ts` | 113 | `useEffect` | `external-system` | Abort in-flight Convex command observers on unmount |
| `lib/native-update.native.ts` | 36 | `useEffect` | `external-system` | Check Expo/iOS build release on mount and AppState active |
| `lib/pending-renames.ts` | 65 | `useEffect` | `derived-state` | Retire confirmed pending renames against chats |
| `lib/pending-scheduled.ts` | 61 | `useEffect` | `derived-state` | Retire confirmed pending scheduled sends against rows |
| `lib/pending-sends.ts` | 464 | `useEffect` | `event-chain` | WAITING_AFTER_MS timer showing slow queued send banner |
| `lib/presence-api.ts` | 33 | `useEffect` | `external-system` | Expiry timer clearing peer typing indicator at expiresAt |
| `lib/use-web-context-menu.ts` | 19 | `useEffect` | `external-system` | Web contextmenu DOM event listener on element ref |
| `lib/web-shims/image.web.tsx` | 60 | `useLayoutEffect` | `external-system` | Sync cached HTMLImageElement.complete state before paint |
| `lib/web-shims/safe-area.web.tsx` | 95 | `useLayoutEffect` | `external-system` | Measure CSS env(safe-area-inset-*) probe + window resize listener |
