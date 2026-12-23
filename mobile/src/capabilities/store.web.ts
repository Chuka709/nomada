// IndexedDB: нэг түлхүүр-утгын хүснэгт. Хувийн горимд хаалттай байж болно: дуудагч алдааг харуулна.
import type { Store } from './types';

const TABLE = 'kv';
let opening: Promise<IDBDatabase> | null = null;

const failure = (e: DOMException | null): Error => e ?? new Error('IndexedDB');
function open(): Promise<IDBDatabase> {
  opening ??= new Promise<IDBDatabase>((done, fail) => {
    const r = indexedDB.open('nomada-driver', 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore(TABLE);
    };
    r.onsuccess = () => {
      // Хөтөч холболтыг хаавал (iOS дэвсгэрт) дараагийн дуудлага шинээр нээнэ.
      r.result.onclose = () => {
        opening = null;
      };
      done(r.result);
    };
    r.onerror = () => {
      fail(failure(r.error));
    };
  }).catch((err: unknown) => {
    opening = null;
    throw err;
  });
  return opening;
}
/** Transaction бүрэн бичигдсэний дараа л дуусна. */
async function run<T>(
  mode: IDBTransactionMode,
  work: (t: IDBObjectStore, done: (v: T) => void) => void,
): Promise<T | undefined> {
  const db = await open();
  return new Promise((done, fail) => {
    let out: T | undefined;
    const tx = db.transaction(TABLE, mode, mode === 'readwrite' ? { durability: 'strict' } : undefined);
    tx.oncomplete = () => {
      done(out);
    };
    tx.onabort = tx.onerror = () => {
      fail(failure(tx.error));
    };
    work(tx.objectStore(TABLE), (v) => {
      out = v;
    });
  });
}

export const store: Store = {
  get: (key) =>
    run<unknown>('readonly', (t, done) => {
      const r = t.get(key);
      r.onsuccess = () => {
        done(r.result);
      };
    }),
  async set(key, value) {
    await run('readwrite', (t) => t.put(value, key));
  },
  async update(key, change) {
    await run('readwrite', (t) => {
      const r = t.get(key);
      r.onsuccess = () => {
        t.put(change(r.result), key);
      };
    });
  },
  async remove(keys) {
    await run('readwrite', (t) => {
      for (const k of keys) t.delete(k);
    });
  },
  async keys(prefix) {
    const all = await run<IDBValidKey[]>('readonly', (t, done) => {
      const r = t.getAllKeys(IDBKeyRange.bound(prefix, `${prefix}\uffff`));
      r.onsuccess = () => {
        done(r.result);
      };
    });
    return (all ?? []).map(String);
  },
};
