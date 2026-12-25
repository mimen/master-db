import { afterAll, describe, expect, test } from "bun:test";
import { pinnedFetch } from "./public-fetch";

// linkPreview.test.ts runs the same fetch on Node, for Convex. This is the Mini's runtime.
describe("pinnedFetch on Bun", () => {
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch: (request) => {
      const { pathname } = new URL(request.url);
      if (pathname === "/moved") return new Response(null, { status: 302, headers: { location: "/elsewhere" } });
      if (pathname === "/slow") return new Response(new ReadableStream({ start: (controller) => controller.enqueue(new Uint8Array(1024)) }));
      if (pathname === "/large") return new Response(new Uint8Array(3 * 1024 * 1024).fill(7));
      return Response.json({ host: request.headers.get("host"), agent: request.headers.get("user-agent") });
    },
  });
  afterAll(() => server.stop(true));
  const at = (path: string) => `http://unresolvable.example.invalid:${server.port}${path}`;

  test("connects to the given address, whatever the name resolves to, and keeps the name as Host", async () => {
    const response = await pinnedFetch(at("/"), { headers: { "User-Agent": "Comma" } }, "127.0.0.1");
    expect(await response.json()).toEqual({ host: `unresolvable.example.invalid:${server.port}`, agent: "Comma" });
  });

  test("hands back a redirect instead of following it", async () => {
    const response = await pinnedFetch(at("/moved"), { redirect: "manual" }, "127.0.0.1");
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/elsewhere");
  });

  test("streams a large body whole", async () => {
    const bytes = new Uint8Array(await (await pinnedFetch(at("/large"), {}, "127.0.0.1")).arrayBuffer());
    expect(bytes.byteLength).toBe(3 * 1024 * 1024);
    expect(bytes.every((byte) => byte === 7)).toBe(true);
  });

  test("its signal ends a body that stalls", async () => {
    const response = await pinnedFetch(at("/slow"), { signal: AbortSignal.timeout(100) }, "127.0.0.1");
    await expect(response.arrayBuffer()).rejects.toThrow();
  });
});
