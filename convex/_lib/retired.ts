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

// REAP-39 stage 1: finished one-time migrations keep their names and arg validators so stray callers fail loudly; delete stage 2 on/after 2026-12-29 if this never fires.
export function retiredByReap39(path: string): never {
  const message = `retiredByReap39: ${path}`;
  console.error(message);
  throw new Error(message);
}
