"use client";

import { useState } from "react";
import { reportField, reviseReportField, type FieldRevisions, type FieldRevision } from "./report-field-revision";

type Props = {
  report: string;
  fields: { section: string; name: string }[];
  history: FieldRevisions;
  disabled?: boolean;
  onChange: (report: string, section: string, revision: FieldRevision | null) => void;
};

export function ReportFieldEditor({ report, fields, history, disabled, onChange }: Props) {
  const [selected, setSelected] = useState(fields[0]?.section || "");
  const [draft, setDraft] = useState<{ section: string; base: string; proposal: string } | null>(null);
  const [message, setMessage] = useState("");
  const current = reportField(report, selected);
  const previous = history[selected];
  function apply(restore: boolean) {
    try {
      if (disabled) return;
      if (restore && draft && draft.proposal !== draft.base &&
          !window.confirm("Repor a versão anterior e descartar a proposta que ainda não aceitaste?")) return;
      const base = restore ? previous?.after : draft?.base;
      const proposal = restore ? previous?.before : draft?.proposal;
      if (base === undefined || proposal === undefined || (!restore && draft?.section !== selected)) return;
      const updated = reviseReportField(report, selected, base, proposal, restore);
      onChange(updated, selected, restore ? null : { before: base, after: proposal.trim().replace(/\r\n|\r|\n/gu, report.includes("\r\n") ? "\r\n" : "\n") });
      setDraft(null);
      setMessage(restore ? `${selected}: versão anterior reposta na minuta.` :
        `${selected}: proposta aceite. Descarrega novamente o Word para obter esta versão. Se o juízo mudou, revê as conclusões e a classificação do domínio.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Não foi possível aplicar a revisão.");
    }
  }
  return <section className="report-field-editor" aria-label="Revisão por campo">
    <h3>Revisão por campo</h3>
    <p>Cola uma sugestão ou edita uma cópia do texto. Só «Aceitar» altera a minuta. Não é feita nenhuma chamada à API.</p>
    <div className="action-row">
      <label>Campo de análise<select value={selected} disabled={disabled || !!draft} onChange={event => {
        setSelected(event.target.value); setMessage("");
      }}>{fields.map(field => <option value={field.section} key={field.section}>{field.section} · {field.name}</option>)}</select></label>
      <button type="button" className="button secondary" disabled={disabled || !current || !!draft} onClick={() => {
        if (current) { setDraft({ section: selected, base: current.text, proposal: current.text }); setMessage(""); }
      }}>Rever este campo</button>
      <button type="button" className="button secondary" disabled={disabled || !previous || !current || current.text !== previous.after} onClick={() => apply(true)}>Repor versão anterior</button>
    </div>
    {!current && <p>O campo não foi identificado de forma inequívoca na minuta. Confirma o título e a numeração.</p>}
    {previous && current && current.text !== previous.after && <p>O campo foi alterado depois da última revisão aceite; a reposição está desativada para não sobrescrever o texto atual.</p>}
    {draft && <>
      <div className="report-field-comparison">
        <label>Texto atual<textarea rows={10} value={current?.text ?? ""} readOnly /></label>
        <label>Proposta<textarea rows={10} value={draft.proposal} onChange={event => setDraft({ ...draft, proposal: event.target.value })} /></label>
      </div>
      {current?.text !== draft.base && <p>O texto mudou desde que abriste esta revisão. Copia a proposta, fecha a revisão e volta a abri-la antes de aceitar.</p>}
      <div className="action-row">
        <button type="button" className="button primary" disabled={disabled || current?.text !== draft.base || !draft.proposal.trim() || draft.proposal.trim() === draft.base} onClick={() => apply(false)}>Aceitar</button>
        <button type="button" className="button secondary" onClick={() => { setDraft(null); setMessage("Proposta descartada. A minuta não foi alterada."); }}>Cancelar</button>
      </div>
    </>}
    {message && <p role="status">{message}</p>}
  </section>;
}
