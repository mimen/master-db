# Agent chats in the conversation list

Every conversation row with an unsettled agent chat carries a chip on its preview line for what its most urgent chat wants: `Agent: asking you`, `failed`, `ready` or `working`; an open chat adds none. To review includes those conversations, and a row that is there only for its agent keeps a gray time. The Agents view, picked from the view menu, groups those people under Asking you, Failed, Ready, Working and Open, and each row there adds the chat's title and a status line. Settling a conversation settles its agent chats, and Un-settle reopens them. A conversation in To review only for its agent chats settles just those, and its Undo reopens only them. On wide layouts, opening a conversation whose agent needs you, is ready or failed opens the agent pane, as does any pick in the Agents view. On web and the desktop shell, a chat elsewhere that turns needs you, ready or failed shows a toast with Open. ⌘K lists agent chats by title and person.

## Sub-features

- `agent-chip` draws the chip in every view but Agents and adds the state to the row's spoken label ("agent is asking you", "agent failed", "agent finished", "agent working", "agent chat open").
- `agent-needs-reply` keeps a conversation with an unsettled agent chat in To review and its count, with a gray time when no reply is owed.
- `agent-lens` is the Agents view (`⌘8`; its heading's accessible name is `Agents, N`). N counts needs you, failed and ready. Rows group by attention, newest agent activity first, with the title, `· N chats` when more than one is open, a status line and the agent's own time.
- `agent-settle` carries ⌘E, the row's Settle chip and the phone swipe to the conversation's agent chats; a pending settle drops the chip in the same frame. With no reply owed (both triage flags clear), Settle calls `comma/agent:settleConversationAgents` and enqueues no bridge command, Undo calls `comma/agent:reopenConversationAgents`, and the state strip reads "Agent chat open".
- `agent-auto-open` opens the pane on wide layouts only, and never over another open pane such as Settings or chat info. Focus stays where the open put it.
- `agent-toast` toasts `<name> · agent is asking you`, `· agent finished` or `· agent failed` unless that conversation is selected and the open pane shows that chat; nothing for the first list.
- `agent-palette` adds an "Agent chats" group to ⌘K, one entry per open chat, blank or typed; picking one opens the conversation and the pane on that chat.

## How to get to it (user POV)

- Any view but Agents shows the chips. Pick Agents from the view menu (the list's title, named `View, <name>`), or press ⌘8 on desktop.
- Click a row to open it; the pane opens itself when the agent is asking, failed or ready, and for every row in the Agents view.
- ⌘E, the row's Settle chip or a phone swipe settles the conversation and its agent chats.
- ⌘K, then type a chat's title or the person's name.

## Driving it with Playwright (desk fixture)

Preconditions:

- Fixture healthy; doctor passes.
- The fixture world seeds agent chats (`AGENT_CHAT_GUIDS` in `e2e/fixture/world.ts`): Diego Santos needs you, Riley Chen ready with a draft, Taylor Morgan working, Priya Shah failed, Marcus Reed open, Leah Kim two open and two settled. Alex Rivera has none.

Steps (`drives/agent-list.ts`):

- **Chips.** In the All view (`openView(page, "All")` from `../fixtures/desk`), each of those rows' `aria-label` reads `<name>, unread, <state>, …` and shows its `Agent: …` chip; Marcus, whose chat is only open, and Alex, who has none, show no chip.
- **To review.** Open Marcus, send a reply, open Alex, then choose To review. Marcus stays with `You: …`, `viewCount(page, "To review")` is unchanged, and his age's computed color differs from Alex's persimmon one.
- **Agents view.** `viewCount(page, "Agents")` is 4. The group headers and rows read Asking you, Diego, Failed, Priya, Ready, Riley, Leah, Working, Taylor, Open, Marcus. Riley's row reads `Draft ready · You're on the list for Friday, see you there`; Leah's `Rideshare codes · 2 chats`.
- **Auto-open.** In the Agents view, clicking Taylor opens `getByTestId("agent-pane")`. In All, clicking Marcus leaves it shut and clicking Riley opens it with the composer still focused.
- **Toast.** With Alex open and the pane shut, the drive calls `comma/agent:ask` on Taylor's chat through `/__fixture/convex`; it stands in for the runner, and the scripted agent ends the turn 400 ms later. `getByText("Taylor Morgan · agent finished")` appears; its Open button opens Taylor with the pane.
- **Settings stays.** Open Alex, press `Meta+,`, then click Diego. `getByTestId("desktop-shell")` keeps `data-utility-kind="settings"` and the agent pane stays hidden.
- **Settle.** In To review, open Diego and press `Meta+e`. His row leaves; `comma/agent:chatsFor` shows his chat with a `settledAt`. In All, hover his row and choose `Un-settle Diego Santos`; he is back in To review and the chat has no `settledAt`. The client enqueued `settle` then `unsettle`.
- **Toast beside the pane.** Open Leah; the pane shows Rideshare codes. Finishing that chat through `comma/agent:ask` raises no toast; finishing Hotel block for the crew shows `Leah Kim · agent finished`.
- **Agent-only settle.** Settle Alex with `Meta+e`, ask his agent in the pane, and close it before the turn ends. In To review he is back with a gray time and the strip reads "Agent chat open". `Meta+e` takes him out and settles his chat; the toast's Undo brings him back with the chat open. `comma/queries:getConversation` still has `flags?.unresponded` unset, the client enqueued no `settle` or `unsettle`, and no `Alex Rivera · agent finished` toast appears.
- **Palette.** `Meta+k` shows an "Agent chats" header. Typing `leah` lists both Rideshare codes and Hotel block for the crew. Typing `guest` lists "Reply about the guest list"; clicking it opens Riley with the pane.
- **Phone.** At 390 by 844, the view menu opens Agents, which shows the same groups.
- **Proof.** The drive writes `01-all-light.png` through `21-palette-leah.png`, `aria-agents.txt`, `aria-palette.txt`, `aria-palette-leah.txt`, `aria-strip-agent-only.txt` and `side-effects.json`.

## Gotchas

- Rows match on their visible name; `rows.filter({ hasText })` also matches a status line that mentions the name, so assert on the row you mean.
- The All view order puts the agent conversations under "Older" because the fixture clock is pinned; the Agents view orders by agent activity instead.
- The scripted agent marks nothing seen. A chat stays Ready after its pane opens until the pane marks it seen, which is the pane's job.
- Settling Diego interrupts his waiting question, so after Un-settle his chat is open, not needs you.
