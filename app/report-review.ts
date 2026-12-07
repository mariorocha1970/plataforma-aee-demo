export const reportSections = ["5.1", "5.1.1", "5.1.2", "5.2", "5.2.1", "5.2.2", "5.2.3",
  "5.3", "5.3.1", "5.3.2", "5.3.3", "5.3.4", "5.4", "5.4.1", "5.4.2", "5.4.3"];
type ReviewField = { section: string; domain: string; fieldId: string };
type ReviewEvidence = { fieldId: string; validated: boolean; status?: string };
type ReviewConclusion = { domain: string; rating: string; rationale?: string; evidenceSupport?: string; strengths: string[]; improvements: string[] };

export function normalizeReportTypography(value: string) {
  return value.replace(/\b(\d{1,2})\s*([ºª])/gu, "$1.$2")
    .replace(/\b((?:19|20)\d{2})\/(\d{2}|(?:19|20)\d{2})\b/gu,
      (original, start: string, end: string) =>
        Number(end) === (Number(start) + 1) % (end.length === 2 ? 100 : 10_000)
          ? `${start}-${Number(start) + 1}` : original);
}

export function reportStructureIssues(report: string): string[] {
  const lines = report.split(/\r?\n/u);
  const headings = lines.flatMap((line, index) => {
    const match = /^\s*(5\.[1-4](?:\.\d+)?)\.?\s*(?:[—–:-]\s*)?([^\d\s].*)$/u.exec(line);
    return match ? [{ section: match[1], index }] : [];
  });
  const issues: string[] = [];
  if (headings.map(item => item.section).join(",") !== reportSections.join(",")) {
    issues.push("Os domínios e campos de 5.1 a 5.4.3 devem aparecer uma única vez e pela ordem do referencial.");
  }
  for (const [i, item] of headings.entries()) {
    if (item.section.length <= 3) continue;
    const body = lines.slice(item.index + 1, headings[i + 1]?.index ?? lines.length)
      .join("\n").split(/^\s*(?:NOTA DE CONTROLO\s*$|6\.\s+Proposta de avaliação intercalar)/imu)[0];
    if (!/\p{L}/u.test(body)) issues.push(`${item.section}: campo sem texto avaliativo.`);
  }
  return issues;
}

const directive = /(?:^|[.!?]\s+)(?:importa\s|recomenda-se\b|aconselha-se\b|seria desejável\b|há que\b|é necessário\b|é preciso\b)|\b(?:deve(?:m|ria|riam)?\s+(?:promover|reforçar|assegurar|garantir|monitorizar|implementar|melhorar|proceder|definir|introduzir|consolidar)|beneficiaria(?:m)?\s+de)\b/imu;
const nominalDirective = /^(?:reforço|consolidação|aperfeiçoamento|melhoria|aumento|promoção|criação|elaboração|aprofundamento|implementação|intensificação|instituição)\s+(?:d[aoe]s?\b|n[ao]s?\b)/iu;

export function reviewReport(report: string, fields: ReviewField[], evidence: ReviewEvidence[], conclusions: ReviewConclusion[]) {
  const structure = reportStructureIssues(report);
  const checks: string[] = [];
  if (directive.test(report)) checks.push("Texto: reveja as formulações potencialmente prescritivas. Descreva o aspeto avaliado sem indicar uma solução.");
  for (const field of fields) {
    const records = evidence.filter(item => item.fieldId === field.fieldId && item.validated);
    if (!records.some(item => item.status !== "Por triangular" && item.status !== "Ausente")) {
      checks.push(`${field.section}: não há evidências validadas e trianguladas na Matriz; confirme o suporte do juízo.`);
    }
    if (records.some(item => item.status === "Contraditória")) checks.push(`${field.section}: existem evidências contraditórias; confirme que o texto reflete essa reserva.`);
  }
  for (const domain of new Set(fields.map(field => field.domain))) {
    const item = conclusions.find(value => value.domain === domain);
    if (!item || !item.rating || item.rating === "Por definir") {
      checks.push(`${domain}: classificação por definir.`);
      continue;
    }
    if (!item.rationale?.trim() || item.evidenceSupport !== "Sustentada") {
      checks.push(`${domain}: confirme a fundamentação da menção «${item.rating}» e a sua ligação aos campos avaliados.`);
    }
    if (item.strengths.length > 3 || item.improvements.length > 3) checks.push(`${domain}: o guia indica, em regra, até três asserções por domínio.`);
    if (item.improvements.some(text => directive.test(text) || nominalDirective.test(text))) {
      checks.push(`${domain}: reveja as áreas de melhoria apresentadas como ações a executar.`);
    }
  }
  return { structure, checks };
}
