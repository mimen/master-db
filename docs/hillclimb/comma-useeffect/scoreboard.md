# Comma `useEffect` / `useLayoutEffect` Scoreboard

Measured across all non-test `.ts`/`.tsx` files in `apps/imsg/client/src` via the TypeScript AST ratchet (`apps/imsg/scripts/use-effect-ratchet.test.ts`).

- **Baseline (`origin/main` `e7958f75`)**: **196 `useEffect` + 8 `useLayoutEffect` = 204** across **82 / 319** files.
- **After PRs 1–9 (`cue/09-remaining-components-and-final-audit`)**: **125 `useEffect` + 5 `useLayoutEffect` = 130** across **69 / 321** files.
- **Total eliminated**: **-71 `useEffect` (-36.2%)**, **-3 `useLayoutEffect` (-37.5%)**, **-74 total (-36.3%)**, **13 files driven to 0 effects**.

## Summary by category (before vs after)

| Category | Baseline | After | Delta | Notes |
|---|---:|---:|---:|---|
| `derived-state` | 27 | 3 | -24 | Remaining 3 are external store publications (`publishQueuePosition`, `publishRenderedOrder` x2) |
| `prop-to-state` | 18 | 1 | -17 | Remaining 1 is `PhoneThread` route-to-workspace ref bridge |
| `reset-on-id` | 13 | 1 | -12 | Remaining 1 is `useMessageWindow` generation/subscription teardown on conversation/anchor change |
| `event-chain` | 26 | 8 | -18 | Remaining 8 are side-effect boundaries (`readChat`, `ActionSheetModal`/`TapbackTray` preload, `MorphSendButton` prop timer, `useSlowSend`, `QueuedReceipt` parent latch, `useSendWaiting` timer, `useAirtableSearch` debounce, `useLiveFollow`) |
| `data-subscription` | 36 | 25 | -11 | Remaining 25 are genuine live event-bus subscriptions, imperative Convex/HTTP fetches (`useQuery`, `loadMore`, `fetch`, `onTriageSettling`, `onFillComposer`, `onSelectChat`, `onOpenThreadSearch`, `onOpenAgentPane`), or optimistic-store retirement hooks (`pending-renames`, `pending-scheduled`) |
| `external-system` | 84 | 92 | +8 | Reclassified + genuine external syncs: Reanimated drivers (22), DOM/window listeners & keyboard runtimes (20), scroll/focus/DOM layout sync (14), timers & media/audio/video shims (14), native/storage/router/badge bridges (22) |
| **Total** | **204** (196E / 8L) | **130** (125E / 5L) | **-74** (-71E / -3L) | **82 -> 69** files with effects (13 files reached 0) |

## File scoreboard (before vs after)

| File | Before (E / L) | After (E / L) | Delta | PR |
|---|---:|---:|---:|---|
| `components/composer.tsx` | 17 / 0 | 6 / 0 | -11 | PR 2 |
| `components/messages-workspace.tsx` | 15 / 0 | 7 / 0 | -8 | PR 3 |
| `components/thread-view.tsx` | 12 / 1 | 8 / 0 | -4E / -1L | PR 4 |
| `components/conversation-list-pane.tsx` | 11 / 0 | 6 / 0 | -5 | PR 5 |
| `components/mail-workspace.tsx` | 9 / 0 | 5 / 0 | -4 | PR 6 |
| `components/desktop-shell-provider.tsx` | 8 / 0 | 5 / 0 | -3 | PR 3 |
| `lib/reanimated.web.tsx` | 3 / 3 | 3 / 2 | -1L | PR 8 |
| `components/suggestion-shelf.tsx` | 5 / 0 | 3 / 0 | -2 | PR 7 |
| `components/command-palette.tsx` | 4 / 0 | 2 / 0 | -2 | PR 7 |
| `components/ui/dropdown.tsx` | 4 / 0 | 2 / 0 | -2 | PR 7 |
| `hooks/use-messages.ts` | 4 / 0 | 2 / 0 | -2 | PR 4 |
| `lib/toast.tsx` | 4 / 0 | 2 / 0 | -2 | PR 7 |
| `lib/web-router/index.web.tsx` | 3 / 1 | 2 / 1 | -1 | PR 8 |
| `components/agent/agent-transcript.tsx` | 3 / 0 | 2 / 0 | -1 | PR 5 |
| `components/contacts-merge.tsx` | 3 / 0 | 2 / 0 | -1 | PR 9 |
| `components/new-chat-content.tsx` | 3 / 0 | 1 / 0 | -2 | PR 9 |
| `components/tapback-tray.tsx` | 3 / 0 | 2 / 0 | -1 | PR 9 |
| `components/agent/agent-input.tsx` | 2 / 0 | **0 / 0** | -2 | PR 9 |
| `components/chat-row.tsx` | 2 / 0 | 1 / 0 | -1 | PR 8 |
| `components/conversations/use-conversation-list-keyboard.ts` | 2 / 0 | 1 / 0 | -1 | PR 5 |
| `components/conversations/use-conversation-search.ts` | 2 / 0 | **0 / 0** | -2 | PR 5 |
| `components/palette/palette-list.tsx` | 2 / 0 | **0 / 0** | -2 | PR 7 |
| `components/search-content.tsx` | 2 / 0 | 1 / 0 | -1 | PR 9 |
| `hooks/use-agent-toasts.ts` | 2 / 0 | 1 / 0 | -1 | PR 8 |
| `lib/convex.fixture.ts` | 2 / 0 | 1 / 0 | -1 | PR 8 |
| `components/agent/copy-button.tsx` | 1 / 0 | **0 / 0** | -1 | PR 9 |
| `components/later-picker.tsx` | 1 / 0 | **0 / 0** | -1 | PR 8 |
| `components/lazy-surfaces.tsx` | 1 / 0 | **0 / 0** | -1 | PR 8 |
| `components/person-relationship.tsx` | 1 / 0 | **0 / 0** | -1 | PR 9 |
| `components/schedule-editor.tsx` | 1 / 0 | **0 / 0** | -1 | PR 9 |
| `components/sidebar/sidebar-header.tsx` | 1 / 0 | **0 / 0** | -1 | PR 8 |
| `components/state-strip.tsx` | 1 / 0 | **0 / 0** | -1 | PR 5 |
| `hooks/use-keyboard-height.ts` | 1 / 0 | **0 / 0** | -1 | PR 2 |
| `lib/use-web-context-menu.ts` | 1 / 0 | **0 / 0** | -1 | PR 8 |
| `lib/web-shims/image.web.tsx` | 0 / 1 | **0 / 0** | -1L | PR 8 |
| *(47 unchanged files with only surviving effects)* | 66 / 2 | 66 / 2 | 0 | — |

## Complete justification of all 130 surviving effects (125 `useEffect`, 5 `useLayoutEffect`)

| File | Line | Hook | Justification |
|---|---:|---|---|
| `app/_layout.tsx` | 46 | `useEffect` | Boot side effects on mount: `restorePendingSends`, web release watcher, sound/service-worker startup |
| `app/agent.tsx` | 21 | `useEffect` | Imperatively dismiss phone `/agent` route via `router.back`/`replace` if agent turns off or runner goes stale |
| `components/agent/agent-pane.tsx` | 66 | `useEffect` | Publish active agent `chatId` to external `showAgentChat` module registry (with unmount cleanup) so toasts suppress the visible chat |
| `components/agent/agent-transcript.tsx` | 306 | `useEffect` | Dispose vendored `createDelayedStatus` timers on unmount |
| `components/agent/agent-transcript.tsx` | 307 | `useEffect` | Push `(key, value)` transitions into vendored `createDelayedStatus` timer machine |
| `components/agent/question-card.tsx` | 89 | `useEffect` | Window capture `keydown` listener for `1..N` single-select question shortcuts |
| `components/agent/use-live-follow.ts` | 34 | `useEffect` | Imperative scroll-to-end when live agent transcript appends while user is pinned to bottom |
| `components/agent/use-pane-chat.ts` | 28 | `useEffect` | Subscribe to `onOpenAgentPane` cross-surface event bus in wide desktop shell |
| `components/agent/use-pane-chat.ts` | 70 | `useEffect` | Trigger `agentApi.markSeen` Convex mutation when window is focused/visible and turn ended |
| `components/bubble.tsx` | 244 | `useEffect` | `SLOW_SEND_MS` (1500 ms) timer before showing `"Sending…"` on an active send |
| `components/bubble.tsx` | 466 | `useEffect` | Latch `onWaiting(true)` from mounted-only-when-queued `QueuedReceipt` child up to `Bubble` without subscribing every bubble to `useRouteStatus` |
| `components/chat-info-content.tsx` | 124 | `useEffect` | Imperative `api.chatInfo` fetch on mount / `conversationId` change to refine directory summary |
| `components/chat-row.tsx` | 250 | `useEffect` | Reanimated `offset.value` reset on recycled cell or spring-home after swipe settles |
| `components/command-palette.tsx` | 284 | `useEffect` | Document/window capture `keydown` listeners for roving arrows/Enter and `⌘E` settle (plus unmount debounce cleanup) |
| `components/command-palette.tsx` | 377 | `useEffect` | Reanimated `PaletteFrame` entrance spring (`shown.value = withSpring(1)`) |
| `components/compose-sheet.tsx` | 58 | `useEffect` | Web Esc-swallow listener on overlay modal or `registerEscapeCloser` registration on docked/screen sheets |
| `components/composer.tsx` | 155 | `useEffect` | Reanimated `GhostText` opacity spring |
| `components/composer.tsx` | 436 | `useEffect` | Unmount cleanup revoking staged attachment `URL.createObjectURL` blobs and cancelling timers |
| `components/composer.tsx` | 448 | `useEffect` | Subscribe to `onFillComposer(conversationId, ...)` external suggestion-fill bus |
| `components/composer.tsx` | 554 | `useEffect` | Web `<textarea>` DOM `scrollHeight` auto-resize sync |
| `components/composer.tsx` | 704 | `useEffect` | Web DOM `dragover`/`dragleave`/`drop`/`paste` file listeners on composer container and pane |
| `components/composer.tsx` | 1011 | `useEffect` | Web window `Escape` listener cancelling active voice recording |
| `components/contacts-list-pane.tsx` | 89 | `useEffect` | Auto-select first visible contact via `onSelectPerson` on desktop when list loads with no selection |
| `components/contacts-merge.tsx` | 42 | `useEffect` | Call `onExit()` when live Convex query drops remaining duplicate pairs to 0 |
| `components/contacts-merge.tsx` | 46 | `useEffect` | Window `keydown` listener for `j`/`k` duplicate pair navigation |
| `components/contacts-theme.tsx` | 19 | `useEffect` | Reanimated `EnterFromBelow` spring on `motionKey` change |
| `components/contacts-ui.tsx` | 79 | `useEffect` | Reanimated `ContactsSwitch` thumb slide spring |
| `components/conversation-filters-panel.tsx` | 149 | `useEffect` | Reanimated popover/sheet entrance spring |
| `components/conversation-list-pane.tsx` | 155 | `useEffect` | Async `hydrateInboxFilters()` from `AsyncStorage` once on mount |
| `components/conversation-list-pane.tsx` | 162 | `useEffect` | Web window capture `keydown` listener for `⌘1..⌘9` lens chords |
| `components/conversation-list-pane.tsx` | 179 | `useEffect` | Subscribe to `onTriageResolved` / `onTriageUndo` event bus |
| `components/conversation-list-pane.tsx` | 316 | `useEffect` | Publish rendered `advancing` chat order to external `use-queue-position` store |
| `components/conversation-list-pane.tsx` | 317 | `useEffect` | Clear external `use-queue-position` rendered order on unmount only (separate from L316 to avoid null flicker) |
| `components/conversation-list-pane.tsx` | 331 | `useEffect` | Imperative `requestAnimationFrame(() => listRef.current?.scrollToOffset(0))` when selected chat jumps to top |
| `components/conversations/use-conversation-list-keyboard.ts` | 65 | `useEffect` | Register desktop glide `ListAdapter` with keyboard controller |
| `components/conversations/use-conversation-list-viewport.ts` | 78 | `useEffect` | Imperative `listRef.current?.scrollToOffset(0)` when `viewKey` changes |
| `components/conversations/use-conversation-list-viewport.ts` | 85 | `useEffect` | Web scrollable node `ResizeObserver` / synthetic scroll thumb geometry sync |
| `components/desktop-shell-provider.tsx` | 163 | `useEffect` | Commit projected Expo Router route into desktop shell store |
| `components/desktop-shell-provider.tsx` | 167 | `useEffect` | Install global web keyboard shortcut dispatcher + Tauri native menu bridge |
| `components/desktop-shell-provider.tsx` | 178 | `useEffect` | Subscribe to cross-workspace utility-pane buses (`person`, `scheduled`, `settings`, `agent`) |
| `components/desktop-shell-provider.tsx` | 222 | `useEffect` | Sync utility-pane close when selected conversation disappears |
| `components/desktop-shell-provider.tsx` | 275 | `useEffect` | Sync `document.title` with active workspace / unread count |
| `components/desktop-split.tsx` | 66 | `useEffect` | Reanimated `DesktopAuxPane` width slide timing + post-close unmount |
| `components/empty-state.tsx` | 70 | `useEffect` | 400 ms mount delay timer before showing `CenteredSpinner` |
| `components/forward-content.tsx` | 58 | `useEffect` | Close desktop forward overlay via `onClose()` if opened with no forward payload |
| `components/link-preview-card.tsx` | 27 | `useEffect` | Fetch OpenGraph link metadata for URL card |
| `components/mail-workspace.tsx` | 110 | `useEffect` | Publish active mail `selectedId` to external `setMailSelection` store (with unmount cleanup) |
| `components/mail-workspace.tsx` | 210 | `useEffect` | Subscribe to `onTriageSettling` to auto-advance to next mail thread |
| `components/mail-workspace.tsx` | 266 | `useEffect` | Install Mail workspace keyboard runtime while desktop Mail tab is active |
| `components/mail-workspace.tsx` | 481 | `useEffect` | Mark email thread read via `readChat` after initial unread fold state is fixed |
| `components/mail-workspace.tsx` | 759 | `useEffect` | Fetch inline `cid:` email images as `data:` URLs for sandboxed CSP iframe |
| `components/messages-workspace.tsx` | 137 | `useEffect` | Subscribe to `onSelectChat` cross-overlay selection bus |
| `components/messages-workspace.tsx` | 164 | `useEffect` | Register Messages workspace actions (`applyState`, `applyType`, `openChat`, etc.) with `DesktopShellProvider` |
| `components/messages-workspace.tsx` | 193 | `useEffect` | Publish `queuePosition(order, selectedId)` to external queue-position store |
| `components/messages-workspace.tsx` | 249 | `useEffect` | Subscribe to `onTriageSettling` to clear `held` and auto-advance |
| `components/messages-workspace.tsx` | 346 | `useEffect` | Install Messages workspace keyboard runtime while active |
| `components/messages-workspace.tsx` | 445 | `useEffect` | Notify `MessagesWorkspace` ref of phone route conversation ID (`PhoneThread`) |
| `components/messages-workspace.tsx` | 458 | `useEffect` | Reanimated `ThreadEnter` entrance spring on auto-advance |
| `components/motion/blur-swap.tsx` | 31 | `useLayoutEffect` | Capture latest committed `children` into ref before paint so swap transitions cross-fade from previous DOM content |
| `components/motion/blur-swap.tsx` | 88 | `useEffect` | Reanimated blur/scale swap spring + leaving-slot cleanup |
| `components/motion/collapse.tsx` | 27 | `useEffect` | Reanimated row-collapse height/opacity spring + `onCollapsed` completion callback |
| `components/motion/liquid-tabs.tsx` | 49 | `useEffect` | Reanimated tab indicator position/width spring |
| `components/motion/morph-send-button.tsx` | 48 | `useEffect` | `CHECK_HOLD_MS` (900 ms) timer reverting `"sent"` check glyph to arrow |
| `components/motion/morph-send-button.tsx` | 55 | `useEffect` | Reanimated disabled-opacity spring |
| `components/motion/morph-send-button.tsx` | 95 | `useEffect` | Reanimated continuous spinner rotation `withRepeat` loop |
| `components/motion/rolling-number.tsx` | 28 | `useEffect` | Reanimated digit reel vertical spring |
| `components/motion/rolling-number.tsx` | 58 | `useEffect` | Reanimated digit width/presence transition |
| `components/new-chat-content.tsx` | 166 | `useEffect` | Document capture `keydown` listener for recipient arrows/Enter + unmount search timer cleanup |
| `components/overlay-shell.tsx` | 80 | `useEffect` | Reanimated modal scrim/scale open & close spring + delayed unmount |
| `components/release-update-banners.tsx` | 130 | `useEffect` | Reanimated update banner entrance spring |
| `components/search-content.tsx` | 61 | `useEffect` | Debounced search fetch driven by `query`, `scopeConversation`, `platform`, and initial deep-link query |
| `components/settings-content.tsx` | 173 | `useEffect` | Imperative Convex action `listSlackChannels` fetch for connected Slack account |
| `components/settings-content.tsx` | 351 | `useEffect` | Preload `ActionSheetModal` chunk on Settings mount |
| `components/suggestion-shelf.tsx` | 161 | `useEffect` | Auto-fetch or apply precomputed AI reply suggestions when conversation/anchor/mode is ready |
| `components/suggestion-shelf.tsx` | 170 | `useEffect` | Cancel in-flight suggestion request and pending skeleton timer on unmount |
| `components/suggestion-shelf.tsx` | 269 | `useEffect` | Web window capture `keydown` listener for `⌥1..⌥3` reply alternate shortcuts |
| `components/tapback-tray.tsx` | 133 | `useEffect` | Reanimated tapback tray entrance spring |
| `components/tapback-tray.tsx` | 154 | `useEffect` | Web initial focus on active tapback button + window capture arrow/Enter/Esc keydown listener |
| `components/thread-view.tsx` | 156 | `useEffect` | Preload `ActionSheetModal` and `TapbackTray` chunks so right-click opens under 50 ms ratchet |
| `components/thread-view.tsx` | 254 | `useEffect` | Mark conversation read on open and when new inbound messages arrive while open |
| `components/thread-view.tsx` | 268 | `useEffect` | Fetch `api.chatInfo` participants when `headerChat` summary is absent |
| `components/thread-view.tsx` | 285 | `useEffect` | Subscribe to `onOpenThreadSearch` external bus (`⌘F`) |
| `components/thread-view.tsx` | 287 | `useEffect` | Register Escape closer while in-thread search bar is open |
| `components/thread-view.tsx` | 393 | `useEffect` | Imperatively scroll `FlatList` to active search match index |
| `components/thread-view.tsx` | 400 | `useEffect` | Imperatively scroll `FlatList` to `jumpTarget` message guid |
| `components/thread-view.tsx` | 414 | `useEffect` | Imperatively scroll `FlatList` to first unread divider when >=4 unread |
| `components/today-header.tsx` | 16 | `useEffect` | Reanimated continuous regenerate-icon spin `withRepeat` loop |
| `components/today-header.tsx` | 66 | `useEffect` | Reanimated indeterminate progress-bar sweep `withRepeat` loop |
| `components/typing-indicator.tsx` | 79 | `useEffect` | Reanimated 3-dot typing bounce `withRepeat` loop |
| `components/ui/dropdown.tsx` | 112 | `useEffect` | Web window capture `keydown` on trigger button (Arrow/Enter/Space open) |
| `components/ui/dropdown.tsx` | 219 | `useEffect` | Web window capture `keydown` while `WebMenuContent` is open (J/K/Arrows/Enter/Esc) |
| `hooks/use-agent-toasts.ts` | 39 | `useEffect` | Diff live `listAgentChats` transitions and emit `showToast` side effects for new attention arrivals |
| `hooks/use-ai.ts` | 27 | `useEffect` | Fetch AI capability/status endpoint on mount |
| `hooks/use-airtable-search.ts` | 41 | `useEffect` | Debounced Convex action `searchAirtableHumans` query on `needle` change |
| `hooks/use-chats.ts` | 41 | `useEffect` | Auto-paginate `listConversations` (`loadMore`) until full directory is loaded |
| `hooks/use-chats.ts` | 53 | `useEffect` | Persist exhausted chat list snapshot to `localStorage` for instant next cold boot |
| `hooks/use-composer-draft.ts` | 28 | `useEffect` | Flush debounced composer draft writes to Convex mutation |
| `hooks/use-composer-draft.ts` | 53 | `useEffect` | Hydrate composer draft text and remote attachments when switching conversations |
| `hooks/use-guest-lists.ts` | 9 | `useEffect` | Fetch upcoming AUF guest-list events on mount |
| `hooks/use-message-window.ts` | 29 | `useEffect` | Reset generation counter, mark open timing, and unsubscribe all historical `watchQuery` pages on conversation/anchor change or unmount |
| `hooks/use-message-window.ts` | 48 | `useEffect` | Reconcile anchored `messageWindow` batch into paginated history window and record open timing |
| `hooks/use-messages.ts` | 50 | `useEffect` | Mark open timing on conversation switch |
| `hooks/use-messages.ts` | 58 | `useEffect` | Reconcile live paginated messages and record first-paint open timing |
| `hooks/use-receive-sound.ts` | 10 | `useEffect` | Detect newly arrived inbound messages across directory updates and play receive audio cue |
| `hooks/use-today.ts` | 28 | `useEffect` | Auto-request Today queue build when day rolls over or session missing |
| `lib/app-badge.native.ts` | 17 | `useEffect` | Sync iOS app icon badge count via native Expo Notifications API |
| `lib/app-badge.ts` | 9 | `useEffect` | Sync web/Tauri Dock badge count via `navigator.setAppBadge` / Tauri shell bridge |
| `lib/convex-commands.ts` | 113 | `useEffect` | Subscribe to outbox command failure/resolution stream |
| `lib/convex.fixture.ts` | 162 | `useEffect` | Fixture `useQuery` polling + store subscription (intentionally `useEffect` + `useState` so synchronous store updates do not split batched gesture commits) |
| `lib/native-update.native.ts` | 36 | `useEffect` | Check Expo OTA native update availability on mount/foreground |
| `lib/pending-renames.ts` | 65 | `useEffect` | Retire confirmed optimistic group renames from external store once mirrored Convex directory agrees |
| `lib/pending-scheduled.ts` | 61 | `useEffect` | Retire confirmed optimistic scheduled cancellations/sends from external store once Convex `listScheduled` agrees |
| `lib/pending-sends.ts` | 464 | `useEffect` | `WAITING_AFTER_MS` (1000 ms) timer before showing `"Waiting to send"` on a slow queued send |
| `lib/presence-api.ts` | 33 | `useEffect` | Subscribe to bridge executor heartbeat / presence status |
| `lib/reanimated.web.tsx` | 383 | `useEffect` | Cancel active `requestAnimationFrame` spring/timing animation on `useSharedValue` unmount |
| `lib/reanimated.web.tsx` | 408 | `useEffect` | Subscribe `useAnimatedReaction` to tracked `SharedValue` instances |
| `lib/reanimated.web.tsx` | 547 | `useLayoutEffect` | Apply initial animated CSS transform/opacity to DOM node before first paint |
| `lib/reanimated.web.tsx` | 576 | `useEffect` | Subscribe `Animated.View` DOM node to tracked `SharedValue` updates |
| `lib/reanimated.web.tsx` | 586 | `useLayoutEffect` | Synchronously run Reanimated web layout/entering transition on DOM mount |
| `lib/toast.tsx` | 83 | `useEffect` | Register/unregister `ToastAnchor` with `ToastHost` while active & focused |
| `lib/toast.tsx` | 120 | `useEffect` | Reanimated toast enter/exit spring + post-fade `emitToast(null)` cleanup |
| `lib/web-router/index.web.tsx` | 67 | `useEffect` | Imperative `router.replace(href)` inside `<Redirect>` component |
| `lib/web-router/index.web.tsx` | 193 | `useLayoutEffect` | Sync `<Stack.Screen options>` into `ScreenHeaderContext` external store before paint |
| `lib/web-router/index.web.tsx` | 197 | `useEffect` | Clear `<Stack.Screen>` header override on unmount |
| `lib/web-shims/audio.web.ts` | 178 | `useEffect` | Attach HTML5 `<audio>` playback event listeners (`timeupdate`, `ended`, etc.) |
| `lib/web-shims/audio.web.ts` | 185 | `useEffect` | Pause and release HTML5 `Audio` element on unmount |
| `lib/web-shims/audio.web.ts` | 394 | `useEffect` | Subscribe to `WebAudioRecorder` + 100 ms `MediaRecorder` elapsed-duration polling while recording |
| `lib/web-shims/safe-area.web.tsx` | 95 | `useLayoutEffect` | Measure CSS `env(safe-area-inset-*)` values via probe DOM element + `resize`/`visualViewport` listeners |
| `lib/web-shims/video.web.tsx` | 70 | `useEffect` | Sync HTML5 `<video>` `src` and playback state |
| `lib/web-shims/video.web.tsx` | 78 | `useEffect` | Pause and clear HTML5 `<video>` element on unmount |
