import { reportField } from "./report-field-revision";

type Conclusion = {
  domain: string; rating: string; rationale?: string; evidenceSupport?: string;
  strengths: string[]; improvements: string[];
};
type Field = { domain: string; section: string };
export type Alignment = Record<string, { conclusions: string; narrative: string }>;

export function readAlignment(value: unknown): Alignment {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter(([domain, entry]) =>
    domain.startsWith("5.") && entry && typeof entry.conclusions === "string" &&
    typeof entry.narrative === "string"));
}

export function domainAlignment(report: string, fields: Field[], conclusion: Conclusion | undefined, previous: Alignment[string] | undefined) {
  const items = [...(conclusion?.strengths ?? []).filter(text => text.trim()).map(text => ({ label: "Ponto forte", text })),
    ...(conclusion?.improvements ?? []).filter(text => text.trim()).map(text => ({ label: "Área de melhoria", text }))];
  const conclusions = JSON.stringify([conclusion?.rating, conclusion?.rationale ?? "", conclusion?.evidenceSupport ?? "", items]);
  const sections = fields.map(field => ({ section: field.section, text: reportField(report, field.section)?.text ?? "" }));
  const narrative = JSON.stringify(sections);
  const complete = sections.length > 0 && sections.every(field => field.text.trim());
  const conclusionsChanged = Boolean(previous && previous.conclusions !== conclusions);
  const narrativeChanged = Boolean(previous && previous.narrative !== narrative);
  const status = conclusionsChanged ? "Conclusões alteradas" : narrativeChanged ? "Relatório alterado"
    : complete && previous ? "Confirmado" : "Por verificar";
  return { items, conclusions, sections, narrative, complete, status, conclusionsChanged, narrativeChanged };
}
