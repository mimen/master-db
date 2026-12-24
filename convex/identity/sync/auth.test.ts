import { afterEach, describe, expect, test } from "vitest";

import { checkContactsIngestAuth } from "./auth";

const originalSecret = process.env.APPLE_CONTACTS_INGEST_SECRET;

afterEach(() => {
  if (originalSecret === undefined) delete process.env.APPLE_CONTACTS_INGEST_SECRET;
  else process.env.APPLE_CONTACTS_INGEST_SECRET = originalSecret;
});

describe("checkContactsIngestAuth", () => {
  test("accepts matching bearer secret and rejects missing, wrong, or unconfigured secrets", () => {
    delete process.env.APPLE_CONTACTS_INGEST_SECRET;
    expect(checkContactsIngestAuth(new Request("https://example.com"))?.status).toBe(500);

    process.env.APPLE_CONTACTS_INGEST_SECRET = "top-secret-token";
    expect(checkContactsIngestAuth(new Request("https://example.com"))?.status).toBe(401);
    expect(checkContactsIngestAuth(new Request("https://example.com", { headers: { authorization: "Bearer wrong" } }))?.status).toBe(401);
    expect(checkContactsIngestAuth(new Request("https://example.com", { headers: { authorization: "Bearer top-secret-token" } }))).toBeNull();
  });
});
