import type { QueryCtx } from "../_generated/server";
import type { CommaPlatform } from "../schema/comma/validators";

import type { AccountScope } from "./messageShape";

/** The scope of the platform's only account, for callers that name a thread by a platform id alone. */
export async function soleAccountScope(ctx: QueryCtx, platform: CommaPlatform): Promise<AccountScope> {
  const accounts = await ctx.db.query("comma_accounts")
    .withIndex("by_platform_externalId", (q) => q.eq("platform", platform)).take(2);
  return { platform, accountId: accounts.length === 1 ? accounts[0]!._id : null };
}
