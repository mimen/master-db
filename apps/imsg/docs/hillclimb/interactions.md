# Interaction inventory

Every user interaction in `client/src` that writes state or waits on something. Originally audited at `2bd3fd44` on 2026-10-10; re-audited on 2026-12-23 in `ci/10-no-waiting` (from `68863f3d`) with `POST /__fixture/convex` delayed 1,000 ms in `e2e/fixture/no-waiting.playwright.ts`. Update a row when its class changes, and update the count in [README.md](README.md).

Classes:

- **OPTIMISTIC.** The UI changes on the same frame as the input, before any server round trip.
- **PARTIAL.** Some visible surface updates at once and another lags. The lagging query is named.
- **SPINNER.** A pending indicator shows, and the result appears after the server answers.
- **WAIT.** Nothing changes until the server or live query updates.

`E(kind)` enqueues `comma/outbox:enqueue` and resolves at acknowledgement. `R(kind)` also watches `comma/outbox:getCommand` until the bridge executes. Enqueue-only callers never see a later bridge failure.

Count at baseline (2026-10-10): **104 interactions. 20 OPTIMISTIC, 9 PARTIAL, 21 SPINNER, 54 WAIT.**
Current (2026-12-23): **122 interactions. 79 OPTIMISTIC, 3 PARTIAL, 15 SPINNER, 25 WAIT.** Every remaining SPINNER/WAIT write either uploads files, creates a new external thread without a local pending card (new email / forward email / brand-new chat recipient), runs an irreversible destructive command (delete conversation / leave group), or depends on an external service (Airtable, AI, Whisper, FaceTime, runner stop). Reads owned by rung 5 (`device-copy/`, `use-chats.ts`, `use-messages.ts`, `use-message-window.ts`, search screens) are left untouched for that branch.

## Messaging

| Interaction | Handler | Class | Lag or note | Failure shown |
|---|---|---|---|---|
| Send text, reply, mentions | composer.tsx:529,603 → R(send) | OPTIMISTIC | Measured 5.1 ms vs 1,000 ms delayed server (2026-12-23, fixture); bubble and sidebar move on the click | Failed bubble with Retry and toast |
| Retry failed bubble | thread-view.tsx:383 → R(send) | OPTIMISTIC | Measured 13 to 16 ms from tap to pending (fixture); local-sends store revives immediately | Toast |
| Send again (menu) | thread-view.tsx:429 → R(send) | OPTIMISTIC | Pending copy at the bottom on the click | Not delivered bubble with Retry, toast |
| Send photos, videos, files | composer.tsx:560-598 → upload, R(sendAttachment) | SPINNER | Upload bytes to Convex storage first; left waiting so nothing looks sent before upload | Toast. Staging lost |
| Send contact card | composer.tsx:642 → R(sendContact) | SPINNER | Same ring; left waiting to avoid false sent state | Toast. Card lost |
| Mention text after attachments | composer.tsx:577 → R(send) | SPINNER | Follows attachment upload | Toast |
| Start or cancel voice | composer.tsx:922 | WAIT | Platform audio recorder permission/setup | Toast |
| Send voice | composer.tsx:949 → upload, R(sendAttachment) | OPTIMISTIC | Pending audio bubble on release (≤ 50 ms ratchet); plays once recorder hands over file | Bubble leaves, toast. Take staged to resend |
| Quick Send Later | composer.tsx:964 → R(schedule) | OPTIMISTIC | Composer clears and confirms on the tap (H38) | Text restored, toast |
| Custom schedule, Save | composer.tsx:1274 → R(schedule) | OPTIMISTIC | Measured 7.4 ms vs 1,000 ms delayed server (2026-12-23); closes editor, clears composer/draft, toasts at once | Text/mentions/draft restored, toast |
| Edit scheduled, Save | scheduled-content.tsx:86 → pending-scheduled-edits.ts → R(editScheduled) | OPTIMISTIC | Measured 12.8 ms vs 1,000 ms delayed server (2026-12-23); list updates and editor closes at once | Text/time restored (11.7 ms before refusal), toast |
| Cancel scheduled | use-scheduled.ts:44 → R(cancelScheduled) | OPTIMISTIC | Row and sidebar count move on the tap through `lib/pending-scheduled.ts` (H28) | Row and count restored |
| Send scheduled now | use-scheduled.ts:45 → R(sendScheduledNow) | OPTIMISTIC | Same store; the thread bubble still waits for the scheduler | Row and count restored, toast |
| Save message edit | composer.tsx:540 → R(edit) | OPTIMISTIC | Pending-edit overlay until the mirror shows the text | Text rolls back, toast |
| Undo send | thread-view.tsx:450 → R(unsend) | OPTIMISTIC | Bubble hides at once | Bubble returns, toast |
| Delete for me | thread-view.tsx:468 → R(delete) | OPTIMISTIC | Bubble hides at once | Bubble returns, toast |
| Add or remove tapback | thread-view.tsx:391 → R(react) | OPTIMISTIC | Pending-edit overlay in normal and anchored threads (≤ 50 ms ratchet) | Badge rolls back, toast |
| Confirm AI reaction | suggestion-shelf.tsx:145 → R(react) | OPTIMISTIC | Reaction badge on confirm through pending-edits (H39) | Badge rolls back, toast |
| Generate or refresh AI replies | suggestion-shelf.tsx:78 → R(suggestions) | SPINNER | External LLM generation; skeleton after 600 ms | Retry control |
| Accept AI text | suggestion-shelf.tsx:166 | OPTIMISTIC | Fills composer | — |
| Hide AI ghost by typing | composer.tsx:471 | OPTIMISTIC | — | — |
| AI feedback after send | ai-api.ts:40 → E(suggestionFeedback) | WAIT | Background, invisible | Swallowed |
| Draft edit and persist | use-composer-draft.ts → setDraft | OPTIMISTIC | Local input immediate; cloud write debounced | Toast. Local kept |
| Remove draft attachment | use-composer-draft.ts → draft-optimistic.ts | OPTIMISTIC | Patches `getDraft` and `listDrafts` immediately (unit-tested with delayed server) | Attachment restored on refusal, toast |
| Import legacy drafts | use-composer-draft.ts | WAIT | Background, invisible | Toast |
| Typing presence | composer.tsx:463 → R(typing) | WAIT | Background, invisible | Swallowed |
| New chat route, Send | new-chat-content.tsx:114 → R(createChat) | SPINNER | Existing 1:1 recipient opens with pending bubble; brand-new recipient has no conversationId yet | Toast |
| Palette compose, Send | command-palette.tsx:542 → R(createChat) | OPTIMISTIC | One recipient with an existing conversation opens with a pending bubble a frame later; brand-new conversation keeps ring | Not delivered bubble and toast; ring stops and toast for a new conversation |
| Recipient search | composer.tsx:240, new-chat-content.tsx:74, command-palette.tsx:473 | WAIT | Debounced remote lookup | Silent |
| Recipient chips | new-chat-content.tsx:85 | OPTIMISTIC | — | — |
| Forward to destination | forward-content.tsx:33 → R(send) | OPTIMISTIC | Closes and opens the destination with a pending bubble on the click (25 ms ratchet) | Not delivered bubble with Retry, toast |
| Filter forward targets | use-forward-targets.ts:23 | OPTIMISTIC | — | — |
| Reply or edit mode | thread-view.tsx:410 | OPTIMISTIC | — | — |
| Paste, drop, stage attachment (web) | composer.tsx:655 | OPTIMISTIC | — | Toast on validation |
| Native picker, camera, clipboard | composer.tsx:733 | WAIT | Platform OS sheet | Toast |
| Add location | composer.tsx:760 | WAIT | Platform geolocation API | Toast |
| Insert mention | composer.tsx:806 | OPTIMISTIC | — | — |

## Triage, later, talk items, and conversation state

| Interaction | Handler | Class | Lag or note | Failure shown |
|---|---|---|---|---|
| Settle (⌘E, chip, swipe) | use-triage-actions.ts → conversation-state.ts | OPTIMISTIC | Measured 15.9 ms vs 1,000 ms delayed server (2026-12-23); count, flags, Today clear log, and agent chats move on the click | Flags and count roll back, toast |
| Un-settle | use-triage-actions.ts → conversation-state.ts | OPTIMISTIC | Patches `listConversations`, `listEmailThreads`, `getConversation`, and Today clear log | Flags roll back, toast |
| Undo triage (toast, ⌘⇧Z) | use-triage-actions.ts → conversation-state.ts | OPTIMISTIC | Measured 3.8 ms vs 1,000 ms delayed server (2026-12-23) | Flags roll back, toast |
| Snooze (Later…) | later.ts → conversation-state.ts | OPTIMISTIC | Measured 12.6 ms vs 1,000 ms delayed server (2026-12-23) | Flags and snooze roll back, toast |
| Unsnooze | later.ts → conversation-state.ts | OPTIMISTIC | Measured 4.7 ms vs 1,000 ms delayed server (2026-12-23); clears `snoozedUntil`, restores queue flags | Returns to Snoozed (12.5 ms before refusal), toast |
| Follow up if no reply | later.ts → conversation-state.ts | OPTIMISTIC | Measured 7.3 ms vs 1,000 ms delayed server (2026-12-23); sets `later.followUp` on own last message | Rolls back (12.7 ms before refusal), toast |
| Clear follow-up | later.ts → conversation-state.ts | OPTIMISTIC | Measured 3.0 ms vs 1,000 ms delayed server (2026-12-23) | Rolls back, toast |
| Talk item Done (thread strip) | talk-strip.tsx → talk-actions.ts | OPTIMISTIC | Measured 8.2 ms vs 1,000 ms delayed server (2026-12-23); removes from strip and To talk to immediately | Strip and count roll back, toast |
| Talk item Done / Done all (person detail) | talk-person-detail.tsx → talk-person-actions.ts | OPTIMISTIC | Measured 9.7 ms vs 1,000 ms delayed server (2026-12-23); clears detail and decrements count immediately | Row and count roll back (12.0 ms before refusal), toast |
| Mark read (menu, swipe) | chat-actions.ts:35 → conversation-state.ts | OPTIMISTIC | Dot and unread count clear on click | Dot returns (or stays if Convex succeeded and only receipt failed), toast |
| Mark unread (menu, swipe, ⌘U) | chat-actions.ts:39 → conversation-state.ts | OPTIMISTIC | Dot and unread badge appear on click (≤ 50 ms ratchet) | Dot clears, toast |
| Read on open or inbound | thread-view.tsx:188,253 → conversation-state.ts | OPTIMISTIC | Same updater | Dot returns. No toast |
| Pin or unpin | chat-actions.ts:26 → conversation-state.ts | OPTIMISTIC | Switch and pinned order move immediately | Order rolls back, toast |
| Select, preview, back, panes | messages-workspace.tsx:70 | OPTIMISTIC | — | — |
| Open a thread not yet loaded | use-messages.ts:43 | SPINNER | Left to rung 5 (`device-copy/` + `use-messages.ts`) | None |
| Jump to a search hit | use-message-window.ts:16 | SPINNER | Left to rung 5 (`use-message-window.ts`) | None |
| Page older or newer messages | use-messages.ts:74 | WAIT | Left to rung 5 (`use-messages.ts`) | Swallowed |
| Directory first load | use-chats.ts:28 | SPINNER | Left to rung 5 (`device-copy/` + `use-chats.ts`) | Offline bar |
| Directory full pagination | use-chats.ts:33 | WAIT | Left to rung 5 (`use-chats.ts`) | None |
| Lenses and refinements (⌘1-4) | conversation-list-pane.tsx:130 | OPTIMISTIC | — | — |
| Save, delete, apply view | saved-views.ts | OPTIMISTIC | — | — |

## Mail and Agent pane

| Interaction | Handler | Class | Lag or note | Failure shown |
|---|---|---|---|---|
| Mail Archive | mail-workspace.tsx → conversation-state.ts | OPTIMISTIC | Measured 11.1 ms vs 1,000 ms delayed server (2026-12-23); removes thread from inbox and flips header button | Thread returns with Gmail error banner |
| Mail Move to Inbox (unarchive) | mail-workspace.tsx → conversation-state.ts | OPTIMISTIC | Measured 12.6 ms vs 1,000 ms delayed server (was 1,045.2 ms before fixing `getConversation` + inbox re-insert) | Thread leaves inbox again, toast |
| Mail reply (threaded) | email-composer.tsx:121 → R(send) | OPTIMISTIC | Closes composer on enqueue and shows Sending card in thread | Failed card with Retry / Edit / Discard |
| Mail failed reply Discard | mail-workspace.tsx:784 → mail-send-optimistic.ts | OPTIMISTIC | Removes failed card from `listMessages` immediately (unit-tested) | Card returns on refusal, toast |
| Mail failed reply Retry | mail-workspace.tsx:786 → mail-send-optimistic.ts | OPTIMISTIC | Flips failed card to `queued` ("Sending…") immediately (unit-tested) | Card returns to `failed` on refusal, toast |
| Mail clear / discard draft | email-composer.tsx:88 → mail-send-optimistic.ts | OPTIMISTIC | Clears `getDraft` and removes from `listDrafts` immediately (unit-tested) | Restores draft on refusal, toast |
| Mail new email / forward | email-composer.tsx:125 → R(sendEmail) | SPINNER | Left waiting: no thread/card exists to hold an unconfirmed send without risking false sent state | Inline error, text kept |
| Agent ask | agent-pane.tsx:93 → agentApi.ask | OPTIMISTIC | Pending user entry appended immediately | Entry removed, toast |
| Agent settle chat | agent-pane.tsx:147 → agent-optimistic.ts | OPTIMISTIC | Patches `chatsFor`, drops from `listAgentChats`, cancels pending questions immediately (unit-tested) | Reverts to unsettled, toast |
| Agent reopen chat | agent-pane.tsx:150 → agent-optimistic.ts | OPTIMISTIC | Clears `settledAt` in `chatsFor` and restores into `listAgentChats` immediately (unit-tested) | Reverts to settled, toast |
| Agent answer question | agent-pane.tsx:126 → agent-optimistic.ts | OPTIMISTIC | Marks question `resolved` in `listItems` immediately (unit-tested) | Reverts to `pending` on refusal |
| Agent stop | agent-pane.tsx:194 → agentApi.stop | WAIT | Left waiting: Mini runner owns stopping the live turn; faking `interrupted` would flicker back to `running` | Toast |

## Search

All search screens are left to rung 5.

| Interaction | Handler | Class | Lag or note | Failure shown |
|---|---|---|---|---|
| Sidebar search | use-conversation-search.ts:64 → searchMessages | PARTIAL | Local hits immediate; deep hits after debounce (left to rung 5) | Silent |
| Global or scoped history search | search-content.tsx:39 | SPINNER | Old results stay while loading (left to rung 5) | Empty results |
| Open contact search hit | search-content.tsx:60 → findChat | WAIT | Navigation after lookup (left to rung 5) | Silent |
| Palette search (⌘K) | command-palette.tsx:127 | PARTIAL | Remote sections lag (left to rung 5) | Empty results |
| In-thread find (⌘F) | thread-view.tsx:281 | OPTIMISTIC | Loaded rows only | — |

## Conversation details and groups

| Interaction | Handler | Class | Lag or note | Failure shown |
|---|---|---|---|---|
| Open details (phone) | chat-info-content.tsx → chatInfoCache | OPTIMISTIC | Paints name and people from directory summary immediately; `chatInfo` refines | Swallowed |
| Open details (desktop) | same | OPTIMISTIC | Paints name and people from the list; `chatInfo` refines (H40) | Swallowed |
| Rename group | chat-info-content.tsx:194 → R(rename) | OPTIMISTIC | Details and conversation row show new name on Save (seeding cache from directory if needed) | Name rolls back, toast |
| Add or remove participant | chat-info-content.tsx:211,440 → chat-info-optimistic.ts | OPTIMISTIC | Measured 5.6 ms vs 1,000 ms delayed server (2026-12-23); updates `chatInfoCache` immediately | Restores member list & input (16.1 ms before refusal), toast |
| Leave group | chat-info-content.tsx:254 → R(leaveGroup) | WAIT | Left waiting: irreversible Mini bridge command; closing before confirmation risks confusion | Toast |
| Delete conversation | chat-info-content.tsx:241 → R(deleteChat) | WAIT | Left waiting: irreversible destructive delete; hiding directory row would touch `use-chats.ts` (rung 5) | Toast |

## Contacts and CRM

All 16 Convex identity/CRM writes now carry `.withOptimisticUpdate(identityOptimistic.*)` in `lib/identity.ts`, patching `whoIs`, `listPeople`, `listTags`, `chatCrm`, and `listConversations` on the click (unit-tested with delayed server + refusal rollback in `lib/identity-optimistic.test.ts`).

| Interaction | Handler | Class | Failure shown |
|---|---|---|---|
| Create contact | contacts-add-panel.tsx:49 → createPerson | PARTIAL | `listPeople` + `whoIs` update at once; panel holds selection until real `personId` returns. Rolls back, toast |
| Attach address to person | contacts-add-panel.tsx:68 → addHandle | OPTIMISTIC | Rolls back `listPeople` + `whoIs`, toast |
| Airtable search | use-airtable-search.ts:40 | WAIT | Remote Airtable query. Silent |
| Import Airtable contact | use-airtable-search.ts:64 | SPINNER | Remote Airtable import. Toast |
| Edit name, nickname, organization | person-content.tsx:155 → renamePerson | OPTIMISTIC | Rolls back `whoIs`, `listPeople`, and DM row, toast |
| Add phone or email | person-content.tsx:354 → addHandle | OPTIMISTIC | Rolls back and restores typed handle input, toast |
| Make primary address | person-content.tsx:374 → setPrimaryHandle | OPTIMISTIC | Rolls back `whoIs` + `listPeople`, toast |
| Merge duplicates | contacts-merge.tsx:70 → mergePeople | OPTIMISTIC | Rolls back merged person in `listPeople` + `whoIs`, toast |
| Reject duplicate | contacts-merge.tsx:79 → markNotDuplicate | OPTIMISTIC | Rolls back `not_duplicate_of`, toast |
| Favorite, person or group | person-relationship.tsx, person-crm-section.tsx, chat-crm-section.tsx | OPTIMISTIC | Rolls back star + directory row, toast |
| Priority, person or group | person-relationship.tsx, person-crm-section.tsx, chat-crm-section.tsx | OPTIMISTIC | Rolls back priority + directory row, toast |
| Add person tag | person-relationship.tsx, person-crm-section.tsx → addTag | OPTIMISTIC | Clears input at once; rolls back tag and restores input, toast |
| Add group tag | chat-crm-section.tsx → addChatTag | OPTIMISTIC | Removed spinner; clears input at once; rolls back tag and restores input, toast |
| Add group hero tag | chat-info-content.tsx:234 → addChatTag | OPTIMISTIC | Rolls back tag chip, toast |
| Remove tag | person-relationship.tsx, person-crm-section.tsx, chat-crm-section.tsx | OPTIMISTIC | Rolls back tag chip + `listTags`, toast |
| Notes | person-relationship.tsx:156 → setNotes | OPTIMISTIC | Local editor + `whoIs` update immediately; rolls back on refusal, toast |
| Event search | crm-events-editor.tsx:31 | SPINNER | Remote Airtable event search. Toast |
| Link event | crm-events-editor.tsx:45 → linkEvent | OPTIMISTIC | Removed spinner; appends event immediately; rolls back, toast |
| Unlink event | person-relationship.tsx, person-crm-section.tsx, chat-crm-section.tsx | OPTIMISTIC | Removes event immediately; rolls back, toast |
| Contacts local search | contacts-list-pane.tsx:67 | OPTIMISTIC | — |
| Open person profile | contacts-workspace.tsx + use-person-view.ts + person-content.tsx | OPTIMISTIC | Paints from loaded `ContactListRow` immediately; live `whoIs` refines notes/identities |

## Settings, media, shell

| Interaction | Handler | Class | Failure shown |
|---|---|---|---|
| Preferences (six dropdowns) | settings-content.tsx:242 | OPTIMISTIC | Silent |
| Slack channel follow toggle | settings-content.tsx:229 | OPTIMISTIC | Rolls back switch, toast |
| Clear suggestion learning | settings-content.tsx:186 → R(clearSuggestionLearning) | WAIT | Rare maintenance action. Toast |
| Resize sidebar | sidebar-resize-handle.tsx:16 | OPTIMISTIC | Silent |
| Transcribe audio | media.tsx:60 → R(transcribe) | SPINNER | External Whisper transcription. Inline retry |
| FaceTime link | facetime-button.tsx:46 → R(createFaceTimeLink) | WAIT | External BlueBubbles FaceTime link generation. Toast |
| FaceTime call | facetime-button.tsx:34 | WAIT | OS handoff. Toast |
| Download or open URL | bubble.tsx:55 | WAIT | OS/browser handoff. None |
| Copy message or crash details | thread-view.tsx:415 | WAIT | Clipboard API. Unhandled |
| Retry image | bubble.tsx:170 | SPINNER | Media fetch. "Photo unavailable" |
| Media viewer navigation | lightbox.tsx:56 | OPTIMISTIC | — |
| Gallery and original media | chat-info-content.tsx:74, lightbox.tsx:44 | WAIT | Media fetch. Placeholder |
| Audio or video play | media.tsx:73 | WAIT | Media decode/stream. None |
| Playback rate | media.tsx:85 | OPTIMISTIC | — |
| Link preview | link-preview-card.tsx:27 | WAIT | Remote metadata fetch. Cached null |
| Reload web | release-update-banners.tsx:47 | WAIT | Full page reload. None |
| Restart shell | release-update-banners.tsx:69 | SPINNER | Process restart. "Restart failed" |
| Help and release disclosures | desktop-shell-provider.tsx:167 | OPTIMISTIC | — |
| Session token refresh | convex-token.ts:8 | WAIT | Background auth. Null |
| Release polling | deploy-reload.ts:46 | WAIT | Background polling. Silent |
