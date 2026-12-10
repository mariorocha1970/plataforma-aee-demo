import type { AuditBlock, AuditFinding } from "./draft-audit";

export type ReviewKind = "local" | "ai";
export type ReviewEntry = { id: string; documentId: string; name: string; kind: ReviewKind; date: number };
export type SavedReview = ReviewEntry & { file: File; blocks: AuditBlock[]; findings: AuditFinding[] };

async function transaction<T>(
  stores: string[], mode: IDBTransactionMode, work: (tx: IDBTransaction) => IDBRequest<T>,
): Promise<T> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("aee-draft-audit-history", 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("index", { keyPath: "id" });
      request.result.createObjectStore("reviews", { keyPath: "id" });
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("Histórico indisponível."));
    request.onsuccess = () => resolve(request.result);
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(stores, mode);
      tx.onabort = () => reject(tx.error ?? new Error("Operação interrompida."));
      const request = work(tx);
      tx.oncomplete = () => resolve(request.result);
    });
  } finally { db.close(); }
}

export function listReviews(): Promise<ReviewEntry[]> {
  return transaction(["index"], "readonly", (tx) => tx.objectStore("index").getAll());
}

export function getReview(id: string): Promise<SavedReview | undefined> {
  return transaction(["reviews"], "readonly", (tx) => tx.objectStore("reviews").get(id));
}

export async function saveReview(entry: ReviewEntry, file: File, blocks: AuditBlock[], findings: AuditFinding[]) {
  await transaction(["index", "reviews"], "readwrite", (tx) => {
    tx.objectStore("index").put(entry);
    return tx.objectStore("reviews").put({ ...entry, file, blocks, findings });
  });
}
