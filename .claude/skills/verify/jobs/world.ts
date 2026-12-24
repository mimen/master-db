/** Made-up chats, sent into the local database the way the Mini's bridge sends real ones. */
export const db = process.env.CONVEX_URL ?? '';
export const site = db.replace(/\d+$/, (port) => String(Number(port) + 1));
const key = process.env.CONVEX_SELF_HOSTED_ADMIN_KEY ?? '';
if (!/^http:\/\/127\.0\.0\.1:/.test(db)) throw new Error('this only runs on the local database that proof starts');

export const milad = { subject: 'agent', issuer: 'proof', email: 'milad@afternoonumbrellafriends.com' };
/** One call to a database function, as Milad, answered as the real one answers it. */
export const ask = (kind: 'query' | 'mutation' | 'function', path: string, args: object, as: object | null = milad): Promise<Response> =>
  fetch(`${db}/api/${kind}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Convex ${key}${as ? `:${btoa(JSON.stringify(as))}` : ''}` },
    body: JSON.stringify({ path, args, format: 'json' }),
  });
export const value = async <T = unknown>(kind: 'query' | 'mutation' | 'function', path: string, args: object, as?: object | null): Promise<T> => {
  const said = (await (await ask(kind, path, args, as)).json()) as { status: string; value?: T; errorMessage?: string };
  if (said.status !== 'success') throw new Error(`${path}: ${said.errorMessage?.slice(0, 300)}`);
  return said.value as T;
};
export const post = async (path: string, body: object, secret = 'made-up-bridge-secret'): Promise<unknown> => {
  const answer = await fetch(site + path, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${secret}` }, body: JSON.stringify(body) });
  const said = await answer.text();
  if (!answer.ok) throw new Error(`${path} answered ${answer.status}: ${said.slice(0, 300)}`);
  return JSON.parse(said);
};

const at = Date.parse('2026-12-20T18:00:00Z');
const last = (guid: string, text: string, isFromMe: boolean, minutes: number): object =>
  ({ guid, text, dateCreated: at + minutes * 60_000, isFromMe, senderName: null, hasAttachments: false });
const chat = (guid: string, name: string, people: string[], lastMessage: object, minutes: number): object => ({
  conversationKey: people.length > 1 ? 'g:proof-crew' : `dm:${people[0]}`, chats: [{ chatGuid: guid, lastMessageAt: at + minutes * 60_000 }], displayName: name,
  isGroup: people.length > 1, participants: people.map((address) => ({ address, name: null })), isSpam: false, hasGroupPhoto: false, lastMessage, lastMessageAt: at + minutes * 60_000,
});
/** A person who is waiting for an answer, one who has it, a group, and a shop nobody answers. */
export const chats = [
  chat('iMessage;-;+16195550101', 'Alex Rivera', ['+16195550101'], last('p1', 'What time should I come?', false, 3), 3),
  chat('iMessage;-;+16195550102', 'Sam Okafor', ['+16195550102'], last('p2', 'See you there', true, 2), 2),
  chat('iMessage;+;proof-crew', 'Launch Crew', ['+16195550103', '+16195550104'], last('p3', 'I have the keys', false, 1), 1),
  chat('SMS;-;22395', '22395', ['22395'], last('p4', 'Your code is 000000', false, 0), 0),
];
export const sendChats = (): Promise<unknown> => post('/comma/ingest/conversations', { conversations: chats });
