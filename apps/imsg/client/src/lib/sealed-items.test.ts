import { expect, test } from "bun:test";

import { sealedItems } from "./sealed-items";

const memory = (initial: Record<string, string> = {}) => {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: async (name: string) => data.get(name) ?? null,
    setItem: async (name: string, value: string) => { data.set(name, value); },
    removeItem: async (name: string) => { data.delete(name); },
  };
};

test("a login an earlier version left readable is moved once and removed", async () => {
  const [plain, sealed] = [memory({ session: "login" }), memory()];
  const items = sealedItems(plain, async () => sealed);
  expect(await items.getItem("session")).toBe("login");
  expect(plain.data.size).toBe(0);
  expect(sealed.data.get("session")).toBe("login");
  expect(await items.getItem("session")).toBe("login");
});

test("a newer sealed login wins over a readable leftover", async () => {
  const [plain, sealed] = [memory({ session: "old" }), memory({ session: "new" })];
  expect(await sealedItems(plain, async () => sealed).getItem("session")).toBe("new");
  expect(plain.data.size).toBe(0);
});

test("nothing is ever written where it can be read", async () => {
  const [plain, sealed] = [memory(), memory()];
  const items = sealedItems(plain, async () => sealed);
  await items.setItem("session", "login");
  expect(plain.data.size).toBe(0);
  const refused = sealedItems(plain, async () => { throw new Error("no storage"); });
  await expect(refused.setItem("session", "login")).rejects.toThrow("no storage");
  expect(plain.data.size).toBe(0);
});
