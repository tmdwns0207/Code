// IndexedDB: 프로젝트(분석 JSON)와 영상 Blob을 기기에 저장해 오프라인에서도 연습할 수 있게 한다.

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

export async function listProjects(): Promise<ProjectRecord[]> {
  const all = await run<ProjectRecord[]>('projects', 'readonly', (s) => s.getAll() as IDBRequest<ProjectRecord[]>);
  return all.sort((a, b) => b.updatedAt - a.updatedAt);
}

export function getProject(id: string): Promise<ProjectRecord | undefined> {
  return run<ProjectRecord | undefined>('projects', 'readonly', (s) => s.get(id) as IDBRequest<ProjectRecord | undefined>);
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
