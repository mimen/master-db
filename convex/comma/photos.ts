import { v } from "convex/values";

import type { MutationCtx } from "../_generated/server";

import { internalMutation } from "./changeLog";
import { normalizedAddress, personForAddress } from "./personLookup";

/** Whether the address-book cards of two people carry this address: a photo filed under it could be either's. */
async function sharedByTwo(ctx: MutationCtx, address: string): Promise<boolean> {
  const rows = await ctx.db.query("identities").withIndex("by_normalized", (q) => q.eq("normalized", normalizedAddress(address))).collect();
  const owners = new Set(rows.flatMap((row) => (row.source === "apple_contact" && !row.withdrawn_at && row.person_id ? [row.person_id] : [])));
  if (owners.size < 2) return false;
  const people = await Promise.all([...owners].map((id) => ctx.db.get(id)));
  return people.filter((person) => person && !person.merged_into).length > 1;
}

export const setContactPhoto = internalMutation({
  args: { address: v.string(), storageId: v.id("_storage"), hash: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { address, storageId, hash }) => {
    if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error("Invalid photo SHA-256");
    const person = await personForAddress(ctx, address);
    if (!person || (await sharedByTwo(ctx, address))) return false;
    if (person.photoHash === hash && person.photoStorageId) return true;
    if (!await ctx.db.system.get(storageId)) throw new Error("Photo storage file not found");
    await ctx.db.patch(person._id, {
      photoStorageId: storageId, photoHash: hash, updated_at: new Date().toISOString(),
    });
    return true;
  },
});
