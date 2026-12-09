/** Where an agent's draft goes: a phone number or email in any format, a chat GUID, or a comma_conversations id. */
export type Target = { conversationId: string } | { chatGuid: string } | { address: string };

export function parseTarget(to: string): Target {
  if (to.includes(";")) return { chatGuid: to };
  if (/^[0-9a-z]{25,40}$/.test(to) && /[a-z]/.test(to)) return { conversationId: to };
  return { address: to };
}
