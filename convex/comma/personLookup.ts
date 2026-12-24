import { normalizeHandle, stripServiceSuffix } from "../../apps/imsg/shared/address";
import type { Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";

/** The `identities.normalized` an address looks up, by its handle kind; an address with no key looks up as written. */
export function normalizedAddress(address: string) {
  return normalizeHandle(address) || stripServiceSuffix(address);
}

export function personForAddress(ctx: Pick<QueryCtx, "db">, address: string) {
  return personForNormalized(ctx, normalizedAddress(address));
}

export async function personForNormalized(
  ctx: Pick<QueryCtx, "db">,
  normalized: string,
  getPerson = (id: Id<"people">) => ctx.db.get(id),
) {
  const linked = () => ctx.db.query("identities")
    .withIndex("by_normalized", (q) => q.eq("normalized", normalized))
    .filter((q) => q.neq(q.field("person_id"), undefined));
  const live = async (personId: Id<"people"> | undefined) => {
    const person = personId ? await getPerson(personId) : null;
    return person && !person.merged_into ? person : null;
  };
  // A handle has an identity per source; the first linked one almost always names the person, so only a merged or
  // missing person there pays for reading the rest.
  const first = await linked().first();
  if (!first) return null;
  const person = await live(first.person_id);
  if (person) return person;
  for (const identity of (await linked().collect()).slice(1)) {
    const next = await live(identity.person_id);
    if (next) return next;
  }
  return null;
}
