"use client";

import { useEffect, useState } from "react";
import { auditLimit, auditLocally, type AuditBlock, type AuditFinding } from "./draft-audit";
import { getReview, listReviews, saveReview, type ReviewEntry, type ReviewKind } from "./draft-audit-history";

const reviewLabel = { local: "Verificação de escrita", ai: "Revisão qualitativa" };
const searchKey = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("pt-PT").trim();

export function DraftAuditPanel({ extract }: { extract: (file: File) => Promise<AuditBlock[]> }) {
  const [blocks, setBlocks] = useState<AuditBlock[]>([]);
  const [findings, setFindings] = useState<AuditFinding[] | null>(null);
  const [name, setName] = useState("");
  const [source, setSource] = useState<File | null>(null);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [consent, setConsent] = useState(false);
  const [mode, setMode] = useState("");
  const [documentId, setDocumentId] = useState("");
  const [history, setHistory] = useState<ReviewEntry[]>([]);
  const [historyStatus, setHistoryStatus] = useState("");
  const [search, setSearch] = useState("");
  const [kindFilter, setKindFilter] = useState<"all" | ReviewKind>("all");
  const [selected, setSelected] = useState("");
  const visibleHistory = history.filter((entry) => (kindFilter === "all" || entry.kind === kindFilter) &&
    searchKey(entry.name).includes(searchKey(search))).sort((a, b) => b.date - a.date);
  const exceedsLimit = blocks.reduce((sum, block) => sum + block.text.length, 0) > auditLimit;

  useEffect(() => {
    let active = true;
    listReviews().then((items) => { if (active) setHistory(items); })
      .catch(() => { if (active) setHistoryStatus("Não foi possível ler o histórico deste navegador."); });
    return () => { active = false; };
  }, []);

  async function remember(kind: ReviewKind, result: AuditFinding[]) {
    setFindings(result);
    setMode(reviewLabel[kind]);
    if (!source || !documentId) return;
    const entry = { id: `${documentId}:${kind}`, documentId, name: source.name, kind, date: Date.now() };
    try {
      await saveReview(entry, source, blocks, result);
      setHistory((previous) => [...previous.filter((item) => item.id !== entry.id), entry]);
      setSelected(entry.id);
      setHistoryStatus("");
    } catch {
      setHistoryStatus("A revisão está aberta, mas não foi possível guardá-la no histórico. Descarregue o Word antes de sair.");
    }
  }

  async function reopen() {
    if (!selected) return;
    setBusy(true); setStatus("");
    try {
      const entry = await getReview(selected);
      if (!entry) throw new Error("A revisão selecionada já não está disponível neste navegador.");
      setDocumentId(entry.documentId); setName(entry.name); setSource(entry.file);
      setBlocks(entry.blocks); setFindings(entry.findings); setMode(reviewLabel[entry.kind]); setConsent(false);
      setStatus("Revisão reaberta do histórico. Não foi feita uma chamada à API.");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Não foi possível reabrir a revisão.");
    } finally { setBusy(false); }
  }

  async function runLocal() {
    setBusy(true); setStatus("");
    try { await remember("local", auditLocally(blocks)); }
    finally { setBusy(false); }
  }

  async function load(file?: File) {
    if (!file) return;
    setBusy(true); setBlocks([]); setFindings(null); setConsent(false); setStatus(""); setName(""); setSource(null);
    try {
      if (!/\.(docx|pdf)$/i.test(file.name) || file.size > 20 * 1024 * 1024) throw new Error("Escolha um ficheiro Word (.docx) ou PDF até 20 MB.");
      const extracted = await extract(file);
      if (!extracted.some((block) => block.text.trim())) throw new Error("Não foi extraído texto. Para um PDF digitalizado, use o Word original ou um PDF com texto pesquisável.");
      setName(file.name);
      setSource(file);
      const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
      setDocumentId(`${file.name}:${Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")}`);
      setBlocks(extracted.flatMap((block) => block.text.split(/\n\s*\n/).map((text) => ({ ...block, text: text.trim() })).filter((part) => part.text)));
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Não foi possível ler o ficheiro.");
    } finally { setBusy(false); }
  }

  async function download(annotated: boolean) {
    if (!source) return;
    setBusy(true); setStatus("");
    try {
      const { auditWord } = await import("./draft-audit-word");
      const blob = await auditWord(source, blocks, annotated ? findings ?? [] : []);
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `${source.name.replace(/\.(docx|pdf)$/i, "")}${annotated ? "-com-propostas" : /\.pdf$/i.test(source.name) ? "-transcricao" : ""}.docx`;
      document.body.append(link); link.click(); link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Não foi possível preparar o Word.");
    } finally { setBusy(false); }
  }

  async function runAi() {
    setBusy(true); setStatus("");
    try {
      const response = await fetch("/api/review-aee-draft", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ blocks }),
      });
      const result = await response.json().catch(() => null);
      if (!result) throw new Error(response.status === 504 ? "A plataforma atingiu o tempo máximo de resposta. Não houve nova tentativa automática." : "A plataforma não devolveu uma resposta utilizável.");
      if (!response.ok) throw new Error(result.error || "A revisão não foi concluída.");
      await remember("ai", result.findings);
      if (result.omitted) setStatus("Algumas observações foram excluídas por não corresponderem ao texto extraído.");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "A revisão não foi concluída.");
    } finally { setBusy(false); }
  }

  return <section className="view draft-audit">
    <div className="page-heading"><div><p className="eyebrow">Menu independente</p><h2>Revisão de relatórios</h2>
      <p>Identifique pontos a melhorar num projeto de relatório à luz das orientações de escrita da AEE de dezembro de 2022. O ficheiro, o processo ativo e as menções não são alterados.</p></div></div>
    <div className="draft-audit-downloads">
      <h3>Documentos revistos</h3>
      <p>Histórico guardado neste perfil do navegador, sem sincronização entre dispositivos.</p>
      {historyStatus && <p role="status">{historyStatus}</p>}
      {history.length ? <>
        <div className="draft-audit-filters">
          <label>Pesquisar pelo nome do ficheiro <input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Ex.: Paço de Sousa" /></label>
          <label>Tipo de revisão <select value={kindFilter} onChange={(event) => setKindFilter(event.target.value as "all" | ReviewKind)}>
            <option value="all">Todas</option><option value="ai">Com IA</option><option value="local">Sem API</option>
          </select></label>
          <label>Revisões encontradas <select value={visibleHistory.some((entry) => entry.id === selected) ? selected : ""} onChange={(event) => setSelected(event.target.value)}>
            <option value="">Escolher revisão ({visibleHistory.length})</option>
            {visibleHistory.map((entry) => <option key={entry.id} value={entry.id}>{entry.name} — {entry.kind === "ai" ? "Com IA" : "Sem API"} — {new Date(entry.date).toLocaleString("pt-PT")}</option>)}
          </select></label>
          <button type="button" className="button primary" disabled={busy || !visibleHistory.some((entry) => entry.id === selected)} onClick={reopen}>Abrir revisão guardada</button>
        </div>
      </> : <p>Ainda não há revisões guardadas por esta versão.</p>}
    </div>
    <div className="draft-audit-source">
      <div><h3>Projeto de relatório</h3><p>{name || "Carregue um Word ou um PDF com texto pesquisável."}</p></div>
      <label className="draft-audit-upload"><span>{name ? "Substituir ficheiro" : "Selecionar ficheiro"}</span><input aria-label="Carregar projeto de relatório" type="file" accept=".docx,.pdf" disabled={busy}
        onChange={(event) => { void load(event.currentTarget.files?.[0]); event.currentTarget.value = ""; }} /></label>
    </div>
    {blocks.length > 0 && <>
      <details><summary>Conferir texto extraído antes da revisão</summary>
        <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxHeight: 360, overflow: "auto" }}>{blocks.map((block, index) => `[${index + 1} · ${block.location}]\n${block.text}`).join("\n\n")}</pre>
      </details>
      <p><label><input type="checkbox" checked={consent} disabled={busy || exceedsLimit} onChange={(event) => setConsent(event.target.checked)} /> Confirmo que o texto está revisto e autorizo o seu envio integral à API da OpenAI para esta revisão.</label></p>
      {exceedsLimit && <p>O texto ultrapassa o limite da revisão qualitativa. Nenhum excerto é cortado; pode usar a verificação local.</p>}
      <div className="draft-audit-downloads">
        <h3>1. Analisar o projeto</h3>
        <p>Para obter redações alternativas em estilo IGEC, escolha a revisão com IA. A verificação local deteta sobretudo questões formais.</p>
        <div className="action-row">
          <button type="button" className="button primary" disabled={busy || !consent || exceedsLimit} onClick={runAi}>Analisar e propor redação · 1 chamada</button>
          <button type="button" className="button secondary" disabled={busy} onClick={runLocal}>Verificar regras de escrita · sem API</button>
        </div>
      </div>
      <div className="draft-audit-downloads">
        <h3>2. Descarregar documentos Word</h3>
        <div className="action-row">
          <button type="button" className="button secondary" disabled={busy} onClick={() => void download(false)}>{/\.pdf$/i.test(name) ? "Descarregar transcrição em Word" : "Descarregar original Word"}</button>
          <button type="button" className="button primary" disabled={busy || !findings?.length} onClick={() => void download(true)}>Descarregar Word com propostas</button>
        </div>
        <p>{/\.pdf$/i.test(name) ? "Os Word de um PDF contêm o texto extraído, sem o grafismo original. " : ""}Azul: observação. Verde: redação alternativa. A cópia anotada fica disponível quando a revisão encontra observações.</p>
      </div>
    </>}
    <div aria-live="polite">{(busy || status) && <p className="draft-audit-status">{busy ? "A processar…" : status}</p>}</div>
    {findings && <>
      <h3>{mode} · {findings.length} observações</h3>
      <p>A análise incide sobre o texto extraído. Não confirma factos externos, procedimentos da equipa, paginação Word ou grafismo.</p>
      {!findings.length && <p>Não foram devolvidas observações verificáveis nesta passagem. Isto não equivale a uma validação do relatório.</p>}
      <ol>{findings.map((item, index) => <li key={index}>
        <p><strong>{item.issue}</strong> · {blocks[item.block - 1]?.location} · bloco {item.block}</p>
        <blockquote>{item.excerpt}</blockquote>
        <p>{item.suggestion}</p>
        {item.replacement?.trim() && <p className="draft-audit-alternative"><strong>Redação alternativa:</strong> {item.replacement}</p>}
      </li>)}</ol>
    </>}
  </section>;
}
