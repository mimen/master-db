// REAP-13 stage 1: retired functions keep their names so a stray caller fails loudly and shows in usage.
export function retired(): never {
  throw new Error("Retired by REAP-13 on 2026-12-09; delete after 2026-12-16 if this never fires");
}

// REAP-22 stage 1: retired functions keep their names and arg validators so app/ compiles and stray callers fail loudly.
export function retiredByReap22(path: string): never {
  const message = `retiredByReap22: ${path}`;
  console.error(message);
  throw new Error(message);
}
