import { openDatabase, webCipher, webSecrets } from "@/device-copy/web-storage";
import { messageCopyKey } from "./desktop-shell";

type Items = {
  getItem: (name: string) => Promise<string | null>;
  setItem: (name: string, value: string) => Promise<void>;
  removeItem: (name: string) => Promise<void>;
  getAllKeys?: () => Promise<readonly string[]>;
};

export type SealedStore = Omit<Items, "getAllKeys"> & {
  getAllKeys: () => Promise<string[]>;
};

const keysOf = async (store: Items): Promise<string[]> => [...(store.getAllKeys ? await store.getAllKeys() : [])];

/** For a shell whose keychain won't answer: it lasts as long as the page does, and what is stored stays untouched. */
function memoryItems(): SealedStore {
  const items = new Map<string, string>();
  return {
    getItem: async (name) => items.get(name) ?? null,
    setItem: async (name, value) => { items.set(name, value); },
    removeItem: async (name) => { items.delete(name); },
    getAllKeys: async () => [...items.keys()],
  };
}

/** Moves what an earlier version left readable in `plain`, once each has been sealed. */
function movedFrom(plain: Items, sealed: Items): SealedStore {
  return {
    async getItem(name) {
      const old = await plain.getItem(name);
      if (old === null) return await sealed.getItem(name);
      const held = await sealed.getItem(name) ?? old;
      await sealed.setItem(name, held);
      await plain.removeItem(name);
      return held;
    },
    setItem: async (name, value) => {
      await sealed.setItem(name, value);
      await plain.removeItem(name);
    },
    removeItem: async (name) => {
      await sealed.removeItem(name);
      await plain.removeItem(name);
    },
    getAllKeys: async () => [...new Set([...await keysOf(plain), ...await keysOf(sealed)])],
  };
}

function asSealed(plain: Items): SealedStore {
  return {
    getItem: (name) => plain.getItem(name),
    setItem: (name, value) => plain.setItem(name, value),
    removeItem: (name) => plain.removeItem(name),
    getAllKeys: () => keysOf(plain),
  };
}

/**
 * Web storage for private items (login, drafts, waiting sends): sealed under the Mac shell's key. A browser has
 * nowhere safe to keep a key, so there items stay in `plain`.
 */
export function sealedItems(plain: Items, keyOf: () => ReturnType<typeof messageCopyKey> = messageCopyKey,
  open: (key: Uint8Array) => Promise<Items> = async (key) => webSecrets(await openDatabase(), await webCipher(key))): SealedStore {
  let opened: Promise<SealedStore> | null = null;
  const items = () => opened ??= keyOf().then(async (key) => key === "none" ? asSealed(plain) : key === "failed" ? memoryItems() : movedFrom(plain, await open(key)));
  return {
    getItem: async (name) => await (await items()).getItem(name),
    setItem: async (name, value) => await (await items()).setItem(name, value),
    removeItem: async (name) => await (await items()).removeItem(name),
    getAllKeys: async () => await (await items()).getAllKeys(),
  };
}
