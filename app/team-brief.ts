import { Document, HeadingLevel, ImageRun, Packer, Paragraph, Table, TableCell, TableRow, TextRun, WidthType } from "docx";

type Point = { label: string; value: number };
type Chart = { title: string; source: string; points: Point[] };
type FieldBrief = { name: string; narrative: string; rows: string[][] };
export type TeamBrief = {
  school: string; code: string; pending: number;
  coverage: ReadonlyMap<string, { domain: string; source: string; available: number; considered: number | null; presented: number }>;
  domains: { name: string; fields: FieldBrief[]; strengths: string[]; improvements: string[]; questions: string[] }[];
  questionnaires: Chart[];
  perceptions: { group: string; strengths: string[]; improvements: string[] }[];
  infoescolas: Chart[];
};

const ink = "19473C";
const pct = (value: number) => value.toLocaleString("pt-PT", { maximumFractionDigits: 1 }) + "%";
const head = (text: string, level: (typeof HeadingLevel)[keyof typeof HeadingLevel] = HeadingLevel.HEADING_1) => new Paragraph({ text, heading: level, keepNext: true });
const para = (text: string) => new Paragraph({ text, spacing: { after: 100 } });
const bullet = (text: string) => new Paragraph({ text, bullet: { level: 0 }, spacing: { after: 75 } });

function table(headers: string[], rows: string[][]) {
  return new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: [headers, ...rows].map((row, i) =>
    new TableRow({ tableHeader: i === 0, cantSplit: true, children: row.map((text) => new TableCell({
      ...(i === 0 ? { shading: { fill: "DFEBE5" } } : {}),
      margins: { top: 85, bottom: 85, left: 100, right: 100 },
      children: [new Paragraph({ children: [new TextRun({ text, bold: !i, color: i ? "222222" : ink })] })],
    })) })) });
}

function chartImage(points: Point[]) {
  const canvas = document.createElement("canvas");
  canvas.width = 1000;
  canvas.height = 52 + points.length * 52;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("O navegador não conseguiu desenhar os gráficos.");
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.font = "22px Arial";
  ctx.fillStyle = "#334944";
  ctx.fillText("0%", 360, 28); ctx.fillText("100%", 884, 28);
  points.forEach((point, index) => {
    const y = 44 + 52 * index;
    ctx.fillStyle = "#334944"; ctx.fillText(point.label, 14, y + 23, 330);
    ctx.fillStyle = "#edf2ef"; ctx.fillRect(360, y, 560, 30);
    ctx.fillStyle = /nacional/i.test(point.label) ? "#456780" : "#236c56";
    ctx.fillRect(360, y, point.value * 5.6, 30);
    ctx.fillStyle = "#243d36"; ctx.fillText(pct(point.value), 928, y + 23, 68);
  });
  return new ImageRun({ type: "png", data: canvas.toDataURL("image/png"),
    transformation: { width: 580, height: Math.round(canvas.height * .58) } });
}

function charts(items: Chart[], empty: string) {
  const blocks: (Paragraph | Table)[] = [];
  for (const item of items) {
    const points = item.points.filter((p) => Number.isFinite(p.value) && p.value >= 0 && p.value <= 100);
    if (!points.length) continue;
    for (let offset = 0; offset < points.length; offset += 8) {
      blocks.push(head(item.title + (offset ? " (continuação)" : ""), HeadingLevel.HEADING_2),
        new Paragraph({ text: "Fonte: " + item.source, keepNext: true }),
        new Paragraph({ children: [chartImage(points.slice(offset, offset + 8))] }));
    }
    blocks.push(table(["Série / público", "Valor"], points.map((point) => [point.label, pct(point.value)])));
  }
  return blocks.length ? blocks : [para(empty)];
}

export async function makeTeamBrief(data: TeamBrief) {
  const body: (Paragraph | Table)[] = [
    head("Síntese de trabalho para a equipa", HeadingLevel.TITLE),
    new Paragraph({ children: [new TextRun({ text: data.school + "  |  UO " + data.code, bold: true, color: ink })] }),
    para("Avaliação Externa das Escolas — documento interno, provisório e sujeito à validação da equipa."),
    para("As tabelas por domínio apresentam uma seleção de evidências validadas, com a respetiva localização. Os gráficos apresentam dados tratados e não representam, por si sós, juízos confirmados."),
    ...(data.pending ? [para(data.pending + " extrato(s) documentais ainda não validados não foram incluídos.")] : []),
    head("Cobertura da síntese", HeadingLevel.HEADING_2),
    para("A / T / P = disponíveis / abrangidos pela triangulação atual / apresentados na síntese. Na Matriz, T conta os registos validados dos campos com triangulação atualizada; P conta as linhas nas tabelas. Nos tratamentos e relatos, n/a indica que a ligação à Matriz não é confirmada nesta unidade de contagem. Os dados podem estar representados na Matriz; não some as linhas."),
    ...(data.coverage.size ? [table(
      ["Fonte / unidade", ...data.domains.map(domain => domain.name === "Prestação do serviço educativo" ? "Serviço educativo" : domain.name), "Sem domínio"],
      [...new Set([...data.coverage.values()].map(item => item.source))].map(source => [
        source, ...[...data.domains.map(domain => domain.name), "Sem domínio"].map(domain => {
          const row = data.coverage.get(JSON.stringify([domain, source]));
          return row ? `${row.available} / ${row.considered ?? "n/a"} / ${row.presented}` : "—";
        }),
      ]),
    )] : [para("Sem registos no âmbito deste quadro.")]),
    head("1. Leitura por domínio"),
  ];
  for (const domain of data.domains) {
    body.push(head(domain.name, HeadingLevel.HEADING_2));
    for (const field of domain.fields) {
      body.push(head(field.name, HeadingLevel.HEADING_3), para(field.narrative || "Sem síntese atual validada para este campo."));
      if (field.rows.length) body.push(table(["Evidência", "Fonte / localização", "Estado"], field.rows));
    }
    body.push(head("Pontos fortes registados ou a validar", HeadingLevel.HEADING_3),
      ...(domain.strengths.length ? domain.strengths.map(bullet) : [para("Sem proposta registada. Gere ou registe uma proposta no menu Conclusões antes de exportar.")]),
      head("Áreas de melhoria registadas ou a validar", HeadingLevel.HEADING_3),
      ...(domain.improvements.length ? domain.improvements.map(bullet) : [para("Sem proposta registada. Gere ou registe uma proposta no menu Conclusões antes de exportar.")]),
      head("Questões a aprofundar pela equipa", HeadingLevel.HEADING_3), ...domain.questions.map(bullet));
  }
  body.push(head("2. Questionários à comunidade educativa"),
    para("Concordância média dos itens válidos. Os resultados traduzem perceções dos respondentes; não medem diretamente o impacto das práticas."),
    ...charts(data.questionnaires, "Não existem tratamentos de questionários com valores utilizáveis."));
  for (const item of data.perceptions) {
    body.push(head(item.group, HeadingLevel.HEADING_3),
      ...item.strengths.map((text) => bullet("Aspeto favorável percecionado: " + text)),
      ...item.improvements.map((text) => bullet("Aspeto a aprofundar: " + text)));
  }
  body.push(head("3. InfoEscolas"),
    para("Apresentam-se apenas pares escola/referência disponíveis para o mesmo indicador e período. A referência nacional é a disponibilizada na fonte; confirme o universo antes de comparar indicadores."),
    ...charts(data.infoescolas, "Não existem tratamentos InfoEscolas com pares completos escola/referência."));
  return Packer.toBlob(new Document({
    styles: { default: { document: { run: { font: "Calibri", size: 22, color: "23342F" } } } },
    sections: [{ properties: { page: { margin: { top: 950, bottom: 950, left: 880, right: 880 } } }, children: body }],
  }));
}
