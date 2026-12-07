import { readFile } from "node:fs/promises";
import { join } from "node:path";
import JSZip from "jszip";
import { normalizeAcronyms } from "../../text-normalization";

export const runtime = "nodejs";
const domains = ["Autoavaliação", "Liderança e gestão", "Prestação do serviço educativo", "Resultados"];
const ratings = ["Excelente", "Muito bom", "Bom", "Suficiente", "Insuficiente", "Por definir"];
const maxPages = 13;
// Reserva abaixo da altura útil A4 para diferenças de métricas entre leitores Word.
const pageBudget = 12400;
const bodyLine = 240;

type Block = { element: string; height: number; keepNext?: boolean };
type Conclusion = { domain: string; rating: string; strengths: string[]; improvements: string[] };
type Layout = { body: string; title: string; intro: string; introBody: string; introduction: string[]; domain: string; field: string; fieldGap: string; domainGap: string[]; scaleTitle: string; scale: string[]; tables: string[] };

function xml(value: string) {
  return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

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

function paragraph(layout: Layout, text: string, level = 0, donor?: string): Block {
  const line = [bodyLine, 400, 340, 310][level];
  const after = level ? 120 : 100;
  return {
    element: (donor ?? [layout.body, layout.title, layout.domain, layout.field][level]).replace("__AEE_TEXT__", () => xml(text)),
    height: measuredLines(text, [85, 48, 56, 64][level]) * line + after + (level ? 90 : 0),
    keepNext: Boolean(level),
  };
}

function introductionParagraph(layout: Layout, parts: [string, boolean][]): Block {
  const full = parts.map(([value]) => value).join("");
  return {
    ...paragraph(layout, full, 0, layout.introBody),
    element: layout.introBody.replace(/<w:r(?:\s[^>]*)?>(?:(?!<\/w:r>)[\s\S])*?__AEE_TEXT__(?:(?!<\/w:r>)[\s\S])*?<\/w:r>/u, run =>
      parts.map(([value, red]) => {
        let next = run.replace("__AEE_TEXT__", () => xml(value));
        if (!red) return next;
        next = next.replace(/<w:color\b[^>]*\/>/gu, "");
        return next.includes("</w:rPr>")
          ? next.replace("</w:rPr>", '<w:color w:val="FF0000"/></w:rPr>')
          : next.replace("<w:t", '<w:rPr><w:color w:val="FF0000"/></w:rPr><w:t');
      }).join("")),
  };
}

function summaryTable(layout: Layout, label: string, rows: { name: string; lines: string[] }[]): Block {
  const all = [{ name: "Domínio", lines: [label] }, ...rows];
  const index = ["Classificação", "Pontos fortes", "Áreas de melhoria"].indexOf(label);
  let rowIndex = -1;
  return {
    element: layout.tables[index].replace(/<w:tr(?:\s[^>]*)?>[\s\S]*?<\/w:tr>/g, (row) => {
      if (++rowIndex === 0) return row;
      const content = rows.find((item) => item.name === domains[rowIndex - 1]);
      if (!content) return "";
      return row.replace(/<w:p(?:\s[^>]*)?>(?:(?!<\/w:p>)[\s\S])*<\/w:p>/g, (part) => part.includes("__AEE_CELL__")
        ? content.lines.map((text) => part.replace("__AEE_CELL__", () => xml(text))).join("") : part);
    }),
    height: 100 + all.reduce((sum, row) => sum + 190 + Math.max(measuredLines(row.name, 17) * bodyLine + 55, row.lines.reduce((h, text) => h + measuredLines(text, 56) * bodyLine + 55, 0)), 0),
  };
}

function summaryTables(layout: Layout, label: string, rows: { name: string; lines: string[] }[]) {
  const tables: Block[] = [];
  let batch: typeof rows = [];
  for (const row of rows) {
    if (batch.length && summaryTable(layout, label, [...batch, row]).height > pageBudget - 1600) {
      tables.push(summaryTable(layout, label, batch));
      batch = [];
    }
    batch.push(row);
  }
  if (batch.length) tables.push(summaryTable(layout, label, batch));
  return tables;
}

function paginate(blocks: Block[]) {
  const pages: string[][] = [[]];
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
  try {
    const template = await readFile(join(process.cwd(), "templates", "modelo-relatorio-igec.docx"));
    const zip = await JSZip.loadAsync(template);
    const layout: Layout = JSON.parse(await zip.file("aee-layout.json")!.async("string"));
    const p = (text: string, level = 0, donor?: string) => paragraph(layout, text, level, donor);
    let previousHeading = true;
    const bodyBlocks = normalizeAcronyms(narrative).split(/\r?\n/u).map(line => line.trim()).filter(Boolean).flatMap((line): Block[] => {
      const field = /^5\.\d\.\d\b/u.test(line);
      const domain = !field && /^5\.\d\b/u.test(line);
      const gaps = previousHeading ? [] : domain ? layout.domainGap : field ? [layout.fieldGap] : [];
      previousHeading = field || domain;
      return [...gaps.map(element => ({ element, height: 240, keepNext: true })),
        field ? p(line.replace(/^5\.\d\.\d[.\s–—:-]+/u, ""), 3) : domain ? p(line, 2) : p(line)];
    });
    const blocks: Block[] = [
      p("1. Introdução", 1, layout.intro),
      ...layout.introduction.map(element => ({ element, height: 900 })),
      introductionParagraph(layout, [
        ["O presente relatório apresenta os resultados da avaliação externa ", false],
        [`d${/^Escola\b/iu.test(school) ? "a" : "o"} ${school}`, true],
        [", realizada pela equipa de avaliadores com recurso a uma metodologia que inclui ", false],
        ["a observação da prática educativa e letiva, efetuada [indicar as datas], a análise dos documentos estruturantes, dos dados estatísticos oficiais e das respostas aos questionários de satisfação aplicados a [indicar os grupos inquiridos], bem como a visita às instalações e entrevistas a elementos da comunidade educativa, realizadas [indicar as datas]", true],
        [".", false],
      ]),
      introductionParagraph(layout, [["A equipa de avaliação externa ", false],
        ["[indicar os estabelecimentos visitados e aqueles em que se realizou a observação da prática educativa e letiva]", true], [".", false]]),
      p("Escala de avaliação", 3, layout.scaleTitle),
      ...layout.scale.map((element) => ({ element, height: 900 })),
      p("2. Quadro-resumo das classificações", 1),
      summaryTable(layout, "Classificação", conclusions.map((item) => ({ name: item.domain, lines: [item.rating] }))),
      p("3. Pontos fortes", 1),
      ...summaryTables(layout, "Pontos fortes", conclusions.map((item) => ({ name: item.domain, lines: item.strengths.length ? item.strengths : ["Por validar pela equipa."] }))),
      p("4. Áreas de melhoria", 1),
      ...summaryTables(layout, "Áreas de melhoria", conclusions.map((item) => ({ name: item.domain, lines: item.improvements.length ? item.improvements : ["Por validar pela equipa."] }))),
      p("5. Juízos avaliativos", 1),
      ...bodyBlocks,
      p("6. Proposta de avaliação intercalar", 1),
      p("Proposta a apreciar pela equipa de avaliação, após validação dos juízos e da documentação de suporte."),
    ];
    const pages = paginate(blocks);
    const county = typeof data.county === "string" ? data.county.trim().slice(0, 100) : "";
    const cleanSchool = county ? school.replace(new RegExp("[,–—-]\\s*" + county.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$", "iu"), "").trim() : school;
    const main = (await zip.file("word/document.xml")!.async("string"))
      .replaceAll("__AEE_SCHOOL_CAPS__", () => xml(cleanSchool.toLocaleUpperCase("pt-PT")))
      .replaceAll("__AEE_COUNTY_CAPS__", () => xml(county.toLocaleUpperCase("pt-PT")))
      .replace("<!--AEE_BODY-->", () => pages.flat().join(""));
    zip.file("word/document.xml", main);
    zip.file("word/footer1.xml", (await zip.file("word/footer1.xml")!.async("string")).replaceAll("__AEE_SCHOOL__", () => xml(school)));
    zip.remove("aee-layout.json");
    const file = new Blob([await zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" })]);
    return new Response(await file.arrayBuffer(), { headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "Content-Disposition": 'attachment; filename="Projeto-Relatorio-AEE.docx"',
      "Cache-Control": "no-store",
    } });
  } catch (error) {
    return new Response(error instanceof Error ? error.message : "Não foi possível compor o relatório.", { status: 422 });
  }
}
