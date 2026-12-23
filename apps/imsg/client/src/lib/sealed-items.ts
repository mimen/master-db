import { openDatabase, webCipher, webSecrets } from "@/device-copy/web-storage";
import { messageCopyKey } from "./desktop-shell";

type Items = ReturnType<typeof webSecrets>;

/** For a page with nowhere safe to keep a key: it lasts as long as the page does. */
function memoryItems(): Items {
  const items = new Map<string, string>();
  return {
    getItem: async (name) => items.get(name) ?? null,
    setItem: async (name, value) => { items.set(name, value); },
    removeItem: async (name) => { items.delete(name); },
  };
}

async function openSealed(): Promise<Items> {
  const key = await messageCopyKey();
  return key ? webSecrets(await openDatabase(), await webCipher(key)) : memoryItems();
}

/**
 * Web storage for a login: sealed under the Mac shell's key, or in memory where there is no shell. A value an earlier
 * version left readable in `plain` is moved here once and removed there.
 */
export function sealedItems(plain: Items, open: () => Promise<Items> = openSealed): Items {
  let opened: Promise<Items> | null = null;
  const items = () => opened ??= open();
  return {
    async getItem(name) {
      const sealed = await items();
      const old = await plain.getItem(name);
      if (old === null) return await sealed.getItem(name);
      const held = await sealed.getItem(name) ?? old;
      await sealed.setItem(name, held);
      await plain.removeItem(name);
      return held;
    },
    setItem: async (name, value) => await (await items()).setItem(name, value),
    removeItem: async (name) => {
      await (await items()).removeItem(name);
      await plain.removeItem(name);
    },
  };
}
