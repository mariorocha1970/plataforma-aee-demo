"use client";

import { useEffect, useMemo, useState } from "react";

export type CatalogSchool = { code: string; name: string; county: string; aliases: string[] };
type Area = "overview" | "simplified" | "homologated";

export function schoolSearchKey(value: string) {
  return value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

export function schoolNameMatches(name: string, school: CatalogSchool, allowReportVariant = false) {
  const county = schoolSearchKey(school.county);
  const key = (value: string) => {
    const text = schoolSearchKey(value);
    const withoutCounty = county && text.endsWith(" " + county) ? text.slice(0, -county.length - 1) : text;
    return allowReportVariant ? withoutCounty.replace(/^agrupamento de escolas de (?=\S)/u, "agrupamento de escolas ") : withoutCounty;
  };
  return Boolean(name && key(name) === key(school.name));
}

export function homologatedSchoolMatch(name: string, school: CatalogSchool, catalog: CatalogSchool[]) {
  const matches = new Set([...catalog, school].filter(item => schoolNameMatches(name, item, true)).map(item => item.code));
  if (!matches.has(school.code)) return "mismatch";
  return matches.size === 1 ? "match" : "ambiguous";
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
  window.dispatchEvent(new CustomEvent("aee-school-workspace-saved", { detail: area }));
}

export async function listSchoolsWithReports(area: Area): Promise<string[]> {
  const codes: string[] = [];
  const prefix = area + ":";
  await workspaceRequest(area, "", "readonly", (store) => {
    const request = store.openCursor(IDBKeyRange.bound(prefix, prefix + "\uffff", false, true));
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return;
      if (workspaceHasReport(area, cursor.value)) codes.push(String(cursor.key).slice(prefix.length));
      cursor.continue();
    };
    return request;
  });
  return codes;
}

export function workspaceHasReport(area: Area, data?: { report?: unknown; simplifiedReports?: Record<string, unknown> }) {
  return area === "overview" ? typeof data?.report === "string" && Boolean(data.report.trim())
    : Boolean(data?.simplifiedReports?.alunos || data?.simplifiedReports?.familias);
}

export function SchoolPicker({ area, label, school, catalog, disabled, onOpen, onLink, onSave }: {
  area: Area;
  label: string; school: CatalogSchool | null; catalog: CatalogSchool[]; disabled: boolean;
  onOpen: (school: CatalogSchool) => void; onLink: (school: CatalogSchool) => void; onSave: () => void;
}) {
  const [query, setQuery] = useState("");
  const [choice, setChoice] = useState("");
  const [savedCodes, setSavedCodes] = useState<string[]>([]);
  const [savedQuery, setSavedQuery] = useState("");
  const [searchSaved, setSearchSaved] = useState(false);
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [historyStatus, setHistoryStatus] = useState("A carregar…");
  useEffect(() => {
    let active = true;
    let revision = 0;
    const refresh = (event?: Event) => {
      if (event && (event as CustomEvent).detail !== area) return;
      const request = ++revision;
      listSchoolsWithReports(area).then((codes) => {
        if (active && request === revision) { setSavedCodes(codes); setHistoryStatus(""); }
      }).catch(() => { if (active && request === revision) setHistoryStatus("Não foi possível ler os relatórios guardados neste navegador."); });
    };
    refresh();
    window.addEventListener("aee-school-workspace-saved", refresh);
    return () => { active = false; window.removeEventListener("aee-school-workspace-saved", refresh); };
  }, [area]);
  const saved = useMemo(() => {
    const codes = new Set(savedCodes);
    return catalog.filter((item) => codes.has(item.code)).sort((a, b) => a.name.localeCompare(b.name, "pt-PT"));
  }, [catalog, savedCodes]);
  const visibleSaved = saved.filter((item) => schoolSearchKey(item.code + " " + item.name + " " + item.county).includes(schoolSearchKey(savedQuery)));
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
    <p>Escola ativa: {school ? <strong>{school.code} · {school.name}</strong> : "trabalho atual sem código associado."}</p>
    <div className="action-row">
      <label>Escolas com {area === "overview" ? "relatório AEE" : "relatórios simplificados"} · {saved.length}
        <select value={visibleSaved.some((item) => item.code === school?.code) ? school?.code : ""} disabled={disabled || !visibleSaved.length}
          onChange={(event) => { const item = visibleSaved.find((school) => school.code === event.target.value); if (item) onOpen(item); }}>
          <option value="">{historyStatus || (saved.length ? "Escolher escola guardada" : "Ainda não há relatórios guardados por escola")}</option>
          {visibleSaved.map((item) => <option key={item.code} value={item.code}>{item.code} · {item.name}</option>)}
        </select>
      </label>
      <button className="button secondary" type="button" disabled={!saved.length} aria-expanded={searchSaved} onClick={() => { setSearchSaved(!searchSaved); if (searchSaved) setSavedQuery(""); }}>Procurar nas guardadas</button>
      {school && <button className="button secondary" disabled={disabled} onClick={onSave}>Guardar esta escola</button>}
    </div>
    {searchSaved && <label>Pesquisar escolas guardadas <input autoFocus value={savedQuery} onChange={(event) => setSavedQuery(event.target.value)} placeholder="Nome, código ou concelho" />{!visibleSaved.length && <small>Sem correspondências nas escolas guardadas.</small>}</label>}
    <button className="button secondary" type="button" aria-expanded={catalogOpen} onClick={() => setCatalogOpen(!catalogOpen)}>Procurar no catálogo</button>
    {catalogOpen && <>
    <div className="action-row">
      <label>Código ou nome <input value={query} onChange={(event) => { setQuery(event.target.value); setChoice(""); }} placeholder="Ex.: 150988" /></label>
      {results.length > 0 && <select aria-label={"Resultados — " + label} value={selected?.code || ""} onChange={(event) => setChoice(event.target.value)}>
        <option value="">Escolher escola</option>{results.slice(0, 40).map((item) => <option key={item.code} value={item.code}>{item.code} · {item.name}</option>)}
      </select>}
      <button className="button secondary" disabled={disabled || !selected} onClick={() => selected && onOpen(selected)}>Abrir escola</button>
      {!school && <button className="button secondary" disabled={disabled || !selected} onClick={() => selected && onLink(selected)}>Associar trabalho aberto</button>}
    </div>
    {query.trim() && !results.length && <small>{catalog.length ? "Sem correspondências." : "Catálogo indisponível ou ainda a carregar."}</small>}
    {results.length > 40 && <small>Refine a pesquisa para ver os restantes resultados.</small>}
    </>}
  </section>;
}
