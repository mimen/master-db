import { lookup } from "node:dns/promises";
import * as http from "node:http";
import * as https from "node:https";
import { isIP } from "node:net";
import { Readable } from "node:stream";

import { isPublicPreviewHost, parsePublicPreviewUrl } from "./link-preview";

/**
 * Fetching a URL someone else chose, without reaching a private address: check each hop with allowedUrl, then fetch it
 * with pinnedFetch at the address that was checked. Convex's link preview runs this on Node and the agent on Bun.
 * Never import it from the client.
 */

export const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);
const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

export interface PublicFetchDependencies {
  fetch: (url: string, init: RequestInit, address?: string) => Promise<Response>;
  resolve: (hostname: string) => Promise<string[]>;
}

/**
 * Fetches `rawUrl` over a socket pinned to the already-validated IP `address` while keeping the URL's
 * hostname in the Host header and TLS SNI, eliminating DNS-rebinding TOCTOU between validation and connect.
 */
export function pinnedFetch(rawUrl: string, init: RequestInit, address?: string): Promise<Response> {
  if (!address) return fetch(rawUrl, init);
  const family = isIP(address);
  if (family !== 4 && family !== 6) return Promise.reject(new Error(`Invalid pinned IP: ${address}`));
  const url = new URL(rawUrl);
  const isHttps = url.protocol === "https:";
  const pinnedLookup: NonNullable<http.RequestOptions["lookup"]> = (_host, options, callback) => {
    if (typeof options === "object" && options?.all) {
      callback(null, [{ address, family }]);
      return;
    }
    callback(null, address, family);
  };
  const headers: Record<string, string> = {};
  if (init.headers) {
    new Headers(init.headers).forEach((value, key) => { headers[key] = value; });
  }
  return new Promise<Response>((resolve, reject) => {
    const req = (isHttps ? https : http).request(
      url,
      {
        method: init.method ?? "GET",
        headers,
        signal: init.signal ?? undefined,
        lookup: pinnedLookup,
        ...(isHttps ? { servername: url.hostname.replace(/^\[|\]$/g, "") } : {}),
      },
      (res) => {
        const status = res.statusCode ?? 502;
        const responseHeaders = new Headers();
        for (const [key, value] of Object.entries(res.headers)) {
          if (value === undefined) continue;
          if (Array.isArray(value)) {
            for (const entry of value) responseHeaders.append(key, entry);
          } else {
            responseHeaders.set(key, value);
          }
        }
        const body = NULL_BODY_STATUSES.has(status) ? null : (Readable.toWeb(res) as unknown as ReadableStream);
        if (body === null) res.resume();
        resolve(new Response(body, { status, headers: responseHeaders }));
      },
    );
    req.on("error", reject);
    req.end();
  });
}

/** The URL and the address to fetch it at, or null unless its host and every address it resolves to are public. */
export async function allowedUrl(rawUrl: string, resolve: PublicFetchDependencies["resolve"]): Promise<{ url: URL; address: string } | null> {
  const url = parsePublicPreviewUrl(rawUrl);
  if (!url) return null;
  const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
  const addresses = isIP(host) ? [host] : await resolve(host);
  return addresses.length > 0 && addresses.every((address) => isIP(address) && isPublicPreviewHost(address))
    ? { url, address: addresses[0]! }
    : null;
}

export const publicFetch: PublicFetchDependencies = {
  fetch: pinnedFetch,
  // IPv4 first: a pinned fetch has one address to try, and not every network reaches IPv6.
  resolve: async (hostname) => (await lookup(hostname, { all: true })).map(({ address }) => address).sort((a, b) => isIP(a) - isIP(b)),
};
