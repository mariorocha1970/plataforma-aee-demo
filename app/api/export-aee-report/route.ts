import { readFile } from "node:fs/promises";
import { join } from "node:path";
import JSZip from "jszip";
import { normalizeAcronyms } from "../../text-normalization";
import { normalizeReportTypography, reportStructureIssues } from "../../report-review";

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
  text = normalizeReportTypography(text);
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
  const issues = reportStructureIssues(report);
  if (issues.length) return new Response(issues.join(" "), { status: 422 });
  const metadata = data.metadata;
  const note = (value: unknown, limit: number) => typeof value === "string" ? value.trim().slice(0, limit) : "";
  const visited = note(metadata?.visited, 1000);
  const observed = note(metadata?.observed, 1000);
  const methods = note(metadata?.methods, 1800);
  const schools = note(metadata?.schools, 3000).split(/\r?\n/u).map(line => line.split("|").map(part => part.trim())).filter(row => row[0]);
  if (schools.length > 30 || schools.some(row => row.length !== 2 || !row[1])) {
    return new Response("Na constituição da unidade orgânica, use uma linha por estabelecimento no formato «Nome | níveis/ciclos» (até 30 linhas).", { status: 422 });
  }
  if (typeof metadata?.characterization === "string" && metadata.characterization.trim().length > 12_000) {
    return new Response("A tabela de caracterização ultrapassa 12 000 caracteres. Reveja o preenchimento; nenhum dado foi cortado.", { status: 422 });
  }
  const characterization = note(metadata?.characterization, 12_000);
  const characterizationRows = characterization.split(/\r?\n/u).filter(line => line.trim())
    .map(line => line.split("|").map(cell => cell.trim()));
  if (characterizationRows.some(row => row.length > 4)) {
    return new Response("No Anexo 1, use até quatro colunas por linha, separadas por |.", { status: 422 });
  }
  const intercalary = note(metadata?.intercalary, 3000);
  const intercalaryReason = metadata?.intercalaryReason;
  const mentionsDomain = domains.some(domain => new RegExp(`(?:^|[^\\p{L}])${domain}(?:[^\\p{L}]|$)`, "iu").test(intercalary));
  if ((intercalary || intercalaryReason) && (!mentionsDomain || !["deterioração", "resultados insuficientes"].includes(intercalaryReason))) {
    return new Response("A proposta intercalar exige um fundamento elegível e um texto que indique os domínios em causa.", { status: 422 });
  }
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
      ...(schools.length ? [
        p("Constituição da unidade orgânica", 1),
        ...Array.from({ length: Math.ceil(schools.length / 15) }, (_, index) => {
          const batch = schools.slice(index * 15, index * 15 + 15);
          return {
          element: '<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/><w:tblBorders><w:bottom w:val="single"/><w:insideH w:val="single"/></w:tblBorders></w:tblPr><w:tblGrid><w:gridCol w:w="5200"/><w:gridCol w:w="2800"/></w:tblGrid>' +
            [["Estabelecimento de educação e ensino", "Níveis/ciclos"], ...batch].map((row, i) => '<w:tr><w:trPr><w:cantSplit/>' + (i ? "" : '<w:tblHeader/>') + '</w:trPr>' +
              row.map(value => '<w:tc>' + p(value).element + '</w:tc>').join("") + '</w:tr>').join("") + '</w:tbl>',
          height: (batch.length + 1) * 460,
          };
        }),
      ] : []),
      p("1. Introdução", 1, layout.intro),
      ...layout.introduction.map(element => ({ element, height: 900 })),
      introductionParagraph(layout, [
        ["O presente relatório apresenta os resultados da avaliação externa ", false],
        [`d${/^Escola\b/iu.test(school) ? "a" : "o"} ${school}`, true],
        [".", false],
      ]),
      ...(methods ? [p(methods, 0, layout.introBody)] : []),
      introductionParagraph(layout, [["Estabelecimentos visitados: ", false], [visited || "[a confirmar pela equipa]", !visited]]),
      introductionParagraph(layout, [["Observação da prática educativa e letiva: ", false], [observed || "[estabelecimentos a confirmar pela equipa]", !observed]]),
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
      ...(intercalary ? [p("6. Proposta de avaliação intercalar", 1), p(`Fundamento: ${intercalaryReason}.`), p(intercalary)] : []),
    ];
    const pages = paginate(blocks);
    const county: string = typeof data.county === "string" ? data.county.trim().slice(0, 100) : "";
    const identityRows = [["Estabelecimento de ensino", school], ["Concelho", county || "Por preencher"]];
    const widths = [3900, 2250, 1300, 1300];
    const labels = /^(?:oferta formativa|ação social escolar|recursos humanos|total)$/iu;
    const annexRows: string[][] = [...identityRows, ...characterizationRows.filter(row => !/^(?:estabelecimento de ensino|concelho)$/iu.test(row[0]))];
    const annexTable = '<w:tbl><w:tblPr><w:tblW w:w="8750" w:type="dxa"/><w:tblBorders>' +
      ["top", "left", "bottom", "right", "insideH", "insideV"].map(edge => `<w:${edge} w:val="single" w:sz="4" w:color="CBD7D1"/>`).join("") +
      '</w:tblBorders><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>' +
      widths.map(width => `<w:gridCol w:w="${width}"/>`).join("") + '</w:tblGrid>' +
      annexRows.map(row => '<w:tr><w:trPr><w:cantSplit/></w:trPr>' + widths.map((width, i) =>
        `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>${labels.test(row[0]) ? '<w:shd w:fill="DFEBE5"/>' : ""}</w:tcPr>` +
        (row[i] || "").split(/<br\s*\/?>/iu).map(line => p(line).element).join("") + '</w:tc>').join("") + '</w:tr>').join("") + '</w:tbl>';
    const cleanSchool = county ? school.replace(new RegExp("[,–—-]\\s*" + county.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$", "iu"), "").trim() : school;
    const coverSize = cleanSchool.length > 50 ? 27 : 34;
    const main = (await zip.file("word/document.xml")!.async("string"))
      .replace(/<w:r(?:\s[^>]*)?>(?:(?!<\/w:r>)[\s\S])*?<w:t(?:\s[^>]*)?>(__AEE_SCHOOL_CAPS__|RELATÓRIO)<\/w:t>(?:(?!<\/w:r>)[\s\S])*?<\/w:r>/gu,
        (run, content: string) => run.replace(/(<w:sz(?:Cs)?\s+w:val=")\d+/gu, (_match, prefix: string) => prefix + (content === "RELATÓRIO" ? 26 : coverSize)))
      .replace(/<w:highlight\b[^>]*\/>/gu, "")
      .replaceAll("__AEE_SCHOOL_CAPS__", () => xml(cleanSchool.toLocaleUpperCase("pt-PT")))
      .replaceAll("__AEE_COUNTY_CAPS__", () => xml(county.toLocaleUpperCase("pt-PT")))
      .replace("<!--AEE_BODY-->", () => pages.flat().join("") + '<w:p><w:pPr><w:pageBreakBefore/></w:pPr></w:p>' +
        p("Anexos", 1).element + p("Anexo 1 – Caracterização", 2).element + annexTable);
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
