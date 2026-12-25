/**
 * The other programs that read Comma's conversation list, run for real against this version of it:
 * hub's iMessage collector and the watcher that wakes the Messages bot. Each repo is taken as it was
 * on the day of the version being checked.
 */
import { existsSync, mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { ask, chats, sendChats, value } from './world';

const HOME = '/Users/mimen';
const day = process.env.AS_OF || new Date().toISOString();
const fail = (line: string): never => { console.log(line); process.exit(1); };
/** Something this check needs is missing. That says nothing about Comma, so it is not a failure. */
const cannot = (why: string): never => { console.log(`CAN'T CHECK: ${why}`); process.exit(3); };
const git = (repo: string, args: string[]): Bun.SyncSubprocess<'pipe', 'pipe'> => Bun.spawnSync(['git', '-C', repo, ...args], { stdout: 'pipe', stderr: 'pipe' });

/** A copy of some folders of another repo, as they were that day. */
const copyOf = (repo: string, folders: string[], name: string): string => {
  const dir = join(process.env.WORK ?? '/nowhere', name);
  if (existsSync(dir)) return dir;
  const ref = git(repo, ['rev-list', '-1', '--first-parent', `--before=${day}`, git(repo, ['rev-parse', '--verify', '-q', 'origin/main']).exitCode === 0 ? 'origin/main' : 'HEAD']).stdout.toString().trim();
  const tar = git(repo, ['archive', ref, ...folders]);
  if (!ref || tar.exitCode !== 0) return cannot(`couldn't copy ${name}: ${tar.stderr.toString().slice(0, 200)}`);
  mkdirSync(dir, { recursive: true });
  if (Bun.spawnSync(['tar', '-xf', '-', '-C', dir], { stdin: tar.stdout }).exitCode !== 0) return cannot(`couldn't unpack ${name}`);
  if (existsSync(join(repo, 'node_modules'))) symlinkSync(join(repo, 'node_modules'), join(dir, 'node_modules'));
  return dir;
};

await sendChats();
const listed = (await value<{ page: unknown[] }>('query', 'comma/queries:listConversations', { paginationOpts: { numItems: 50, cursor: null } })).page.length;
if (listed !== chats.length) fail(`Comma lists ${listed} of the ${chats.length} made-up chats`);

// Stands where the Mini's sign-in is. Every question goes on to the real functions, and their answer comes back untouched.
const front = Bun.serve({
  port: 0, hostname: '127.0.0.1',
  async fetch(request) {
    if (new URL(request.url).pathname === '/api/convex-token') return Response.json({ token: 'made-up' });
    const { path, args } = (await request.json()) as { path: string; args: object };
    return ask('query', path, args);
  },
});
const url = `http://127.0.0.1:${front.port}`;

const hub = copyOf(`${HOME}/Programming/Repos/hub`, ['collectors', 'lib', 'package.json', 'tsconfig.json'], 'hub');
await Bun.write(join(hub, 'proof-read.ts'), `
import { Effect } from 'effect';
import { FetchHttpClient } from 'effect/http';
import { connect } from './collectors/imessage/comma.ts';
const rows = await Effect.runPromise(Effect.gen(function* () { return yield* (yield* connect).conversations(); }).pipe(Effect.provide(FetchHttpClient.layer)));
console.log(rows.length);
`);
const read = Bun.spawn(['bun', '--no-env-file', 'proof-read.ts'], { cwd: hub, env: { ...process.env, IMSG_BASE: url, COMMA_CONVEX_URL: url }, stdout: 'pipe', stderr: 'pipe' });
const [said, wrong] = await Promise.all([new Response(read.stdout).text(), new Response(read.stderr).text(), read.exited]);
if (said.trim() !== String(chats.length)) fail(`hub's iMessage collector can't read this list: ${(wrong || said).replace(/\s+/g, ' ').slice(0, 260)}`);

const config = copyOf(`${HOME}/Documents/milad-vault/ClaudeConfig`, ['modes/infra/scripts/umbrellabot', 'profile'], 'config');
const { watchComma } = (await import(join(config, 'modes/infra/scripts/umbrellabot/messages-wake.ts'))) as { watchComma: (woke: (ids: string[]) => void, skip: Set<string>, f: typeof fetch) => () => Promise<void> };
const { commaInbound } = (await import(join(config, 'modes/infra/scripts/umbrellabot/messages-wake.ts'))) as { commaInbound: (row: never, skip: Set<string>) => boolean };
const page = (await (await ask('query', 'comma/queries:listConversations', { paginationOpts: { numItems: 50, cursor: null } })).json()).value.page as { displayName: string }[];
const wakes = page.filter((row) => commaInbound(row as never, new Set())).map((row) => row.displayName).sort();
if (wakes.join() !== '(619) 555-0101,Launch Crew') fail(`the Messages bot would be woken by ${wakes.join(', ') || 'nobody'}, not by the two chats with something new`);
await watchComma(() => {}, new Set(), ((input: string, init?: RequestInit) => fetch(input.includes('convex-token') ? `${url}/api/convex-token` : `${url}/api/query`, init)) as typeof fetch)();
front.stop(true);
console.log(`hub read ${chats.length} chats, and the Messages bot would wake for the right ${wakes.length}`);
