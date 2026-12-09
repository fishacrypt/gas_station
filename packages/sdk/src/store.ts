import type { Address, Hex } from 'viem'

/** A locally held session. `privateKey` never leaves the browser/process and is never sent to the relayer. */
export interface StoredSession {
  user: Address
  appId: string
  sessionKey: Address
  privateKey: Hex
  expiry: number
  maxCalls: number
  permissions: { contract: Address; selectors: Hex[] }[]
}

/** Pluggable persistence for session keys. */
export interface SessionStore {
  get(user: Address, appId: string): Promise<StoredSession | null>
  set(session: StoredSession): Promise<void>
  delete(user: Address, appId: string): Promise<void>
}

const slot = (user: Address, appId: string) => `${user.toLowerCase()}:${appId}`

/** Default: memory only. The key disappears on reload, which is the safest option. */
export function createMemorySessionStore(): SessionStore {
  const map = new Map<string, StoredSession>()
  return {
    get: (u, a) => Promise.resolve(map.get(slot(u, a)) ?? null),
    set: (s) => {
      map.set(slot(s.user, s.appId), s)
      return Promise.resolve()
    },
    delete: (u, a) => {
      map.delete(slot(u, a))
      return Promise.resolve()
    },
  }
}

const DB_NAME = 'qms-gas-station'
const KEY_STORE = 'wrapping-keys'

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1)
    req.onupgradeneeded = () => req.result.createObjectStore(KEY_STORE)
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error('IndexedDB unavailable'))
  })
}

function idb<T>(db: IDBDatabase, mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const req = run(db.transaction(KEY_STORE, mode).objectStore(KEY_STORE))
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error('IndexedDB error'))
  })
}

async function wrappingKey(): Promise<CryptoKey> {
  const db = await openDb()
  const existing = await idb<CryptoKey | undefined>(db, 'readonly', (s) => s.get('aes') as IDBRequest<CryptoKey | undefined>)
  if (existing) return existing
  // Non-extractable: script can use the key to decrypt but can never read its raw bytes.
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
  await idb(db, 'readwrite', (s) => s.put(key, 'aes'))
  return key
}

const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b))
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))

/**
 * Browser store that persists sessions across reloads without ever writing the session private key in
 * plaintext. The key is AES-GCM encrypted with a non-extractable CryptoKey kept in IndexedDB; only the
 * ciphertext reaches localStorage. This blocks casual disclosure (storage dumps, backups, other origins);
 * it does not protect against script running on your own origin (XSS), so keep sessions short and narrow.
 */
export function createEncryptedBrowserSessionStore(storage: Storage = localStorage): SessionStore {
  const storageKey = (u: Address, a: string) => `qms-gs:session:${slot(u, a)}`
  return {
    async get(user, appId) {
      const raw = storage.getItem(storageKey(user, appId))
      if (!raw) return null
      try {
        const parsed = JSON.parse(raw) as { iv: string; ct: string; meta: Omit<StoredSession, 'privateKey'> }
        const key = await wrappingKey()
        const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(parsed.iv) }, key, unb64(parsed.ct))
        return { ...parsed.meta, privateKey: new TextDecoder().decode(pt) as Hex }
      } catch {
        storage.removeItem(storageKey(user, appId))
        return null
      }
    },
    async set(session) {
      const key = await wrappingKey()
      const iv = crypto.getRandomValues(new Uint8Array(12))
      const ct = new Uint8Array(
        await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(session.privateKey)),
      )
      const { privateKey: _omit, ...meta } = session
      storage.setItem(storageKey(session.user, session.appId), JSON.stringify({ iv: b64(iv), ct: b64(ct), meta }))
    },
    delete(user, appId) {
      storage.removeItem(storageKey(user, appId))
      return Promise.resolve()
    },
  }
}
