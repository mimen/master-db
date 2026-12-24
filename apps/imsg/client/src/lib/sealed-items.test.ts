import { expect, test } from "bun:test";

import { sealedItems } from "./sealed-items";

const memory = (initial: Record<string, string> = {}) => {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: async (name: string) => data.get(name) ?? null,
    setItem: async (name: string, value: string) => { data.set(name, value); },
    removeItem: async (name: string) => { data.delete(name); },
    getAllKeys: async () => [...data.keys()],
  };
};

const KEY = new Uint8Array(32);
const withKey = (plain: ReturnType<typeof memory>, sealed: ReturnType<typeof memory>) => sealedItems(plain, async () => KEY, async () => sealed);

test("under the Mac shell, a login an earlier version left readable is moved once and removed", async () => {
  const [plain, sealed] = [memory({ session: "login" }), memory()];
  const items = withKey(plain, sealed);
  expect(await items.getItem("session")).toBe("login");
  expect(plain.data.size).toBe(0);
  expect(sealed.data.get("session")).toBe("login");
  expect(await items.getItem("session")).toBe("login");
});

test("a newer sealed login wins over a readable leftover", async () => {
  const [plain, sealed] = [memory({ session: "old" }), memory({ session: "new" })];
  expect(await withKey(plain, sealed).getItem("session")).toBe("new");
  expect(plain.data.size).toBe(0);
});

test("under the shell nothing is ever written where it can be read, even if sealing fails", async () => {
  const [plain, sealed] = [memory(), memory()];
  await withKey(plain, sealed).setItem("session", "login");
  expect([plain.data.size, sealed.data.get("session")]).toEqual([0, "login"]);
  const refused = sealedItems(plain, async () => KEY, async () => { throw new Error("no storage"); });
  await expect(refused.setItem("session", "login")).rejects.toThrow("no storage");
  expect(plain.data.size).toBe(0);
});

test("without a shell key (browser or older shell), private items stay in memory and never write to plaintext storage", async () => {
  const plain = memory({ session: "login" });
  const items = sealedItems(plain, async () => "none");
  expect(await items.getItem("session")).toBeNull();
  await items.setItem("session", "renewed");
  expect(await items.getItem("session")).toBe("renewed");
  expect([...plain.data]).toEqual([["session", "login"]]);
});

test("while the keychain won't answer, the stored login is left alone and nothing new is written", async () => {
  const plain = memory({ session: "login" });
  const items = sealedItems(plain, async () => "failed");
  expect(await items.getItem("session")).toBeNull();
  await items.setItem("session", "minted");
  expect(await items.getItem("session")).toBe("minted");
  expect([...plain.data]).toEqual([["session", "login"]]);
});

test("getAllKeys lists both legacy plaintext and sealed keys so waiting sends migrate cleanly", async () => {
  const [plain, sealed] = [
    memory({ "imsg.pendingSend.v1:old": "legacy" }),
    memory({ "imsg.pendingSend.v1:new": "encrypted" }),
  ];
  const items = withKey(plain, sealed);
  expect((await items.getAllKeys()).sort()).toEqual(["imsg.pendingSend.v1:new", "imsg.pendingSend.v1:old"]);
  expect(await items.getItem("imsg.pendingSend.v1:old")).toBe("legacy");
  expect(plain.data.has("imsg.pendingSend.v1:old")).toBe(false);
  expect(sealed.data.get("imsg.pendingSend.v1:old")).toBe("legacy");
});
