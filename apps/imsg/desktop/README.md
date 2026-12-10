# imsg desktop

Thin Tauri v2 shell. The window loads the Mini's tailnet URL; this package
does not bundle `client/dist/`. Overlay title bar, native menu (⌘N / ⌘W / ⌘F / ⌘K).

The window opens on `comma-offline://localhost/` ([reach.rs](src-tauri/src/reach.rs)), which checks
the Mini's `/api/health` on every load and redirects into the app once it answers. Until then it
says which link is down (Tailscale on this Mac, the Mini, or Comma's server) and retries every 5 seconds.

```bash
cd apps/imsg/desktop
bun install
bun run tauri dev
```

Ad-hoc local build: `bunx tauri build`. No Apple Developer account required.
