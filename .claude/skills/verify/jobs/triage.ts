/** Settling a chat, automated senders (short codes and RCS agents with service suffix), and 5-digit-prefix emails. */
import { post, sendChats, value } from './world';

const at = Date.parse('2026-12-20T18:05:00Z');
const extra = [
  {
    conversationKey: 'dm:shop_bot@rbm.goog(smsfp)',
    chats: [{ chatGuid: 'RCS;-;shop_bot@rbm.goog(smsfp)', lastMessageAt: at }],
    displayName: 'Shop Alerts',
    isGroup: false,
    participants: [{ address: 'shop_bot@rbm.goog(smsfp)', name: null }],
    isSpam: false,
    hasGroupPhoto: false,
    lastMessage: { guid: 'p5', text: 'Your order shipped', dateCreated: at, isFromMe: false, senderName: null, hasAttachments: false },
    lastMessageAt: at,
  },
  {
    conversationKey: 'dm:90210fan@icloud.com',
    chats: [{ chatGuid: 'iMessage;-;90210fan@icloud.com', lastMessageAt: at + 60_000 }],
    displayName: '90210fan@icloud.com',
    isGroup: false,
    participants: [{ address: '90210fan@icloud.com', name: null }],
    isSpam: false,
    hasGroupPhoto: false,
    lastMessage: { guid: 'p6', text: 'Are you free Friday?', dateCreated: at + 60_000, isFromMe: false, senderName: null, hasAttachments: false },
    lastMessageAt: at + 60_000,
  },
];

await sendChats();
await post('/comma/ingest/conversations', { conversations: extra });
const list = async (): Promise<{ _id: string; displayName: string; flags?: { unresponded?: boolean } }[]> => (await value<{ page: { _id: string; displayName: string; flags?: { unresponded?: boolean } }[] }>('query', 'comma/queries:listConversations', { paginationOpts: { numItems: 50, cursor: null } })).page;
const owed = async (): Promise<string> => (await list()).filter((c) => c.flags?.unresponded).map((c) => c.displayName).sort().join();
const stop = (line: string): never => { console.log(line); process.exit(1); };
const alex = (await list()).find((c) => c.displayName === '(619) 555-0101') ?? stop('the person who wrote is not in the list');
await value('mutation', 'comma/triage:unsettle', { conversationId: alex._id }).catch(() => undefined);
const wantBefore = '(619) 555-0101,90210fan@icloud.com,Launch Crew';
if ((await owed()) !== wantBefore) stop(`waiting for an answer: ${await owed()}, not ${wantBefore}`);
await value('mutation', 'comma/triage:settle', { conversationId: alex._id });
const wantAfter = '90210fan@icloud.com,Launch Crew';
if ((await owed()) !== wantAfter) stop(`after settling Alex Rivera, these still wait: ${await owed()}`);
console.log('settling takes a chat off the list, automated senders stay off, and 5-digit emails stay on');
