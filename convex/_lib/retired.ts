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

// REAP-35 stage 1: retired Beeper functions keep their names and arg validators so stray callers fail loudly; delete stage 2 on/after 2026-12-19 if this never fires.
export function retiredByReap35(path: string): never {
  const message = `retiredByReap35: ${path}`;
  console.error(message);
  throw new Error(message);
}
