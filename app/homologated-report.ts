import { reportStructureIssues } from "./report-review";
import { canonicalReportDomain, type ValidatedReportStructure } from "./validated-report-structure";

type Field = { id: string; section: string; domain: string; name: string };
const ratings = ["Excelente", "Muito bom", "Bom", "Suficiente", "Insuficiente"] as const;
export type HomologatedReport = {
  file: Blob;
  name: string;
  importedAt: string;
  report: string;
  narratives: Record<string, string>;
  conclusions: { domain: string; rating: typeof ratings[number]; strengths: string[]; improvements: string[]; rationale: string; ratingLocked: true }[];
};
const key = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

export function extractHomologatedFields(text: string, fields: Field[], structure: ValidatedReportStructure) {
  const lines = text.split(/\r?\n/u);
  const start = lines.findIndex(line => /^(?:5 )?juizos avaliativos$/u.test(key(line)));
  if (start < 0) throw new Error("Não foi encontrada a secção «5. Juízos avaliativos» no Word.");
  const source = lines.slice(start + 1);
  const headings = fields.flatMap((field, index) => {
    const domainSection = field.section.slice(0, 3);
    return [
      ...(index === 0 || fields[index - 1].domain !== field.domain ? [{ section: domainSection, title: field.domain, id: "" }] : []),
      { section: field.section, title: field.name, id: field.id },
    ];
  });
  const names = new Map(headings.flatMap(h => [
    [key(h.title), h.section] as const,
    [key(h.section + " " + h.title), h.section] as const,
  ]));
  const blocks: string[] = [];
  const narratives: Record<string, string> = {};
  const found: { section: string; index: number }[] = [];
  let end = source.length;
  for (const [index, line] of source.entries()) {
    const value = key(line);
    if (/^(?:(?:6 )?proposta de avaliacao intercalar|anexos?(?: |$)|data \d|a equipa de avaliacao externa |equipa de avaliacao externa )/u.test(value)) { end = index; break; }
    const section = names.get(value);
    if (section) found.push({ section, index });
  }
  if (found.map(item => item.section).join(",") !== headings.map(item => item.section).join(",")) {
    const missing = headings.filter(item => !found.some(f => f.section === item.section));
    throw new Error(missing.length ? `Campos ou domínios em falta: ${missing.map(m => m.title).join(", ")}.`
      : "Os títulos dos domínios ou campos do relatório estão repetidos ou fora da ordem do referencial.");
  }
  for (const [index, heading] of headings.entries()) {
    blocks.push(`${heading.section}${heading.id ? ". " : " — "}${heading.title}`);
    if (!heading.id) continue;
    const body = source.slice(found[index].index + 1, found[index + 1]?.index ?? end).join("\n").trim();
    narratives[heading.id] = body;
    blocks.push(body);
  }
  const report = blocks.join("\n\n");
  const issues = reportStructureIssues(report);
  if (issues.length) throw new Error(issues.join(" "));
  const tables = structure.warnings.filter(item => !/^Não foi possível confirmar/u.test(item));
  if (tables.length) throw new Error(tables.join(" "));
  const conclusions: HomologatedReport["conclusions"] = [...new Set(fields.map(field => field.domain))].map(domain => {
    const canonical = canonicalReportDomain(domain)!;
    const rating = ratings.find(r => r === structure.classificacoes.find(item => item.dominio === canonical)?.classificacao);
    if (!rating) throw new Error(`Classificação não reconhecida para ${domain}.`);
    return { domain, rating, strengths: structure.pontosFortes[canonical] ?? [],
      improvements: structure.areasMelhoria[canonical] ?? [], rationale: "Classificação constante do relatório final homologado.", ratingLocked: true };
  });
  return { report, narratives, conclusions };
}
