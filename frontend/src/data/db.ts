import type { CompletedCourse, Profile, SchedulePlan } from "@/domain/types";
import { currentTerm } from "@/domain/semester";

export const DB_NAME = "fju-course-recommender";
/**
 * Bumped to 2 by T40 to add the `preferences` store. `onupgradeneeded` only
 * creates the stores that are missing, so an existing v1 database gains the new
 * store and keeps every row in the other six.
 */
export const DB_VERSION = 2;
export const STORE_NAMES = [
  "profile",
  "completedCourses",
  "favorites",
  "dismissedCourses",
  "schedulePlans",
  "recommendationPreferences",
  "catalogCache",
  "preferences",
] as const;
export type StoreName = (typeof STORE_NAMES)[number];

let databasePromise: Promise<IDBDatabase> | null = null;
let databaseInstance: IDBDatabase | null = null;
let personalWritesBlocked = false;

export const PERSONAL_STORAGE_ERROR_EVENT = "fju-personal-storage-error";

export interface PersonalStorageErrorDetail {
  operation: "read" | "write";
  error: Error;
}

const PERSONAL_STORES = new Set<StoreName>([
  "profile", "completedCourses", "favorites", "dismissedCourses", "schedulePlans", "recommendationPreferences",
]);

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error("瀏覽器儲存空間發生未知錯誤");
}

function reportPersonalStorageError(store: StoreName, operation: "read" | "write", error: unknown): void {
  if (!PERSONAL_STORES.has(store)) return;
  personalWritesBlocked = true;
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent<PersonalStorageErrorDetail>(PERSONAL_STORAGE_ERROR_EVENT, {
      detail: { operation, error: asError(error) },
    }));
  }
}

function assertPersonalWriteAvailable(store: StoreName): void {
  if (PERSONAL_STORES.has(store) && personalWritesBlocked) {
    throw new Error("目前無法寫入這台裝置的個人資料，請先重新連線儲存空間。");
  }
}

export function openDatabase(): Promise<IDBDatabase> {
  if (!databasePromise) {
    databasePromise = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        for (const name of STORE_NAMES) {
          if (!request.result.objectStoreNames.contains(name)) {
            request.result.createObjectStore(name, { keyPath: "id" });
          }
        }
      };
      request.onsuccess = () => {
        databaseInstance = request.result;
        databaseInstance.onversionchange = () => {
          databaseInstance?.close();
          databaseInstance = null;
          databasePromise = null;
        };
        resolve(request.result);
      };
      request.onerror = () => reject(request.error);
    }).catch((error) => {
      databasePromise = null;
      databaseInstance = null;
      throw error;
    });
  }
  return databasePromise!;
}

/** Reopens IndexedDB and verifies a read-write transaction without leaving a probe row. */
export async function recoverPersonalDataStorage(): Promise<void> {
  databaseInstance?.close();
  databaseInstance = null;
  databasePromise = null;
  try {
    const db = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction("preferences", "readwrite");
      const store = transaction.objectStore("preferences");
      const probeId = "__storage_recovery_probe__";
      store.put({ id: probeId, checkedAt: new Date().toISOString() });
      store.delete(probeId);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error ?? new Error("無法驗證瀏覽器儲存空間"));
      transaction.onabort = () => reject(transaction.error ?? new Error("瀏覽器儲存空間驗證已中止"));
    });
    personalWritesBlocked = false;
  } catch (error) {
    personalWritesBlocked = true;
    throw error;
  }
}

export async function getRecord<T>(store: StoreName, id: string): Promise<T | undefined> {
  try {
    const db = await openDatabase();
    return await new Promise((resolve, reject) => {
      const request = db.transaction(store).objectStore(store).get(id);
      request.onsuccess = () => resolve(request.result as T | undefined);
      request.onerror = () => reject(request.error);
    });
  } catch (error) {
    reportPersonalStorageError(store, "read", error);
    throw error;
  }
}

export async function getAllRecords<T>(store: StoreName): Promise<T[]> {
  try {
    const db = await openDatabase();
    return await new Promise((resolve, reject) => {
      const request = db.transaction(store).objectStore(store).getAll();
      request.onsuccess = () => resolve(request.result as T[]);
      request.onerror = () => reject(request.error);
    });
  } catch (error) {
    reportPersonalStorageError(store, "read", error);
    throw error;
  }
}

/**
 * The one place `fju-local-data` is dispatched. `LocalDataProvider` re-reads the
 * named store (or every store for `"all"`) on each event, so an event is a
 * whole-app re-render: fire one per user-visible operation, never one per row.
 */
function notifyLocalDataChanged(detail: StoreName | "all"): void {
  window.dispatchEvent(new CustomEvent("fju-local-data", { detail }));
}

/**
 * Writes several stores inside *one* transaction without announcing them.
 * IndexedDB scopes a transaction to a list of stores, so the whole set commits
 * or none of it does: a failure halfway through can no longer leave the
 * database half-written.
 */
async function writeBatches(batches: readonly (readonly [StoreName, readonly object[]])[]): Promise<void> {
  const filled = batches.filter(([, values]) => values.length);
  if (!filled.length) return;
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(filled.map(([store]) => store), "readwrite");
    const fail = () => reject(transaction.error ?? new Error("寫入資料庫失敗"));
    transaction.oncomplete = () => resolve();
    transaction.onerror = fail;
    transaction.onabort = fail;
    try {
      for (const [store, values] of filled) {
        const objectStore = transaction.objectStore(store);
        for (const value of values) objectStore.put(value);
      }
    } catch (error) {
      // A synchronous throw (an unclonable row, say) leaves the transaction
      // live: abort it so nothing it already queued reaches disk.
      try { transaction.abort(); } catch { /* already aborting */ }
      reject(error);
    }
  });
}

/** Writes rows in a single transaction without announcing them. */
async function writeRecords<T extends object>(store: StoreName, values: readonly T[]): Promise<void> {
  assertPersonalWriteAvailable(store);
  try {
    const scoped = store === "schedulePlans" || store === "dismissedCourses" || store === "favorites";
    await writeBatches([[store, scoped ? values.map(row => ({ term: currentTerm, ...row })) : values]]);
  } catch (error) {
    reportPersonalStorageError(store, "write", error);
    throw error;
  }
}

export async function putRecord<T extends object>(store: StoreName, value: T): Promise<void> {
  await writeRecords(store, [value]);
  notifyLocalDataChanged(store);
}

/**
 * Batch form of `putRecord`: one transaction, one `fju-local-data` event for the
 * whole batch. Use it wherever a loop would otherwise call `putRecord` per row.
 */
export async function putRecords<T extends object>(store: StoreName, values: readonly T[]): Promise<void> {
  if (!values.length) return;
  await writeRecords(store, values);
  notifyLocalDataChanged(store);
}

export async function deleteRecord(store: StoreName, id: string): Promise<void> {
  assertPersonalWriteAvailable(store);
  try {
    const db = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(store, "readwrite");
      transaction.objectStore(store).delete(id);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  } catch (error) {
    reportPersonalStorageError(store, "write", error);
    throw error;
  }
  notifyLocalDataChanged(store);
}

/**
 * Stores that "清除本機資料" leaves alone.
 *
 * `catalogCache` is a re-fetchable server artifact, not the user's data.
 * `preferences` holds display settings (currently the theme, T40): wiping course
 * data should not also repaint the whole UI, which reads as a bug rather than as
 * the reset the button promised. Neither is part of `BackupV1` for the same
 * reason — a backup restores what the student typed, not how it was rendered.
 */
const NON_PERSONAL_STORES: readonly StoreName[] = ["catalogCache", "preferences"];

export async function clearPersonalData(): Promise<void> {
  assertPersonalWriteAvailable("profile");
  try {
    const db = await openDatabase();
    await Promise.all(
      STORE_NAMES.filter((name) => !NON_PERSONAL_STORES.includes(name)).map(
        (name) => new Promise<void>((resolve, reject) => {
          const transaction = db.transaction(name, "readwrite");
          transaction.objectStore(name).clear();
          transaction.oncomplete = () => resolve();
          transaction.onerror = () => reject(transaction.error);
          transaction.onabort = () => reject(transaction.error);
        })),
    );
  } catch (error) {
    reportPersonalStorageError("profile", "write", error);
    throw error;
  }
  notifyLocalDataChanged("all");
}

export interface BackupV1 {
  schema: "fju-course-recommender-backup";
  version: 1;
  exportedAt: string;
  data: {
    profile: Profile[];
    completedCourses: (CompletedCourse & { id: string })[];
    favorites: { id: string; addedAt: string }[];
    dismissedCourses: { id: string; addedAt: string }[];
    schedulePlans: SchedulePlan[];
    recommendationPreferences: Record<string, unknown>[];
  };
}

export async function createBackup(): Promise<BackupV1> {
  return {
    schema: "fju-course-recommender-backup",
    version: 1,
    exportedAt: new Date().toISOString(),
    data: {
      profile: await getAllRecords("profile"),
      completedCourses: await getAllRecords("completedCourses"),
      favorites: await getAllRecords("favorites"),
      dismissedCourses: await getAllRecords("dismissedCourses"),
      schedulePlans: await getAllRecords("schedulePlans"),
      recommendationPreferences: await getAllRecords("recommendationPreferences"),
    },
  };
}

export function validateBackup(value: unknown): BackupV1 {
  if (!value || typeof value !== "object") throw new Error("備份不是有效的 JSON 物件");
  const backup = value as Partial<BackupV1>;
  if (backup.schema !== "fju-course-recommender-backup" || backup.version !== 1 || !backup.data) {
    throw new Error("不支援的備份格式或版本");
  }
  for (const key of ["profile", "completedCourses", "favorites", "dismissedCourses", "schedulePlans", "recommendationPreferences"] as const) {
    if (!Array.isArray(backup.data[key])) throw new Error(`備份缺少 ${key}`);
  }
  return backup as BackupV1;
}

/**
 * This used to call `putRecord` per row, so a backup with N records dispatched N
 * `fju-local-data` events — N full re-reads of the store plus N re-renders of
 * every component under `LocalDataProvider`, mid-import. Rows are now resolved
 * first, written in one transaction covering every store, and announced exactly
 * once with `"all"` at the end. Callers see the same final state, and the UI
 * sees a single update instead of a storm.
 *
 * Two integrity rules the batching has to keep:
 * - A schedule plan id counts as taken once *this import* has claimed it, not
 *   only when the store already holds it. Checking the store alone let two rows
 *   of one backup share an id, and the second `put` then silently replaced the
 *   first — a plan lost with no error.
 * - Every store is written in a single transaction, so a failure partway
 *   through rolls the whole import back instead of committing a prefix of it.
 */
export async function importBackup(backup: BackupV1, overwriteProfile: boolean): Promise<void> {
  assertPersonalWriteAvailable("profile");
  const claimedPlanIds = new Set((await getAllRecords<{ id: string }>("schedulePlans")).map((plan) => plan.id));
  const batches: [StoreName, { id: string }[]][] = [];
  for (const [store, rows] of Object.entries(backup.data) as [StoreName, { id: string }[]][]) {
    if (store === "profile" && !overwriteProfile) continue;
    const prepared: { id: string }[] = [];
    for (const original of rows) {
      let row = original;
      if (store === "schedulePlans") {
        // Re-key rather than overwrite, and keep re-keying on the (vanishing)
        // chance the generated id is taken too. The suffixes are always built
        // from the original row so a second pass cannot double-suffix.
        while (claimedPlanIds.has(row.id)) {
          row = {
            ...original,
            id: `${original.id}-import-${crypto.randomUUID().slice(0, 8)}`,
            name: `${(original as SchedulePlan).name}（匯入）`,
          } as { id: string };
        }
        claimedPlanIds.add(row.id);
      }
      prepared.push(row);
    }
    if (prepared.length) batches.push([store, prepared]);
  }
  if (!batches.length) return;
  try {
    await writeBatches(batches);
  } catch (error) {
    // Nothing was committed, but announce anyway: a subscriber that re-reads
    // the database is guaranteed to be showing what is actually stored, which
    // is exactly what the old per-store loop could not promise.
    notifyLocalDataChanged("all");
    reportPersonalStorageError("profile", "write", error);
    throw error;
  }
  notifyLocalDataChanged("all");
}
