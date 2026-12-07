import { AlignmentType, BorderStyle, Document, Footer, Header, PageNumber, Packer, Paragraph, Table, TableCell, TableRow, TextRun, WidthType } from "docx";

export const runtime = "nodejs";
const domains = ["Autoavaliação", "Liderança e gestão", "Prestação do serviço educativo", "Resultados"];
const ratings = ["Excelente", "Muito bom", "Bom", "Suficiente", "Insuficiente", "Por definir"];
const margin = { top: 1814, bottom: 1418, left: 1134, right: 1134, header: 567, footer: 397 };
const maxPages = 13;
// Reserva abaixo da altura útil A4 para diferenças de métricas entre leitores Word.
const pageBudget = 12400;
const bodyLine = 240;

type Block = { element: Paragraph | Table; height: number; keepNext?: boolean };
type Conclusion = { domain: string; rating: string; strengths: string[]; improvements: string[] };

function measuredLines(text: string, capacity: number) {
  let lines = 1, remaining = capacity;
  for (const word of text.split(/\s+/u)) {
    const length = Math.max(1, Math.ceil([...word].reduce((sum, char) => sum + (/[MWQO@%]/u.test(char) ? 1.4 : 1), 0)));
    if (length + 1 <= remaining) { remaining -= length + 1; continue; }
    lines += Math.max(1, Math.ceil(length / capacity));
    remaining = capacity - ((length - 1) % capacity + 1) - 1;
  }
  return lines;
}

function paragraph(text: string, level = 0): Block {
  const size = [20, 28, 24, 22][level];
  const line = [bodyLine, 400, 340, 310][level];
  const after = level ? 120 : 100;
  return {
    element: new Paragraph({
      children: [new TextRun({ text, font: "Tahoma", size, bold: level === 1 || level === 2, color: level === 3 ? "595959" : level ? "808080" : "000000" })],
      alignment: level ? AlignmentType.LEFT : AlignmentType.JUSTIFIED,
      spacing: { line, lineRule: "exact", before: level ? 90 : 0, after },
      keepNext: Boolean(level), keepLines: true,
    }),
    height: measuredLines(text, [85, 48, 56, 64][level]) * line + after + (level ? 90 : 0),
    keepNext: Boolean(level),
  };
}

function summaryTable(label: string, rows: { name: string; lines: string[] }[]): Block {
  const widths = [2350, 7288];
  const border = { style: BorderStyle.SINGLE, size: 4, color: "D5D5D5" };
  const all = [{ name: "Domínio", lines: [label] }, ...rows];
  return {
    element: new Table({
      width: { size: 9638, type: WidthType.DXA }, columnWidths: widths, layout: "fixed",
      borders: { top: border, bottom: border, left: border, right: border, insideHorizontal: border, insideVertical: border },
      rows: all.map(({ name, lines }, index) => new TableRow({
        cantSplit: true, tableHeader: index === 0,
        children: [[name], lines].map((texts, column) => new TableCell({
          width: { size: widths[column], type: WidthType.DXA }, margins: { top: 75, bottom: 75, left: 90, right: 90 },
          shading: { fill: index === 0 ? "D9D9D9" : column === 0 ? "F0F0F0" : "FFFFFF" },
          children: texts.map((text) => new Paragraph({
            children: [new TextRun({ text, font: "Tahoma", size: 20, bold: index === 0 || column === 0 })],
            spacing: { line: bodyLine, lineRule: "exact", after: 55 },
            keepNext: index < all.length - 1, keepLines: true,
          })),
        })),
      })),
    }),
    height: 100 + all.reduce((sum, row) => sum + 190 + Math.max(measuredLines(row.name, 17) * bodyLine + 55, row.lines.reduce((h, text) => h + measuredLines(text, 56) * bodyLine + 55, 0)), 0),
  };
}

function summaryTables(label: string, rows: { name: string; lines: string[] }[]) {
  const tables: Block[] = [];
  let batch: typeof rows = [];
  for (const row of rows) {
    if (batch.length && summaryTable(label, [...batch, row]).height > pageBudget - 1600) {
      tables.push(summaryTable(label, batch));
      batch = [];
    }
    batch.push(row);
  }
  if (batch.length) tables.push(summaryTable(label, batch));
  return tables;
}

function paginate(blocks: Block[]) {
  const pages: (Paragraph | Table)[][] = [[]];
  let used = 0;
  for (let i = 0; i < blocks.length; i++) {
    let end = i;
    while (blocks[end].keepNext && end + 1 < blocks.length) end++;
    const group = blocks.slice(i, end + 1);
    const height = group.reduce((sum, block) => sum + block.height, 0);
    if (height > pageBudget) throw new Error("Um parágrafo ou quadro é demasiado longo para uma página. Divida o texto em parágrafos mais curtos ou sintetize o quadro.");
    if (used + height > pageBudget) { pages.push([]); used = 0; }
    pages.at(-1)!.push(...group.map(({ element }) => element));
    used += height;
    i = end;
  }
  if (pages.length + 1 > maxPages) throw new Error("O conteúdo ultrapassa o orçamento de 13 páginas do modelo. Reduza as repetições ou sintetize os quadros antes de exportar. Nenhum texto foi cortado.");
  return pages;
}

export async function POST(request: Request) {
  const data = await request.json().catch(() => null);
  if (typeof data?.school !== "string" || !data.school.trim() || data.school.length > 200 ||
      typeof data?.report !== "string" || !data.report.trim() || data.report.length > 100_000) {
    return new Response("Identifique a escola e prepare uma minuta válida antes de exportar.", { status: 400 });
  }
  const school = data.school.trim();
  const report: string = data.report;
  const conclusions: Conclusion[] = domains.map((domain) => {
    const found = Array.isArray(data.conclusions) ? data.conclusions.find((c: any) => c?.domain === domain) : null;
    const items = (value: unknown) => Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && Boolean(item.trim())).map((item) => item.trim()) : [];
    return { domain, rating: ratings.includes(found?.rating) ? found.rating : "Por definir", strengths: items(found?.strengths), improvements: items(found?.improvements) };
  });
  const start = report.search(/^\s*5\.1\s*[—–.\-:]?\s*Autoavaliação\b/imu);
  if (start < 0) return new Response("A minuta não contém a secção 5.1 — Autoavaliação. Gere ou reveja a minuta antes de exportar.", { status: 422 });
  const narrative = report.slice(start).split(/^\s*(?:NOTA DE CONTROLO\s*$|6\.\s+Proposta de avaliação intercalar\b)/imu)[0];
  const blocks: Block[] = [
    paragraph("1. Introdução", 1),
    paragraph(`O presente projeto de relatório apresenta os resultados da Avaliação Externa das Escolas relativos a ${school}. Os juízos e as classificações ficam sujeitos à apreciação e validação da equipa de avaliação.`),
    paragraph("Escala de avaliação", 3),
    paragraph("Os quatro domínios são apreciados segundo a escala: Excelente, Muito bom, Bom, Suficiente e Insuficiente."),
    paragraph("2. Quadro-resumo das classificações", 1),
    summaryTable("Classificação", conclusions.map((item) => ({ name: item.domain, lines: [item.rating] }))),
    paragraph("3. Pontos fortes", 1),
    ...summaryTables("Pontos fortes", conclusions.map((item) => ({ name: item.domain, lines: item.strengths.length ? item.strengths.map((text) => "▪ " + text) : ["Por validar pela equipa."] }))),
    paragraph("4. Áreas de melhoria", 1),
    ...summaryTables("Áreas de melhoria", conclusions.map((item) => ({ name: item.domain, lines: item.improvements.length ? item.improvements.map((text) => "▪ " + text) : ["Por validar pela equipa."] }))),
    paragraph("5. Juízos avaliativos", 1),
    ...narrative.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean).map((line) =>
      /^5\.\d\.\d\b/u.test(line) ? paragraph(line, 3) : /^5\.\d\b/u.test(line) ? paragraph(line, 2) : paragraph(line)),
    paragraph("6. Proposta de avaliação intercalar", 1),
    paragraph("Proposta a apreciar pela equipa de avaliação, após validação dos juízos e da documentação de suporte."),
  ];
  try {
    const pages = paginate(blocks);
    const header = new Header({ children: [new Paragraph({ alignment: AlignmentType.RIGHT, children: [new TextRun({ text: "Avaliação Externa das Escolas", font: "Tahoma", size: 20, color: "808080" })] })] });
    const footer = new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: school, font: "Tahoma", size: 18 })] }), new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ children: [PageNumber.CURRENT], font: "Tahoma", size: 18 })] })] });
    const page = { size: { width: 11906, height: 16838 }, margin };
    const doc = new Document({
      title: `Projeto de Relatório AEE — ${school}`,
      sections: [{ properties: { page }, children: [
        new Paragraph({ spacing: { before: 1500, after: 160 }, children: [new TextRun({ text: "AVALIAÇÃO EXTERNA DAS ESCOLAS", size: 32, color: "808080", font: "Tahoma", bold: true })] }),
        new Paragraph({ spacing: { after: 160 }, children: [new TextRun({ text: "PROJETO DE RELATÓRIO", size: 44, font: "Tahoma", bold: true })] }),
        new Paragraph({ spacing: { after: 400 }, children: [new TextRun({ text: school, size: 32, font: "Tahoma", bold: true })] }),
        new Paragraph({ children: [new TextRun({ text: "[Inserir imagem da capa]", size: 20, font: "Tahoma", color: "808080" })] }),
      ] }, { properties: { page }, headers: { default: header }, footers: { default: footer },
        children: pages.flatMap((entries, i) => i ? [new Paragraph({ pageBreakBefore: true, spacing: { before: 0, after: 0, line: 20, lineRule: "exact" } }), ...entries] : entries) }],
    });
    const file = (await Packer.toBlob(doc));
    return new Response(await file.arrayBuffer(), { headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "Content-Disposition": 'attachment; filename="Projeto-Relatorio-AEE.docx"',
      "Cache-Control": "no-store",
    } });
  } catch (error) {
    return new Response(error instanceof Error ? error.message : "Não foi possível compor o relatório.", { status: 422 });
  }
}
