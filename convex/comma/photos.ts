import { v } from "convex/values";

import { internalMutation } from "./changeLog";
import { personForAddress } from "./personLookup";

export const setContactPhoto = internalMutation({
  args: { address: v.string(), storageId: v.id("_storage"), hash: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { address, storageId, hash }) => {
    if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error("Invalid photo SHA-256");
    const person = await personForAddress(ctx, address);
    if (!person) return false;
    if (person.photoHash === hash && person.photoStorageId) return true;
    if (!await ctx.db.system.get(storageId)) throw new Error("Photo storage file not found");
    await ctx.db.patch(person._id, {
      photoStorageId: storageId, photoHash: hash, updated_at: new Date().toISOString(),
    });
    return true;
  },
});
