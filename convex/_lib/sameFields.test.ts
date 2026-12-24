import { describe, expect, test } from "vitest";

import { sameFields } from "./sameFields";

describe("sameFields", () => {
  test("compares primitives, nested objects, arrays, and undefined vs absent keys", () => {
    expect(sameFields({ a: 1, b: { x: 1, y: 2 }, c: [1, 2] }, { b: { y: 2, x: 1 }, c: [1, 2] })).toBe(true);
    expect(sameFields({ a: 1, b: undefined } as { a: number; b?: string }, { b: undefined })).toBe(true);
    expect(sameFields({ a: 1 } as { a: number; b?: string }, { b: undefined })).toBe(true);
    expect(sameFields({ a: 1, b: [1, 2] }, { b: [1, 3] })).toBe(false);
    expect(sameFields({ a: 1, b: [] as unknown }, { b: {} })).toBe(false);
  });

  test("compares ArrayBuffer and typed array payloads by bytes instead of enumerable keys", () => {
    const a = new Uint8Array([1, 2, 3, 4]).buffer;
    const same = new Uint8Array([1, 2, 3, 4]).buffer;
    const diff = new Uint8Array([1, 2, 3, 5]).buffer;
    const shorter = new Uint8Array([1, 2, 3]).buffer;

    expect(sameFields({ data: a }, { data: same })).toBe(true);
    expect(sameFields({ data: a }, { data: diff })).toBe(false);
    expect(sameFields({ data: a }, { data: shorter })).toBe(false);
    expect(sameFields({ data: a as unknown }, { data: {} })).toBe(false);
    expect(sameFields({ data: new Uint8Array([9, 8]) }, { data: new Uint8Array([9, 8]) })).toBe(true);
    expect(sameFields({ data: new Uint8Array([9, 8]) }, { data: new Uint8Array([9, 7]) })).toBe(false);
  });
});
