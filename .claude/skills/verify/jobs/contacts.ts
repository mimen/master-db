/** Apple Contacts arriving from the Mini: two people, one with an extension on the number. Checks both ingest and matchKey. */
import { join } from 'node:path';
import { post, sendChats, value } from './world';

const { HANDLES } = (await import(join(process.cwd(), 'apps/imsg/shared/address.ts'))) as {
  HANDLES: { phone: { matchKey(address: string): string } };
};
const plain = HANDLES.phone.matchKey('+16195550101');
const withExt = HANDLES.phone.matchKey('(619) 555-0101 ext. 2');
if (withExt !== plain) {
  console.log(`matchKey kept the extension: "(619) 555-0101 ext. 2" became "${withExt}" instead of "${plain}"`);
  process.exit(1);
}

const card = (id: string, first: string, last: string, phone: string): object => ({ display_name: `${first} ${last}`, first_name: first, last_name: last, source_contact_id: `${id}:ABPerson`, phones: [phone], emails: [] });
await sendChats();
await post('/identity/ingest-contacts', { source: 'apple_contact', contacts: [card('A1', 'Alex', 'Rivera', '(619) 555-0101 ext. 2'), card('A2', 'Sam', 'Okafor', '619-555-0102')] }, 'made-up-contacts-secret');
const { page } = await value<{ page: { displayName: string; participants: { address: string }[] }[] }>('query', 'comma/queries:listConversations', { paginationOpts: { numItems: 50, cursor: null } });
const names = page.filter((c) => c.participants.length === 1 && /555010[12]$/.test(c.participants[0]?.address ?? '')).map((c) => c.displayName).sort();
if (names.join() !== 'Alex Rivera,Sam Okafor') { console.log(`the two chats are called ${names.join(' and ')}, not Alex Rivera and Sam Okafor`); process.exit(1); }
console.log('both chats carry the name from Contacts, and matchKey drops extensions');
