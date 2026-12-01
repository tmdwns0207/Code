// IndexedDB: 곡과 영상 Blob을 기기에 저장해 오프라인에서도 연습할 수 있게 한다.

import { migrateRecord } from './song';
import type { ProjectRecord, Setlist } from './types';

const DB_NAME = 'mirrorstep';
const VERSION = 2;

let dbPromise: Promise<IDBDatabase> | null = null;

function openDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('projects')) db.createObjectStore('projects', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('videos')) db.createObjectStore('videos');
      if (!db.objectStoreNames.contains('setlists')) db.createObjectStore('setlists', { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error);
    };
  });
  return dbPromise;
}

function run<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDB().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(store, mode);
        const req = fn(tx.objectStore(store));
        tx.oncomplete = () => resolve(req.result);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      }),
  );
}

/** 예전 형식은 읽을 때 지금 형식으로 바꿔 다시 저장하고, 데모는 지운다 */
async function upgrade(raw: unknown): Promise<ProjectRecord | undefined> {
  const rec = migrateRecord(raw);
  const r = raw as { id?: string; song?: unknown } | undefined;
  if (!rec) {
    if (r?.id) await run('projects', 'readwrite', (s) => s.delete(r.id!)).catch(() => {});
    return undefined;
  }
  if (!r?.song) await run('projects', 'readwrite', (s) => s.put(rec)).catch(() => {});
  return rec;
}

export async function listProjects(): Promise<ProjectRecord[]> {
  const all = await run<unknown[]>('projects', 'readonly', (s) => s.getAll());
  const recs = (await Promise.all(all.map(upgrade))).filter((x): x is ProjectRecord => !!x);
  return recs.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function getProject(id: string): Promise<ProjectRecord | undefined> {
  const raw = await run<unknown>('projects', 'readonly', (s) => s.get(id));
  return raw ? upgrade(raw) : undefined;
}

export async function putProject(p: ProjectRecord): Promise<void> {
  await run('projects', 'readwrite', (s) => s.put({ ...p, updatedAt: Date.now() }));
}

export async function deleteProject(id: string): Promise<void> {
  await run('projects', 'readwrite', (s) => s.delete(id));
  await run('videos', 'readwrite', (s) => s.delete(id));
}

export async function putVideo(id: string, blob: Blob): Promise<void> {
  await run('videos', 'readwrite', (s) => s.put(blob, id));
}

export function getVideo(id: string): Promise<Blob | undefined> {
  return run<Blob | undefined>('videos', 'readonly', (s) => s.get(id) as IDBRequest<Blob | undefined>);
}

// ───── 세트리스트 (곡 묶음) ─────

export async function listSetlists(): Promise<Setlist[]> {
  const all = await run<Setlist[]>('setlists', 'readonly', (s) => s.getAll() as IDBRequest<Setlist[]>);
  return all.sort((a, b) => b.updatedAt - a.updatedAt);
}

export function getSetlist(id: string): Promise<Setlist | undefined> {
  return run<Setlist | undefined>('setlists', 'readonly', (s) => s.get(id) as IDBRequest<Setlist | undefined>);
}

export async function putSetlist(x: Setlist): Promise<void> {
  await run('setlists', 'readwrite', (s) => s.put({ ...x, updatedAt: Date.now() }));
}

export async function deleteSetlist(id: string): Promise<void> {
  await run('setlists', 'readwrite', (s) => s.delete(id));
}
