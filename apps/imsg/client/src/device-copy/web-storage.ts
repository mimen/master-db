/** The copy's records in IndexedDB, and how they are sealed. */
import type { DeviceCipher, DeviceStorage, StoredWrite } from "./port";
import { SAVED_LIST } from "./saved-list";

const DATABASE = "comma-copy";
const STORES = ["meta", "rows", "messages", "html"] as const;
/** Small sealed values that outlive the copy, such as the device's own login. */
const SECRETS = "secrets";
const IV_BYTES = 12;

const result = <T>(request: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error ?? new Error("IndexedDB failed"));
});

export async function openDatabase(): Promise<IDBDatabase> {
  const request = indexedDB.open(DATABASE, 1);
  request.onupgradeneeded = () => { for (const store of [...STORES, SECRETS]) request.result.createObjectStore(store); };
  return await result(request);
}

const same = (a: Uint8Array | null, b: Uint8Array | null) =>
  a === b || (a !== null && b !== null && a.length === b.length && a.every((byte, i) => byte === b[i]));

export function webStorage(db: IDBDatabase): DeviceStorage {
  const others = new BroadcastChannel("comma-copy");
  const read = (store: string) => db.transaction(store).objectStore(store);
  return {
    get: async (store, key) => (await result(read(store).get(key)) as Uint8Array | undefined) ?? null,
    entries: async (store) => {
      const from = read(store);
      const [keys, values] = await Promise.all([result(from.getAllKeys()), result(from.getAll() as IDBRequest<Uint8Array[]>)]);
      return keys.map((key, i) => [String(key), values[i]!]);
    },
    commit: (writes: readonly StoredWrite[], only?: StoredWrite) => new Promise<boolean>((resolve, reject) => {
      const stores = [...new Set([...writes, ...(only ? [only] : [])].map(({ store }) => store))];
      // Strict: once this says it is written, a power cut can't take it back.
      const transaction = db.transaction(stores, "readwrite", { durability: "strict" });
      let refused = false;
      const write = () => {
        for (const { store, key, value } of writes) {
          if (value) transaction.objectStore(store).put(value, key);
          else transaction.objectStore(store).delete(key);
        }
      };
      if (only) {
        const held = transaction.objectStore(only.store).get(only.key) as IDBRequest<Uint8Array | undefined>;
        held.onsuccess = () => {
          if (same(held.result ?? null, only.value)) return write();
          refused = true;
          transaction.abort();
        };
      } else write();
      transaction.oncomplete = () => resolve(true);
      transaction.onabort = () => refused ? resolve(false) : reject(transaction.error ?? new Error("The write was refused"));
    }),
    clear: () => new Promise<void>((resolve, reject) => {
      const transaction = db.transaction([...STORES, SECRETS], "readwrite");
      for (const store of STORES) transaction.objectStore(store).clear();
      // In the same transaction: with the copy gone, nothing would ever ask for this to go.
      transaction.objectStore(SECRETS).delete(SAVED_LIST);
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error ?? new Error("Clearing was refused"));
    }),
    tellOthers: () => others.postMessage(0),
    onOthers: (run) => {
      others.addEventListener("message", run);
      return () => others.removeEventListener("message", run);
    },
  };
}

/** Sealed items by name. One that can't be opened reads as absent. */
export function webSecrets(db: IDBDatabase, cipher: DeviceCipher) {
  const write = (run: (store: IDBObjectStore) => void) => new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(SECRETS, "readwrite", { durability: "strict" });
    run(transaction.objectStore(SECRETS));
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error("The write was refused"));
  });
  return {
    getItem: async (name: string): Promise<string | null> => {
      const sealed = await result(db.transaction(SECRETS).objectStore(SECRETS).get(name)) as Uint8Array | undefined;
      return sealed ? await cipher.open(sealed).then((bytes) => new TextDecoder().decode(bytes), () => null) : null;
    },
    setItem: async (name: string, value: string): Promise<void> => {
      const sealed = await cipher.seal(new TextEncoder().encode(value));
      await write((store) => { store.put(sealed, name); });
    },
    removeItem: (name: string): Promise<void> => write((store) => { store.delete(name); }),
    getAllKeys: async (): Promise<string[]> =>
      (await result(db.transaction(SECRETS).objectStore(SECRETS).getAllKeys())).map(String),
  };
}

/**
 * AES-GCM under the key the Mac shell keeps in the login keychain (lib/desktop-shell.ts, `messageCopyKey`). It is never
 * stored here: WebKit would wrap it for this exact build of the shell, and the next one would hang on a keychain prompt.
 */
export async function webCipher(key: Uint8Array): Promise<DeviceCipher> {
  const held = await crypto.subtle.importKey("raw", key as BufferSource, "AES-GCM", false, ["encrypt", "decrypt"]);
  return {
    seal: async (bytes) => {
      const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
      const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, held, bytes as BufferSource));
      const out = new Uint8Array(IV_BYTES + sealed.length);
      out.set(iv);
      out.set(sealed, IV_BYTES);
      return out;
    },
    open: async (bytes) => new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes.slice(0, IV_BYTES) }, held, bytes.slice(IV_BYTES) as BufferSource)),
  };
}
