import { AsyncLocalStorage } from "node:async_hooks";

const storage = new AsyncLocalStorage<Map<string, Promise<unknown>>>();

/** One in-memory cache per Worker request so repeated membership and audience reads do not each become a subrequest. */
export function withRequestCache<T>(fn: () => T): T {
  if (storage.getStore()) return fn();
  return storage.run(new Map(), fn);
}

export function cached<T>(key: string, load: () => Promise<T>): Promise<T> {
  const store = storage.getStore();
  if (!store) return load();
  const existing = store.get(key);
  if (existing) return existing as Promise<T>;
  const pending = load();
  store.set(key, pending);
  return pending;
}

export function remember<T>(key: string, value: T): void {
  storage.getStore()?.set(key, Promise.resolve(value));
}

export function remembered<T>(key: string): Promise<T> | undefined {
  return storage.getStore()?.get(key) as Promise<T> | undefined;
}

export function forget(key: string): void {
  storage.getStore()?.delete(key);
}
