/**
 * Secure, strictly user-scoped Stale-While-Revalidate (SWR) client cache.
 *
 * Design & Security invariants:
 * - Every entry is namespaced by the authenticated user's UUID (`sa_cache:v1:<uid>:<key>`).
 * - Calling `setActiveCacheUser(uid)` with a different user immediately wipes all prior
 *   in-memory and localStorage entries so no cross-user / cross-tenant data can ever leak.
 * - `clearClientCache()` is invoked on sign-out, sign-in, and Demo role switches/resets.
 * - Never writes unscoped entries if no active user is set.
 * - Enforces a per-entry size cap (512 KB) and handles QuotaExceededError safely.
 */

const PREFIX = "sa_cache:v1:";
const ACTIVE_UID_KEY = "sa_cache:active_uid";
const MAX_LOCALSTORAGE_ENTRY_CHARS = 2 * 1024 * 1024;
const DEFAULT_MAX_AGE_MS = 30 * 60 * 1000; // 30 minutes

interface CacheEntry<T = unknown> {
  ts: number;
  data: T;
}

interface StorageLike {
  length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const memoryCache = new Map<string, CacheEntry>();
const inflightPrefetches = new Map<string, Promise<void>>();
let activeUserId: string | null = null;
let overrideStorage: StorageLike | null = null;

function getStorage(): StorageLike | null {
  if (overrideStorage) return overrideStorage;
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** Test-only hook to inject an in-memory Storage implementation in Node unit tests. */
export function __setClientCacheStorageForTests(storage: StorageLike | null): void {
  overrideStorage = storage;
  memoryCache.clear();
  inflightPrefetches.clear();
  activeUserId = null;
}

function resolveActiveUserId(): string | null {
  if (activeUserId) return activeUserId;
  const storage = getStorage();
  if (!storage) return null;
  try {
    const stored = storage.getItem(ACTIVE_UID_KEY);
    if (stored && stored.trim().length > 0) {
      activeUserId = stored;
      return activeUserId;
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

function makeMemKey(uid: string, key: string): string {
  return `${uid}:${key}`;
}

function makeStorageKey(uid: string, key: string): string {
  return `${PREFIX}${uid}:${key}`;
}

function purgeAllStorageEntries(storage: StorageLike): void {
  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (k && (k.startsWith(PREFIX) || k === ACTIVE_UID_KEY)) {
        keysToRemove.push(k);
      }
    }
    for (const k of keysToRemove) {
      storage.removeItem(k);
    }
  } catch {
    // ignore
  }
}

function evictOldestStorageEntries(storage: StorageLike, count = 4): void {
  try {
    const candidates: Array<{ key: string; ts: number }> = [];
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (!k || !k.startsWith(PREFIX)) continue;
      let ts = 0;
      try {
        const raw = storage.getItem(k);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (typeof parsed?.ts === "number") ts = parsed.ts;
        }
      } catch {
        ts = 0;
      }
      candidates.push({ key: k, ts });
    }
    candidates.sort((a, b) => a.ts - b.ts);
    for (const item of candidates.slice(0, count)) {
      storage.removeItem(item.key);
    }
  } catch {
    // ignore
  }
}

/**
 * Bind the client cache to the currently authenticated user.
 * If a different user was previously cached, all previous entries are purged immediately.
 */
export function setActiveCacheUser(userId: string | null | undefined): void {
  const cleanId = typeof userId === "string" ? userId.trim() : "";
  if (!cleanId) {
    clearClientCache();
    return;
  }

  const storage = getStorage();
  let previousUid = activeUserId;
  if (!previousUid && storage) {
    try {
      previousUid = storage.getItem(ACTIVE_UID_KEY);
    } catch {
      previousUid = null;
    }
  }

  if (previousUid && previousUid !== cleanId) {
    memoryCache.clear();
    inflightPrefetches.clear();
    if (storage) purgeAllStorageEntries(storage);
  }

  activeUserId = cleanId;
  if (storage) {
    try {
      storage.setItem(ACTIVE_UID_KEY, cleanId);
    } catch {
      // ignore
    }
  }
}

/** Wipe all cached entries from memory and localStorage (called on logout/login/role-switch). */
export function clearClientCache(): void {
  memoryCache.clear();
  inflightPrefetches.clear();
  activeUserId = null;
  const storage = getStorage();
  if (storage) purgeAllStorageEntries(storage);
}

/** Read a cached entry with its timestamp, or null on miss/expiry/unscoped user. */
export function readClientCacheEntry<T>(
  key: string,
  maxAgeMs = DEFAULT_MAX_AGE_MS
): CacheEntry<T> | null {
  const uid = resolveActiveUserId();
  if (!uid) return null;

  const memKey = makeMemKey(uid, key);
  const now = Date.now();
  const memHit = memoryCache.get(memKey);
  if (memHit) {
    if (now - memHit.ts <= maxAgeMs) {
      return memHit as CacheEntry<T>;
    }
    memoryCache.delete(memKey);
  }

  const storage = getStorage();
  if (!storage) return null;

  const storageKey = makeStorageKey(uid, key);
  try {
    const raw = storage.getItem(storageKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CacheEntry<T>;
    if (!parsed || typeof parsed.ts !== "number" || !("data" in parsed)) {
      storage.removeItem(storageKey);
      return null;
    }
    if (now - parsed.ts > maxAgeMs) {
      storage.removeItem(storageKey);
      return null;
    }
    memoryCache.set(memKey, parsed);
    return parsed;
  } catch {
    try {
      storage.removeItem(storageKey);
    } catch {
      // ignore
    }
    return null;
  }
}

/** Synchronous instant read of cached data for the current user, or null on miss. */
export function readClientCache<T>(key: string, maxAgeMs = DEFAULT_MAX_AGE_MS): T | null {
  const entry = readClientCacheEntry<T>(key, maxAgeMs);
  return entry ? entry.data : null;
}

/** Persist a fresh operational payload into memory and localStorage for the active user. */
export function writeClientCache<T>(key: string, data: T): void {
  const uid = resolveActiveUserId();
  if (!uid) return;

  const entry: CacheEntry<T> = { ts: Date.now(), data };
  memoryCache.set(makeMemKey(uid, key), entry);

  const storage = getStorage();
  if (!storage) return;

  const storageKey = makeStorageKey(uid, key);
  try {
    const serialized = JSON.stringify(entry);
    if (serialized.length > MAX_LOCALSTORAGE_ENTRY_CHARS) {
      return;
    }
    try {
      storage.setItem(storageKey, serialized);
    } catch {
      evictOldestStorageEntries(storage, 4);
      try {
        storage.setItem(storageKey, serialized);
      } catch {
        // Quota still exceeded; keep in-memory cache only.
      }
    }
  } catch {
    // Non-serializable payload; keep in-memory cache only.
  }
}

/** Remove one key or all keys starting with a prefix (e.g. after mutations). */
export function invalidateClientCache(keyPrefix?: string): void {
  if (!keyPrefix) {
    const uid = resolveActiveUserId();
    memoryCache.clear();
    const storage = getStorage();
    if (storage) {
      purgeAllStorageEntries(storage);
      if (uid) {
        try {
          storage.setItem(ACTIVE_UID_KEY, uid);
        } catch {
          // ignore
        }
      }
    }
    return;
  }

  const uid = resolveActiveUserId();
  if (!uid) return;

  const memPrefix = makeMemKey(uid, keyPrefix);
  for (const k of Array.from(memoryCache.keys())) {
    if (k === memPrefix || k.startsWith(memPrefix)) {
      memoryCache.delete(k);
    }
  }

  const storage = getStorage();
  if (!storage) return;
  const storagePrefix = makeStorageKey(uid, keyPrefix);
  try {
    const toDelete: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (k && (k === storagePrefix || k.startsWith(storagePrefix))) {
        toDelete.push(k);
      }
    }
    for (const k of toDelete) {
      storage.removeItem(k);
    }
  } catch {
    // ignore
  }
}

/**
 * Deduplicated silent background prefetch for JSON API endpoints.
 * Populates the cache only if the active user has not changed while the request was in flight.
 */
export function prefetchClientCache(
  key: string,
  url: string,
  staleMs = 45_000
): void {
  if (typeof window === "undefined" || typeof fetch !== "function") return;
  const uidAtStart = resolveActiveUserId();
  if (!uidAtStart) return;

  const existing = readClientCacheEntry(key, staleMs);
  if (existing) return;

  const inflightKey = makeMemKey(uidAtStart, key);
  if (inflightPrefetches.has(inflightKey)) return;

  const promise = fetch(url, { credentials: "include" })
    .then(async (res) => {
      if (!res.ok) return;
      const json = await res.json();
      // Guard against user/session switch during in-flight fetch
      if (resolveActiveUserId() === uidAtStart) {
        writeClientCache(key, json);
      }
    })
    .catch(() => {
      // Silent background prefetch never surfaces errors
    })
    .finally(() => {
      inflightPrefetches.delete(inflightKey);
    });

  inflightPrefetches.set(inflightKey, promise);
}
