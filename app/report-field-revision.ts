import { reportSections } from "./report-review";

export type FieldRevision = { before: string; after: string };
export type FieldRevisions = Record<string, FieldRevision>;
const maxLength = 20_000;
const heading = /^\s*(5\.[1-4](?:\.\d+)?)\.?[ \t]+/u;
const footer = /^\s*(?:NOTA DE CONTROLO\s*$|6\.\s+Proposta de avaliação intercalar\b)/iu;

export function readFieldRevisions(value: unknown): FieldRevisions {
  if (!value || typeof value !== "object") return {};
  const entries = Object.entries(value).filter(([key, item]) =>
    key.length > 3 && reportSections.includes(key) && item &&
    typeof item.before === "string" && item.before.length <= maxLength &&
    typeof item.after === "string" && item.after.length <= maxLength);
  return Object.fromEntries(entries);
}

export function reportField(report: string, section: string) {
  if (section.length <= 3 || !reportSections.includes(section)) return null;
  const lines = [...report.matchAll(/[^\r\n]*(?:\r\n|\n|\r|$)/gu)]
    .map(line => ({ text: line[0].replace(/[\r\n]+$/u, ""), start: line.index, end: line.index + line[0].length }));
  const matches = lines.flatMap((line, index) => heading.exec(line.text)?.[1] === section ? [index] : []);
  if (matches.length !== 1) return null;
  const index = matches[0];
  const start = lines[index].end;
  const next = lines.slice(index + 1).find(line => heading.test(line.text) || footer.test(line.text));
  const end = next?.start ?? report.length;
  const raw = report.slice(start, end);
  const text = raw.trim();
  const bodyStart = text ? start + raw.indexOf(text) : start;
  return { start, end, text, bodyStart, bodyEnd: bodyStart + text.length };
}

export function protectedReportFields(report: string, revisions: FieldRevisions, includeAccepted = false) {
  if (includeAccepted || !report.trim()) return {};
  const protectedFields: Record<string, string> = {};
  for (const section of Object.keys(readFieldRevisions(revisions))) {
    const field = reportField(report, section);
    if (!field?.text) throw new Error(`${section}: não foi possível identificar o texto protegido na minuta. Confirma o título e a numeração antes de aprimorar.`);
    // Keep the current wording, including any direct edits after acceptance.
    protectedFields[section] = field.text;
  }
  return protectedFields;
}

export function preserveProtectedReportFields(candidate: string, protectedFields: Record<string, string>) {
  let result = candidate;
  for (const [section, text] of Object.entries(protectedFields)) {
    const target = reportField(result, section);
    if (!target?.text) throw new Error(`${section}: a resposta da IA não permite preservar o campo protegido. A minuta existente não foi alterada.`);
    result = result.slice(0, target.bodyStart) + text + result.slice(target.bodyEnd);
  }
  return result;
}

export function reviseReportField(report: string, section: string, expected: string, input: string, restore = false) {
  const current = reportField(report, section);
  if (!current || current.text !== expected) throw new Error("O texto atual mudou. Reabra a revisão para não sobrescrever alterações.");
  const proposal = input.trim();
  if ((!restore && !/\p{L}/u.test(proposal)) || proposal.length > maxLength) {
    throw new Error("Introduza texto avaliativo com até 20 000 caracteres.");
  }
  if (proposal.split(/\r?\n/u).some(line => heading.test(line) || footer.test(line))) {
    throw new Error("Introduza apenas o corpo do campo, sem títulos do relatório.");
  }
  const eol = report.includes("\r\n") ? "\r\n" : "\n";
  const text = proposal.replace(/\r\n|\r|\n/gu, eol);
  if (current.text && text) return report.slice(0, current.bodyStart) + text + report.slice(current.bodyEnd);
  const prefix = report.slice(0, current.start);
  const suffix = report.slice(current.end);
  return prefix + (prefix.endsWith(eol) ? "" : eol) + eol + text + (suffix ? eol + eol + suffix : "");
}
