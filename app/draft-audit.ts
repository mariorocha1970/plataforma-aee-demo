export type AuditBlock = { location: string; text: string };
export type AuditFinding = { block: number; excerpt: string; issue: string; suggestion: string; replacement?: string };
export const auditLimit = 120_000;

export const criteria = [
  "Matriz: verificar a introdução, distinguindo estabelecimentos visitados dos locais de observação; quadro de classificações, pontos fortes, áreas de melhoria, juízos por campo e referências aos anexos. Considerar apenas níveis e ofertas ministrados, incluindo pré-escolar e formação de adultos quando aplicável.",
  "Elaboração: privilegiar juízos específicos, sintéticos e fundamentados face a descrições e listas. Cerca de dez linhas por campo é uma média, não um limite. Verificar coerência entre campos, contextualização, inclusão, autonomia e flexibilidade curricular, inovação e recuperação das aprendizagens quando pertinentes, e uso dos questionários nos domínios pertinentes. Distinguir execução, resultados e impacto; não presumir causalidade.",
  "Classificação: verificar se os juízos e as evidências citadas sustentam a menção atribuída, em particular a dimensão inclusiva em Muito Bom e Excelente. Não reclassificar.",
  "Pontos fortes e áreas de melhoria: verificar coerência e ordem face aos campos, uma ideia por asserção, relevância, diversidade, prioridade, exequibilidade e proporcionalidade face à menção. Em regra, máximo de três asserções por domínio. Áreas de melhoria não são prescrições.",
  "Caixas de destaque, quando identificáveis: leitura autónoma e juízo sobre uma prática singular, sem listas de projetos ou reproduções de documentos.",
  "Avaliação intercalar, apenas se proposta: verificar fundamentação, domínios indicados e ausência de prazo no relatório.",
  "Escrita: clareza, concisão, terminologia oficial do quadro de referência e da DGEEC, siglas indispensáveis explicadas na primeira utilização, primeira menção completa a Perfil dos Alunos à Saída da Escolaridade Obrigatória, números por extenso até nove quando aplicável, ordinais com ponto, anos letivos com hífen e percentagens às décimas sem zero decimal. Assinalar recomendações diretas ou implícitas, referências a normativos, publicidade, notas de rodapé e valores monetários quando detetáveis.",
  "Nas designações, distinguir nomes oficiais de entidades de designações genéricas; usar minúsculas para documentos, órgãos e níveis quando nomeados genericamente. Conferir, entre outros, escola-sede, jardim de infância, grupos de recrutamento, assistente operacional, centro de apoio à aprendizagem, medidas de suporte à aprendizagem e à inclusão, domínios de autonomia curricular e professor bibliotecário. Não assinalar a opção de maiúscula/minúscula nas disciplinas como erro por si só.",
].join("\n");

const checks = [
  [/\b20\d{2}\s*\/\s*(?:20)?\d{2}\b/gu, "Possível ano letivo com barra", "Se designar um ano letivo, escreva-o com hífen e quatro algarismos em ambos os anos."],
  [/\b\d+[ºª]/gu, "Ordinal sem ponto", "Use um ponto antes do ordinal, por exemplo, 1.º ou 1.ª."],
  [/\b\d+[,.](?:0|\d{2,})\s*%/gu, "Precisão da percentagem", "Arredonde às décimas e omita a parte decimal quando for zero."],
  [/\b(?:recomenda-se|deve(?:m)? passar a|é necessário que a escola|a escola deve)\b/giu, "Possível prescrição", "Se for uma instrução à escola, formule antes um juízo sobre a fragilidade observada."],
  [/\b(?:Decreto[-‑]Lei|Portaria|Despacho(?: Normativo)?)\s+n[.º°o]+\s*\d+/giu, "Possível referência a normativo", "Se estiver no corpo do relatório, descreva o aspeto avaliado sem remeter para o normativo."],
  [/\d[\d ,.]*\s*(?:€|euros\b)/giu, "Possível valor monetário", "Confirme se está no corpo do relatório, onde não se devem incluir valores monetários."],
] as const;

export function auditLocally(blocks: AuditBlock[]): AuditFinding[] {
  return blocks.flatMap(({ text }, index) => checks.flatMap(([pattern, issue, suggestion]) =>
    [...text.matchAll(pattern)].map((hit) => ({
      block: index + 1,
      excerpt: text.slice(Math.max(0, hit.index - 30), hit.index + hit[0].length + 30).trim(),
      issue, suggestion,
      replacement: issue === "Ordinal sem ponto" ? hit[0].replace(/([ºª])$/u, ".$1") :
        issue === "Precisão da percentagem" ? new Intl.NumberFormat("pt-PT", {
          maximumFractionDigits: 1, useGrouping: false,
        }).format(Number.parseFloat(hit[0].replace(",", "."))) + "%" : undefined,
    }))
  ));
}

export function anchorFindings(findings: AuditFinding[], blocks: AuditBlock[]): AuditFinding[] {
  return findings.filter((item) => typeof item?.excerpt === "string" && item.excerpt.trim() &&
    Number.isInteger(item.block) && blocks[item.block - 1]?.text.includes(item.excerpt));
}
