import { openDatabase, webCipher, webSecrets } from "@/device-copy/web-storage";

type Items = ReturnType<typeof webSecrets>;

/**
 * Web storage for a login, sealed under a key the system's keychain guards. A value an earlier version left readable
 * in `plain` is moved here once and removed there.
 */
export function sealedItems(plain: Items, open: () => Promise<Items> = async () => {
  const db = await openDatabase();
  return webSecrets(db, await webCipher(db));
}): Items {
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
