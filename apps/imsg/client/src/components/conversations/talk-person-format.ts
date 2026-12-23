import { formatAddress } from "@shared/address";

import type { OpenTalkPerson } from "@/lib/inbox-model";

/** Subtle contact label for a person-only talk row: phone and/or email, else "No conversation yet". */
export function talkPersonSubtitle(person: Pick<OpenTalkPerson, "phone" | "email">): string {
  const parts = [person.phone ? formatAddress(person.phone) : null, person.email ?? null].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : "No conversation yet";
}
