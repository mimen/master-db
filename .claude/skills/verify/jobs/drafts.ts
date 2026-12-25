/**
 * A draft an agent leaves in Comma has to be one that can be sent. Uploads made-up files, places a draft in an
 * iMessage chat and a Slack DM through the routes T3 Code uses, then presses Send the way the card does.
 * Refusing the draft is honest. Taking it and then refusing the send is the fault.
 */
import { post, sendChats, site, value } from './world';

const secret = 'made-up-t3-secret';
const run = Date.now();
await sendChats();
const chats = (await value<{ page: { _id: string; displayName: string }[] }>('query', 'comma/queries:listConversations', { paginationOpts: { numItems: 50, cursor: null } })).page;
const alex = chats.find((c) => c.displayName === '(619) 555-0101')?._id;

const accountId = await value<string>('function', 'comma/slackAuth:connect', { externalId: 'T0PROOF', label: 'Lantern shop', selfHandle: 'slack:U0ME', credentials: { keyVersion: 1, iv: 'bWFkZS11cA', ciphertext: 'bWFkZS11cA' } }, null);
const said = '1797800000.000100';
await value('function', 'comma/slackSync:ingestBatch', {
  accountId, users: [{ id: 'U0SAM', name: 'Sam Okafor' }],
  conversations: [{ ref: { type: 'im', channel: 'D0SAM' }, members: ['U0SAM', 'U0ME'], messages: [{ user: 'U0SAM', ts: said, text: 'Can you send the poster?' }] }],
}, null);
const slack = (await value<{ page: { _id: string; platform?: string }[] }>('query', 'comma/queries:listConversations', { paginationOpts: { numItems: 50, cursor: null } })).page.find((c) => c.platform === 'slack')?._id;
if (!alex || !slack) throw new Error(`the made-up chats didn't arrive (${alex ? '' : 'iMessage '}${slack ? '' : 'Slack'})`);

const file = async (filename: string, mimeType: string): Promise<object> => {
  const { uploadUrl } = (await post('/comma/t3-drafts/upload-url', {}, secret)) as { uploadUrl: string };
  const stored = await fetch(uploadUrl, { method: 'POST', headers: { 'content-type': mimeType }, body: `made up ${filename}` });
  return { storageId: ((await stored.json()) as { storageId: string }).storageId, filename, mimeType };
};
/** 422 is Comma saying no. Anything else that isn't 200 is a fault in this check or in Comma. */
const card = async (route: string, body: object): Promise<{ no?: string; said: Record<string, unknown> }> => {
  const answer = await fetch(`${site}/comma/t3-drafts/${route}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${secret}` }, body: JSON.stringify(body) });
  const words = (await answer.json()) as Record<string, unknown>;
  if (answer.status === 422) return { no: String(words['error']), said: words };
  if (!answer.ok) throw new Error(`${route} answered ${answer.status}: ${JSON.stringify(words).slice(0, 300)}`);
  return { said: words };
};

let taken = 0;
const wrong: string[] = [];
for (const [where, to] of [['iMessage', alex], ['Slack', slack]] as const) {
  for (const names of [[], ['poster.png'], ['poster.png', 'logos.zip']]) {
    const what = `${where}, ${names.length || 'no'} file${names.length === 1 ? '' : 's'}`;
    const attachments = await Promise.all(names.map((name) => file(name, name.endsWith('png') ? 'image/png' : 'application/zip')));
    const draft = await card('prepare', { to, text: 'Here you go', attachments, force: true });
    if (draft.no) { console.log(`${what}: refused before it became a card (${draft.no})`); continue; }
    taken += 1;
    const sent = await card('send', { conversationId: draft.said['conversationId'], draftId: draft.said['draftId'], text: 'Here you go', baseUpdatedAt: draft.said['updatedAt'], clientKey: `proof-${run}-${taken}` });
    if (sent.no || sent.said['status'] !== 'queued') wrong.push(`${what}: Comma took the draft and showed a Send button, then refused to send it (${sent.no ?? sent.said['status']})`);
    else console.log(`${what}: taken and sent`);
  }
}
if (wrong.length) { console.log(wrong.join('\n')); process.exit(1); }
if (!taken) throw new Error('no draft was taken at all, so nothing was sent');
console.log('every draft Comma takes can be sent');
