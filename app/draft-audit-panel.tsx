"use client";

import { useState } from "react";
import { auditLimit, auditLocally, type AuditBlock, type AuditFinding } from "./draft-audit";

export function DraftAuditPanel({ extract }: { extract: (file: File) => Promise<AuditBlock[]> }) {
  const [blocks, setBlocks] = useState<AuditBlock[]>([]);
  const [findings, setFindings] = useState<AuditFinding[] | null>(null);
  const [name, setName] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [consent, setConsent] = useState(false);
  const [mode, setMode] = useState("");
  const exceedsLimit = blocks.reduce((sum, block) => sum + block.text.length, 0) > auditLimit;

  async function load(file?: File) {
    if (!file) return;
    setBusy(true); setBlocks([]); setFindings(null); setConsent(false); setStatus(""); setName("");
    try {
      if (!/\.(docx|pdf)$/i.test(file.name) || file.size > 20 * 1024 * 1024) throw new Error("Escolha um ficheiro Word (.docx) ou PDF até 20 MB.");
      const extracted = await extract(file);
      if (!extracted.some((block) => block.text.trim())) throw new Error("Não foi extraído texto. Para um PDF digitalizado, use o Word original ou um PDF com texto pesquisável.");
      setName(file.name);
      setBlocks(extracted.flatMap((block) => block.text.split(/\n\s*\n/).map((text) => ({ ...block, text: text.trim() })).filter((part) => part.text)));
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Não foi possível ler o ficheiro.");
    } finally { setBusy(false); }
  }

  async function runAi() {
    setBusy(true); setStatus("");
    try {
      const response = await fetch("/api/review-aee-draft", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ blocks }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "A revisão não foi concluída.");
      setFindings(result.findings); setMode("Revisão qualitativa");
      if (result.omitted) setStatus("Algumas observações foram excluídas por não corresponderem ao texto extraído.");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "A revisão não foi concluída.");
    } finally { setBusy(false); }
  }

  return <section className="module">
    <div className="page-heading"><div><p className="eyebrow">Menu independente</p><h2>Revisão de relatórios</h2>
      <p>Identifique pontos a melhorar num projeto de relatório à luz das orientações de escrita da AEE de dezembro de 2022. O ficheiro, o processo ativo e as menções não são alterados.</p></div></div>
    <label>Carregar projeto de relatório (.docx ou PDF com texto) <input type="file" accept=".docx,.pdf" disabled={busy}
      onChange={(event) => { void load(event.currentTarget.files?.[0]); event.currentTarget.value = ""; }} /></label>
    {name && <p><strong>{name}</strong></p>}
    {blocks.length > 0 && <>
      <details><summary>Conferir texto extraído antes da revisão</summary>
        <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxHeight: 360, overflow: "auto" }}>{blocks.map((block, index) => `[${index + 1} · ${block.location}]\n${block.text}`).join("\n\n")}</pre>
      </details>
      <p><label><input type="checkbox" checked={consent} disabled={busy || exceedsLimit} onChange={(event) => setConsent(event.target.checked)} /> Confirmo que o texto está revisto e autorizo o seu envio integral à API da OpenAI para esta revisão.</label></p>
      {exceedsLimit && <p>O texto ultrapassa o limite da revisão qualitativa. Nenhum excerto é cortado; pode usar a verificação local.</p>}
      <div className="action-row">
        <button className="button secondary" disabled={busy} onClick={() => { setFindings(auditLocally(blocks)); setMode("Verificação de escrita"); setStatus(""); }}>Verificar escrita · sem API</button>
        <button className="button primary" disabled={busy || !consent || exceedsLimit} onClick={runAi}>Rever projeto com IA · 1 chamada</button>
      </div>
    </>}
    <p aria-live="polite">{busy ? "A processar…" : status}</p>
    {findings && <>
      <h3>{mode} · {findings.length} observações</h3>
      <p>A análise incide sobre o texto extraído. Não confirma factos externos, procedimentos da equipa, paginação Word ou grafismo.</p>
      {!findings.length && <p>Não foram devolvidas observações verificáveis nesta passagem. Isto não equivale a uma validação do relatório.</p>}
      <ol>{findings.map((item, index) => <li key={index}>
        <p><strong>{item.issue}</strong> · {blocks[item.block - 1]?.location} · bloco {item.block}</p>
        <blockquote>{item.excerpt}</blockquote>
        <p>{item.suggestion}</p>
      </li>)}</ol>
    </>}
  </section>;
}
