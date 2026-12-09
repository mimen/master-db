// REAP-13 stage 1: retired functions keep their names so a stray caller fails loudly and shows in usage.
export function retired(): never {
  throw new Error("Retired by REAP-13 on 2026-12-09; delete after 2026-12-16 if this never fires");
}
