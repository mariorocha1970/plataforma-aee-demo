"use client";

import { useMemo, useState } from "react";

export type CatalogSchool = { code: string; name: string; county: string; aliases: string[] };
type Area = "overview" | "simplified";

export function schoolSearchKey(value: string) {
  return value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

export function schoolNameMatches(name: string, school: CatalogSchool) {
  const county = schoolSearchKey(school.county);
  const key = (value: string) => {
    const text = schoolSearchKey(value);
    return county && text.endsWith(" " + county) ? text.slice(0, -county.length - 1) : text;
  };
  return Boolean(name && key(name) === key(school.name));
}

function workspaceRequest<T>(area: Area, code: string, mode: IDBTransactionMode, action: (store: IDBObjectStore, key: string) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("plataforma-aee-escolas", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("workspaces");
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("Feche os outros separadores da plataforma e volte a tentar."));
    request.onsuccess = () => {
      const db = request.result;
      try {
        const tx = db.transaction("workspaces", mode);
        const result = action(tx.objectStore("workspaces"), area + ":" + code);
        tx.oncomplete = () => { db.close(); resolve(result.result); };
        tx.onabort = () => { db.close(); reject(tx.error || new Error("Operação cancelada.")); };
      } catch (error) { db.close(); reject(error); }
    };
  });
}

export function readSchoolWorkspace<T>(area: Area, code: string): Promise<T | undefined> {
  return workspaceRequest(area, code, "readonly", (store, key) => store.get(key));
}

export async function writeSchoolWorkspace(area: Area, code: string, value: unknown) {
  await workspaceRequest(area, code, "readwrite", (store, key) => store.put(value, key));
}

export function SchoolPicker({ label, school, catalog, disabled, onOpen, onLink, onSave }: {
  label: string; school: CatalogSchool | null; catalog: CatalogSchool[]; disabled: boolean;
  onOpen: (school: CatalogSchool) => void; onLink: (school: CatalogSchool) => void; onSave: () => void;
}) {
  const [query, setQuery] = useState("");
  const [choice, setChoice] = useState("");
  const results = useMemo(() => {
    const key = schoolSearchKey(query);
    if (!key) return [];
    if (/^\d+$/.test(key)) return catalog.filter((item) => item.code.startsWith(key) || item.aliases.includes(key))
      .sort((a, b) => Number(b.code === key) - Number(a.code === key));
    return catalog.filter((item) => key.split(" ").every((word) => schoolSearchKey(item.name + " " + item.county).includes(word)));
  }, [catalog, query]);
  const selected = results.find((item) => item.code === choice) || (results.length === 1 ? results[0] : undefined);
  return <section className="simplified-source-card" aria-label={label}>
    <h3>{label}</h3>
    <p>{school ? <strong>{school.code} · {school.name}</strong> : "Nenhuma escola do catálogo aberta neste menu."}</p>
    <div className="action-row">
      <label>Código ou nome <input value={query} onChange={(event) => { setQuery(event.target.value); setChoice(""); }} placeholder="Ex.: 150988" /></label>
      {results.length > 0 && <select aria-label={"Resultados — " + label} value={selected?.code || ""} onChange={(event) => setChoice(event.target.value)}>
        <option value="">Escolher escola</option>{results.slice(0, 40).map((item) => <option key={item.code} value={item.code}>{item.code} · {item.name}</option>)}
      </select>}
      <button className="button secondary" disabled={disabled || !selected} onClick={() => selected && onOpen(selected)}>Abrir escola</button>
      {!school && <button className="button secondary" disabled={disabled || !selected} onClick={() => selected && onLink(selected)}>Associar trabalho aberto</button>}
      {school && <button className="button secondary" disabled={disabled} onClick={onSave}>Guardar esta escola</button>}
    </div>
    {query.trim() && !results.length && <small>{catalog.length ? "Sem correspondências." : "Catálogo indisponível ou ainda a carregar."}</small>}
    {results.length > 40 && <small>Refine a pesquisa para ver os restantes resultados.</small>}
  </section>;
}
