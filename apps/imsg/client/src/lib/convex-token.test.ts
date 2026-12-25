import { expect, test } from "bun:test";
import { takeBootToken } from "./boot-handoff";
import { fetchAccessToken } from "./convex-token";

for (const forceRefreshToken of [false, true]) {
  test(`fetches the Mini session token, forced=${forceRefreshToken}`, async () => {
    const urls: string[] = [];
    const named: boolean[] = [];
    const fetcher = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
      urls.push(String(input));
      named.push(new Headers(init?.headers).has("X-Comma-Client"));
      return Response.json({ token: "access-token" });
    }, { preconnect: fetch.preconnect });
    expect(await fetchAccessToken("http://localhost:8399", { forceRefreshToken }, fetcher)).toBe("access-token");
    expect(urls).toEqual([`http://localhost:8399/api/convex-token${forceRefreshToken ? "?refresh=1" : ""}`]);
    // The Mini refuses a request that doesn't say it is Comma's, and the iPhone sends no Sec-Fetch-Site.
    expect(named).toEqual([true]);
  });
}

for (const response of [
  () => Response.json({ error: "unavailable" }, { status: 503 }),
  () => Response.json({ token: 7 }),
  () => Response.json(null),
  () => new Response("not json"),
  () => { throw new Error("offline"); },
]) {
  test("token failure returns null without exposing an error or credentials", async () => {
    let calls = 0;
    const fetcher = Object.assign(async () => { calls++; return response(); }, { preconnect: fetch.preconnect });
    expect(await fetchAccessToken("", { forceRefreshToken: false }, fetcher, async () => {})).toBeNull();
    expect(calls).toBe(5);
  });
}

test("a Mini blip is retried instead of signing the client out", async () => {
  const replies = [503, 503, 200];
  const waits: number[] = [];
  const fetcher = Object.assign(async () => {
    const status = replies.shift()!;
    return status === 200 ? Response.json({ token: "access-token" }) : Response.json({ error: "unavailable" }, { status });
  }, { preconnect: fetch.preconnect });
  expect(await fetchAccessToken("", { forceRefreshToken: false }, fetcher, async (ms) => { waits.push(ms); })).toBe("access-token");
  expect(waits).toEqual([250, 750]);
});

function countingFetcher() {
  const urls: string[] = [];
  const fetcher = Object.assign(async (input: RequestInfo | URL) => {
    urls.push(String(input));
    return Response.json({ token: "fresh-token" });
  }, { preconnect: fetch.preconnect });
  return { urls, fetcher };
}

test("the boot request answers the first token call and is consumed once", async () => {
  const boot = { token: Promise.resolve(Response.json({ token: "boot-token" })) };
  const { urls, fetcher } = countingFetcher();
  const take = () => takeBootToken(boot);
  expect(await fetchAccessToken("", { forceRefreshToken: false }, fetcher, async () => {}, take)).toBe("boot-token");
  expect(urls).toEqual([]);
  expect(await fetchAccessToken("", { forceRefreshToken: false }, fetcher, async () => {}, take)).toBe("fresh-token");
  expect(urls).toEqual(["/api/convex-token"]);
});

test("a forced refresh never uses the boot request", async () => {
  const boot = { token: Promise.resolve(Response.json({ token: "boot-token" })) };
  const { urls, fetcher } = countingFetcher();
  expect(await fetchAccessToken("", { forceRefreshToken: true }, fetcher, async () => {}, () => takeBootToken(boot)))
    .toBe("fresh-token");
  expect(urls).toEqual(["/api/convex-token?refresh=1"]);
});

for (const failed of [
  () => Promise.resolve(Response.json({ error: "unavailable" }, { status: 503 })),
  () => Promise.reject(new Error("offline")),
]) {
  test("a failed boot request falls back to the retried fetch", async () => {
    const replies = [503, 200];
    const waits: number[] = [];
    const fetcher = Object.assign(async () => {
      const status = replies.shift()!;
      return status === 200 ? Response.json({ token: "late-token" }) : Response.json({}, { status });
    }, { preconnect: fetch.preconnect });
    expect(await fetchAccessToken("", { forceRefreshToken: false }, fetcher, async (ms) => { waits.push(ms); }, failed))
      .toBe("late-token");
    expect(waits).toEqual([250]);
  });
}

test("when the Mini is down, the device's own session keeps Convex signed in", async () => {
  let minted = 0;
  const own = { renew: async () => "own-token", keepFresh: async () => { minted++; } };
  const down = Object.assign(async () => { throw new Error("offline"); }, { preconnect: fetch.preconnect });
  expect(await fetchAccessToken("", { forceRefreshToken: false }, down, async () => {}, () => undefined, own)).toBe("own-token");
  expect(minted).toBe(0);

  const up = Object.assign(async () => Response.json({ token: "mini-token" }), { preconnect: fetch.preconnect });
  expect(await fetchAccessToken("", { forceRefreshToken: false }, up, async () => {}, () => undefined, own)).toBe("mini-token");
  expect(minted).toBe(1);
});

test("a Mini that hangs doesn't hold up a device with its own session", async () => {
  const own = { renew: async () => "own-token", keepFresh: async () => {} };
  const hanging = Object.assign(() => new Promise<Response>(() => {}), { preconnect: fetch.preconnect });
  const start = performance.now();
  expect(await fetchAccessToken("", { forceRefreshToken: true }, hanging, async () => {}, () => undefined, own)).toBe("own-token");
  expect(performance.now() - start).toBeLessThan(2000);
});

test("a hanging boot token request does not hold up a device with its own session", async () => {
  const own = { renew: async () => "own-token", keepFresh: async () => {} };
  const hanging = new Promise<Response>(() => {});
  const { urls, fetcher } = countingFetcher();
  const start = performance.now();
  expect(await fetchAccessToken("", { forceRefreshToken: false }, fetcher, async () => {}, () => hanging, own)).toBe("own-token");
  expect(performance.now() - start).toBeLessThan(2000);
  expect(urls).toEqual([]);
});

test("a slow Mini's answer still counts when the device has no session of its own", async () => {
  const slow = Object.assign(async () => {
    await new Promise((resolve) => setTimeout(resolve, 1200));
    return Response.json({ token: "late-token" });
  }, { preconnect: fetch.preconnect });
  const waits: number[] = [];
  expect(await fetchAccessToken("", { forceRefreshToken: true }, slow, async (ms) => { waits.push(ms); }, () => undefined)).toBe("late-token");
  expect(waits).toEqual([]);
});
