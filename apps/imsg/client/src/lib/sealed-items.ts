import { openDatabase, webCipher, webSecrets } from "@/device-copy/web-storage";
import { messageCopyKey } from "./desktop-shell";

type Items = ReturnType<typeof webSecrets>;

/** For a shell whose keychain won't answer: it lasts as long as the page does, and what is stored stays untouched. */
function memoryItems(): Items {
  const items = new Map<string, string>();
  return {
    getItem: async (name) => items.get(name) ?? null,
    setItem: async (name, value) => { items.set(name, value); },
    removeItem: async (name) => { items.delete(name); },
  };
}

/** Moves what an earlier version left readable in `plain`, once each has been sealed. */
function movedFrom(plain: Items, sealed: Items): Items {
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
  };
}

/**
 * Web storage for the device's own login: sealed under the Mac shell's key. A browser has nowhere safe to keep a key,
 * so there the login stays where it was. Without it, a browser couldn't sign in while the Mini is down.
 */
export function sealedItems(plain: Items, keyOf: () => ReturnType<typeof messageCopyKey> = messageCopyKey,
  open: (key: Uint8Array) => Promise<Items> = async (key) => webSecrets(await openDatabase(), await webCipher(key))): Items {
  let opened: Promise<Items> | null = null;
  const items = () => opened ??= keyOf().then(async (key) => key === "none" ? plain : key === "failed" ? memoryItems() : movedFrom(plain, await open(key)));
  return {
    getItem: async (name) => await (await items()).getItem(name),
    setItem: async (name, value) => await (await items()).setItem(name, value),
    removeItem: async (name) => await (await items()).removeItem(name),
  };
}
