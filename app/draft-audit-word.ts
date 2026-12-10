import type { AuditBlock, AuditFinding } from "./draft-audit";

const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const blue = "17508A";
const green = "17633B";
const normal = (text: string) => text.replace(/\s+/gu, " ").trim();
const note = (item: AuditFinding) => `Observação — ${item.issue}: ${item.suggestion}`;
const alternative = (item: AuditFinding) => item.replacement?.trim() ? `Redação alternativa — ${item.replacement.trim()}` : "";

export async function auditWord(file: File, blocks: AuditBlock[], findings: AuditFinding[] = []) {
  if (!/\.docx$/i.test(file.name)) {
    const { Document, Packer, Paragraph, TextRun } = await import("docx");
    const children = [
      new Paragraph({ children: [new TextRun({ text: "Transcrição do texto extraído do PDF — não reproduz o layout original.", bold: true })] }),
      ...blocks.flatMap((block, index) => [
        new Paragraph({ children: [new TextRun({ text: block.location, bold: true })] }),
        ...block.text.split("\n").map((line) => new Paragraph(line)),
        ...findings.filter((item) => item.block === index + 1).flatMap((item) => [
          new Paragraph({ children: [new TextRun({ text: `Excerto: «${item.excerpt}». ${note(item)}`, color: blue })] }),
          ...(alternative(item) ? [new Paragraph({ children: [new TextRun({ text: alternative(item), color: green })] })] : []),
        ]),
      ]),
    ];
    return Packer.toBlob(new Document({ sections: [{ children }] }));
  }
  if (!findings.length) return file;
  const { default: JSZip } = await import("jszip");
  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  const part = zip.file("word/document.xml");
  if (!part) throw new Error("O Word não contém uma secção de texto editável.");
  const xml = new DOMParser().parseFromString(await part.async("string"), "application/xml");
  const body = xml.getElementsByTagNameNS(w, "body")[0];
  if (!body) throw new Error("Não foi possível ler a estrutura Word para inserir as propostas.");
  const paragraphs = Array.from(body.getElementsByTagNameNS(w, "p"))
    .filter((p) => p.parentNode === body || (p.parentNode as Element | null)?.localName === "tc")
    .map((element) => ({ element, text: normal(Array.from(element.getElementsByTagNameNS(w, "t")).map((t) => t.textContent).join("")) }));
  const cursors = new Map<Element, Element>();
  const section = Array.from(body.children).find((element) => element.namespaceURI === w && element.localName === "sectPr") ?? null;
  const create = (tag: string) => xml.createElementNS(w, `w:${tag}`);
  function annotation(message: string, ink = blue) {
    const p = create("p");
    const run = create("r");
    const props = create("rPr");
    const color = create("color");
    color.setAttributeNS(w, "w:val", ink);
    const text = create("t");
    text.textContent = message;
    props.append(color); run.append(props, text); p.append(run);
    return p;
  }
  let hasAppendix = false;
  for (const item of findings) {
    const excerpt = normal(item.excerpt);
    const matches = excerpt ? paragraphs.filter(({ text }) => text.includes(excerpt)) : [];
    if (matches.length === 1) {
      const { element } = matches[0];
      const anchor = cursors.get(element) ?? element;
      const next = annotation(note(item));
      anchor.after(next);
      if (alternative(item)) {
        const proposed = annotation(alternative(item), green);
        next.after(proposed);
        cursors.set(element, proposed);
      } else cursors.set(element, next);
    } else {
      if (!hasAppendix) body.insertBefore(annotation("Propostas sem localização inequívoca no Word"), section);
      hasAppendix = true;
      body.insertBefore(annotation(`${blocks[item.block - 1]?.location ?? "Texto extraído"}, bloco ${item.block}. Excerto: «${item.excerpt}». ${note(item)}`), section);
      if (alternative(item)) body.insertBefore(annotation(alternative(item), green), section);
    }
  }
  zip.file("word/document.xml", new XMLSerializer().serializeToString(xml));
  return zip.generateAsync({ type: "blob", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" });
}
