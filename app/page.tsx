"use client";

import { ChangeEvent, useEffect, useMemo, useRef, useState } from "react";
import { normalizeAcronyms } from "./text-normalization";
import { reportEvidencePacket } from "./report-evidence-packet";
import { normalizeReportTypography, reviewReport, reportStructureIssues } from "./report-review";
import { ReportFieldEditor } from "./report-field-editor";
import { domainAlignment, readAlignment, type Alignment } from "./report-domain-alignment";
import { DraftAuditPanel } from "./draft-audit-panel";
import { preserveProtectedReportFields, protectedReportFields, readFieldRevisions, reportField, type FieldRevisions } from "./report-field-revision";
import { extractHomologatedFields, type HomologatedReport } from "./homologated-report";
import { SchoolPicker, homologatedSchoolMatch, readSchoolWorkspace, schoolNameMatches, writeSchoolWorkspace, type CatalogSchool } from "./school-workspaces";
import { extractReportSchool, extractVisitedSchools, parseValidatedReportPdf, parseValidatedReportTables, SIMPLIFIED_DOMAINS, SIMPLIFIED_MOTOR_RELEASE, type ValidatedReportStructure } from "./validated-report-structure";

const APP_BUILD = "2026.12.30-v40.25.1";
const SIMPLIFIED_REPORT_VERSION = "2026.11.24-v39.4";
const ANALYSIS_ENGINE_VERSION = 19;
const MAIN_STORAGE_KEY = "aee-piloto-v2";
const RECOVERY_DB_NAME = "plataforma-aee-recovery";
const RECOVERY_STORE_NAME = "snapshots";

type RecoverySnapshot = { id?: number; createdAt: string; reason: string; serialized: string };

function openRecoveryDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = window.indexedDB.open(RECOVERY_DB_NAME, 1);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(RECOVERY_STORE_NAME)) database.createObjectStore(RECOVERY_STORE_NAME, { keyPath: "id", autoIncrement: true });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Não foi possível abrir o histórico de recuperação."));
  });
}

async function createAutomaticRecoveryPoint(reason: string) {
  const serialized = window.localStorage.getItem(MAIN_STORAGE_KEY);
  if (!serialized) return false;
  JSON.parse(serialized);
  const database = await openRecoveryDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(RECOVERY_STORE_NAME, "readwrite");
    transaction.objectStore(RECOVERY_STORE_NAME).add({ createdAt: new Date().toISOString(), reason, serialized } satisfies RecoverySnapshot);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error("Não foi possível criar a versão de recuperação."));
  });
  const snapshots = await new Promise<RecoverySnapshot[]>((resolve, reject) => {
    const request = database.transaction(RECOVERY_STORE_NAME, "readonly").objectStore(RECOVERY_STORE_NAME).getAll();
    request.onsuccess = () => resolve(request.result as RecoverySnapshot[]);
    request.onerror = () => reject(request.error);
  });
  const obsolete = snapshots.sort((a, b) => Number(b.id || 0) - Number(a.id || 0)).slice(5);
  if (obsolete.length) await new Promise<void>((resolve) => {
    const transaction = database.transaction(RECOVERY_STORE_NAME, "readwrite");
    obsolete.forEach((snapshot) => snapshot.id && transaction.objectStore(RECOVERY_STORE_NAME).delete(snapshot.id));
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => resolve();
  });
  database.close();
  return true;
}

async function latestAutomaticRecoveryPoint() {
  const database = await openRecoveryDatabase();
  const snapshots = await new Promise<RecoverySnapshot[]>((resolve, reject) => {
    const request = database.transaction(RECOVERY_STORE_NAME, "readonly").objectStore(RECOVERY_STORE_NAME).getAll();
    request.onsuccess = () => resolve(request.result as RecoverySnapshot[]);
    request.onerror = () => reject(request.error);
  });
  database.close();
  return snapshots.sort((a, b) => Number(b.id || 0) - Number(a.id || 0))[0] || null;
}

type View = "visao" | "documentos" | "privacidade" | "analise" | "estatistica" | "evidencias" | "entrevistas" | "triangulacao" | "relatorio" | "simplificados" | "conclusoes" | "revisao";
type EvidenceStatus = "Confirmada" | "Por triangular" | "Contraditória" | "Ausente";
type Strength = "Forte" | "Moderada" | "Insuficiente";
type TriangulationLevel = "Confirmada" | "Parcial" | "Não realizada" | "Contraditória";
type Rating = "Excelente" | "Muito bom" | "Bom" | "Suficiente" | "Insuficiente" | "Por definir";
type IndicatorApplicability = "Aplicável" | "Por confirmar" | "Não aplicável";
type IndicatorSuggestion = {
  evidenceId: number;
  indicatorId: string;
  justification: string;
  confidence: "Alta" | "Média";
};

type SimplifiedAudience = "alunos" | "familias";
type SimplifiedReportContent = {
  introducao: string;
  pontosFortes: Record<string, string[]>;
  areasMelhoria: Record<string, string[]>;
  projetosInteressantes: string[];
  papelFamilias: string[];
  classificacoes: Array<{ dominio: string; classificacao: string }>;
  generation?: { version: string; mode: "ai-validated" };
};
type SimplifiedGraph = { id: string; name: string; file: File; preview: string; width: number; height: number; audience?: SimplifiedAudience };

type DomainConclusion = {
  domain: string;
  strengths: string[];
  improvements: string[];
  rating: Rating;
  rationale: string;
  ratingLocked?: boolean;
  evidenceSupport?: "Sustentada" | "Parcialmente sustentada" | "Não sustentada" | "Por validar";
  supportWarning?: string;
};

type Field = {
  id: string;
  section: string;
  domain: string;
  name: string;
  referents: string[];
};

type Evidence = {
  id: number;
  fieldId: string;
  claim: string;
  source: string;
  sourceType: "Documental" | "Quantitativa" | "Testemunhal" | "Normativa";
  location: string;
  status: EvidenceStatus;
  strength: Strength;
  validated: boolean;
  indicatorIds?: string[];
  statisticalTreatmentId?: string;
  statisticalEvidenceUse?: "academic-comparison" | "context-only";
  statisticalScopeCode?: string;
  interviewAgendaId?: InterviewAgenda["id"];
  interviewPanel?: string;
};

type CandidateEvidence = Evidence & {
  matchedTerms: string[];
  analysis: string;
};

type Interview = {
  id: number;
  agendaId?: InterviewAgenda["id"];
  panel: string;
  fieldId: string;
  summary: string;
};

type InterviewCandidate = {
  id: number;
  agendaId?: InterviewAgenda["id"];
  panel: string;
  fieldId: string;
  synthesis: string;
  location: string;
  nature: "perceção" | "prática relatada" | "resultado referido" | "impacto alegado";
  support: string[];
  reservations: string[];
  questions: string[];
};

type InterviewQuestionDraft = {
  id: string;
  agendaId: InterviewAgenda["id"];
  panel: string;
  fieldId: string;
  question: string;
  rationale: string;
  references: string[];
  answer: string;
  origin?: "ai" | "manual";
};

type InterviewAgenda = {
  id: "1A" | "1B" | "1C" | "1D" | "1E" | "2A" | "2B" | "2C";
  group: "1" | "2";
  title: string;
  subtitle?: string;
  source: string;
  panels: string[];
  note?: string;
};

const interviewAgendas: InterviewAgenda[] = [
  {
    id: "1A", group: "1", title: "Escola com ensino secundário", subtitle: "Eventualmente com 2.º e 3.º ciclos.", source: "Agenda_Trabalho_1A-2024.pdf",
    panels: ["Conselho Geral", "Equipa de Autoavaliação", "Coordenadores de Departamento e de Curso, responsáveis por outras estruturas de coordenação educativa e supervisão pedagógica e Secção de Formação e Monitorização do CFAE", "Alunos, Associação de Estudantes e Ex-alunos", "Docentes e técnicos dos serviços técnico-pedagógicos e de orientação vocacional e EMAEI", "Associação de Pais e Encarregados de Educação e representantes dos pais de turma", "Diretores de Turma e respetivos coordenadores", "Assistentes Técnicos e Operacionais", "Empresas, Autarquia e outros representantes da comunidade local", "Docentes sem cargos, incluindo professores e formadores dos cursos profissionais", "Elementos da comunidade educativa que a equipa considere importantes", "Diretor e respetiva equipa"]
  },
  {
    id: "1B", group: "1", title: "Escola profissional pública ou privada", source: "Agenda_Trabalho_1B-2024.pdf",
    panels: ["Conselho Geral, órgão consultivo ou entidade proprietária", "Equipa de Autoavaliação", "Alunos, Associação de Estudantes e Ex-alunos", "Diretores de Curso, orientadores da PAP e orientadores da FCT", "Docentes e técnicos dos serviços técnico-pedagógicos e de orientação vocacional e EMAEI", "Associação de Pais e Encarregados de Educação e representantes dos pais de turma", "Coordenadores de Departamento, responsáveis por outras estruturas de coordenação educativa e supervisão pedagógica e responsável pela formação contínua", "Assistentes Técnicos e Operacionais ou pessoal administrativo e auxiliar", "Diretores de Turma e respetivos coordenadores", "Docentes e formadores sem cargos", "Elementos da comunidade educativa que a equipa considere importantes", "Tutores, empresas, Autarquia e outros representantes da comunidade local", "Diretor ou Diretor Pedagógico e respetiva equipa"]
  },
  {
    id: "1C", group: "1", title: "Estabelecimento particular e cooperativo com ensino secundário", subtitle: "Eventualmente com 2.º e 3.º ciclos.", source: "Agenda_Trabalho_1C-2024.pdf",
    panels: ["Entidade titular", "Equipa de Autoavaliação", "Coordenadores de Departamento e de Curso, responsáveis por outras estruturas de coordenação educativa e supervisão pedagógica e responsável pela formação contínua", "Alunos, Associação de Estudantes e Ex-alunos", "Docentes e técnicos dos serviços técnico-pedagógicos e de orientação vocacional e EMAEI", "Associação de Pais e Encarregados de Educação e representantes dos pais de turma", "Diretores de Turma e respetivos coordenadores", "Pessoal administrativo e auxiliar", "Empresas, Autarquia e outros representantes da comunidade local", "Docentes sem cargos, incluindo professores e formadores dos cursos profissionais", "Elementos da comunidade educativa que a equipa considere importantes", "Diretor Pedagógico e respetiva equipa"]
  },
  {
    id: "1D", group: "1", title: "Estabelecimento particular e cooperativo com educação pré-escolar e ensino básico", subtitle: "Eventualmente com ensino secundário.", source: "Agenda_Trabalho_1D-2024.pdf",
    panels: ["Entidade titular", "Equipa de Autoavaliação", "Alunos do 4.º ano, durante a visita às salas do 1.º ciclo", "Alunos, Associação de Estudantes e Ex-alunos", "Coordenadores de Departamento e de Curso, responsáveis por outras estruturas de coordenação educativa e supervisão pedagógica e responsável pela formação contínua", "Associação de Pais e Encarregados de Educação e representantes dos pais de turma", "Diretores de Turma e respetivos coordenadores", "Pessoal administrativo e auxiliar", "Docentes e técnicos dos serviços técnico-pedagógicos e de orientação vocacional e EMAEI", "Docentes sem cargos, incluindo professores e formadores dos cursos profissionais", "Elementos da comunidade educativa que a equipa considere importantes", "Empresas, Autarquia e outros representantes da comunidade local", "Diretor Pedagógico e respetiva equipa"]
  },
  {
    id: "1E", group: "1", title: "Escola de ensino artístico especializado", source: "Agenda_Trabalho_1E-2024.pdf",
    panels: ["Conselho Geral ou entidade titular", "Equipa de Autoavaliação", "Alunos, Associação de Estudantes e Ex-alunos", "Coordenadores de Departamento, responsáveis por outras estruturas de coordenação educativa e supervisão pedagógica e responsável pela formação contínua", "Docentes e técnicos dos serviços técnico-pedagógicos e de orientação vocacional e EMAEI", "Associação de Pais e Encarregados de Educação e representantes dos pais de turma", "Assistentes Técnicos e Operacionais ou pessoal administrativo e auxiliar", "Diretores de Turma e respetivos coordenadores", "Representantes de outras escolas, para análise da articulação", "Docentes e formadores sem cargos", "Elementos da comunidade educativa que a equipa considere importantes", "Parceiros, Autarquia e outros representantes da comunidade local", "Diretor ou Diretor Pedagógico e respetiva equipa"]
  },
  {
    id: "2A", group: "2", title: "Agrupamento com apenas uma escola de 2.º e 3.º ciclos e/ou secundário", source: "Agenda_Trabalho_2A-2024.pdf",
    panels: ["Conselho Geral", "Equipa de Autoavaliação", "Alunos do 4.º ano, durante a visita às escolas do 1.º ciclo", "Coordenadores de Departamento e de Curso, responsáveis por outras estruturas de coordenação educativa e supervisão pedagógica e Secção de Formação e Monitorização do CFAE", "Associação de Pais e Encarregados de Educação e representantes dos pais de turma", "Alunos, Associação de Estudantes e Ex-alunos", "Diretores de Turma e respetivos coordenadores", "Assistentes Técnicos e Operacionais", "Docentes e técnicos dos serviços técnico-pedagógicos e de orientação vocacional e EMAEI", "Docentes sem cargos, incluindo professores dos cursos profissionais", "Elementos da comunidade educativa que a equipa considere importantes", "Empresas, Autarquia e outros representantes da comunidade local", "Diretor e respetiva equipa"],
    note: "A agenda admite a entrevista a dois painéis de alunos do 4.º ano, em escolas de contextos diferenciados, se a equipa o considerar imprescindível."
  },
  {
    id: "2B", group: "2", title: "Agrupamento com uma EB2,3 além da escola-sede", source: "Agenda_Trabalho_2B-2024.pdf",
    panels: ["Conselho Geral", "Equipa de Autoavaliação", "Em simultâneo — Grupo 1: alunos do 4.º ano numa EB1; Grupo 2: alunos dos 2.º e 3.º ciclos na EB2,3", "Coordenadores de Departamento e de Curso, responsáveis por outras estruturas de coordenação educativa e supervisão pedagógica e Secção de Formação e Monitorização do CFAE", "Associação de Pais e Encarregados de Educação e representantes dos pais de turma", "Alunos, Associação de Estudantes e Ex-alunos da escola-sede", "Diretores de Turma e respetivos coordenadores", "Assistentes Técnicos e Operacionais", "Docentes e técnicos dos serviços técnico-pedagógicos e de orientação vocacional e EMAEI", "Docentes sem cargos, incluindo professores e formadores dos cursos profissionais", "Elementos da comunidade educativa que a equipa considere importantes", "Empresas, Autarquia e outros representantes da comunidade local", "Diretor e respetiva equipa"],
    note: "O terceiro momento decorre em simultâneo, através da divisão da equipa de avaliação nos dois grupos indicados."
  },
  {
    id: "2C", group: "2", title: "Agrupamento com duas ou mais EB2,3 além da escola-sede", source: "Agenda_Trabalho_2C-2024.pdf",
    panels: ["Conselho Geral", "Alunos dos 2.º e 3.º ciclos da primeira EB2,3 visitada — entrevista realizada por uma parte da equipa", "Equipa de Autoavaliação", "Em simultâneo — Grupo 1: alunos do 4.º ano numa EB1; Grupo 2: alunos dos 2.º e 3.º ciclos da segunda EB2,3 visitada", "Coordenadores de Departamento e de Curso, responsáveis por outras estruturas de coordenação educativa e supervisão pedagógica e Secção de Formação e Monitorização do CFAE", "Associação de Pais e Encarregados de Educação e representantes dos pais de turma", "Alunos, Associação de Estudantes e Ex-alunos da escola-sede", "Diretores de Turma e respetivos coordenadores", "Assistentes Técnicos e Operacionais", "Docentes e técnicos dos serviços técnico-pedagógicos e de orientação vocacional e EMAEI", "Docentes sem cargos, incluindo professores e formadores dos cursos profissionais", "Elementos da comunidade educativa que a equipa considere importantes", "Empresas, Autarquia e outros representantes da comunidade local", "Diretor e respetiva equipa"],
    note: "O quarto momento decorre em simultâneo, através da divisão da equipa de avaliação nos dois grupos indicados."
  }
];

type FileAnalysis = {
  status: "A aguardar" | "A ler" | "Privacidade" | "Lido" | "OCR necessário" | "Erro";
  extractedChars: number;
  candidates: number;
  detail: string;
};

type TextChunk = { text: string; location: string };

type PreparedDocument = {
  source: string;
  chunks: TextChunk[];
  status: "Pronto" | "A analisar" | "Concluído" | "Erro";
  message: string;
};

type AnalysisBlock = { text: string; label: string };

type AiFieldAnalysis = {
  campo: string;
  pertinente: boolean;
  sintese: string;
  evidencias: string[];
  pontosFortes: string[];
  areasMelhoria: string[];
  reservas: string[];
  robustez: "sem evidência" | "fraca" | "moderada" | "forte";
};

type PrivacyCategory = "Institucional público" | "Estatístico agregado" | "Interno" | "Contém dados pessoais";
type PrivacyRisk = "Baixo" | "Moderado" | "Elevado";
type PrivacyFinding = {
  id: string;
  kind: "Contacto" | "Identificador" | "Nome possível" | "Informação sensível";
  value: string;
  location: string;
  redacted: boolean;
};
type PrivacyReview = {
  source: string;
  category: PrivacyCategory;
  risk: PrivacyRisk;
  findings: PrivacyFinding[];
  originalChunks: TextChunk[];
  sanitizedChunks: TextChunk[];
};

type StatisticalRecord = {
  id: number;
  fieldId: string;
  indicator: string;
  value: string;
  context: string;
  source: string;
  location: string;
  dataset?: "infoescolas" | "general";
  comparisonKey?: string;
  period?: string;
  seriesRole?: "school" | "national" | "other";
  evidenceUse?: "academic-comparison" | "context-only";
  sourceKey?: string;
  sourceScope?: string;
  sourceScopeCode?: string;
};

type StatisticalTreatment = {
  id: string;
  fieldId: string;
  indicator: string;
  unit: "%" | "valor";
  summary: string;
  recordIds: number[];
  sources: string[];
  points: Array<{ label: string; value: number; source: string }>;
  minimum: number | null;
  maximum: number | null;
  average: number | null;
  respondentGroup?: "Alunos" | "Encarregados de educação" | "Docentes" | "Não docentes";
  strengths: string[];
  improvements: string[];
  evidenceUse?: "academic-comparison" | "context-only";
  sourceKeys?: string[];
};

type QuestionnaireComment = {
  id: number;
  group: "Alunos" | "Encarregados de educação" | "Docentes" | "Não docentes";
  text: string;
  source: string;
};

const fields: Field[] = [
  { id: "auto-dev", section: "5.1.1", domain: "Autoavaliação", name: "Desenvolvimento", referents: ["Organização e sustentabilidade da autoavaliação", "Planeamento estratégico da autoavaliação"] },
  { id: "auto-impacto", section: "5.1.2", domain: "Autoavaliação", name: "Consistência e impacto", referents: ["Consistência das práticas de autoavaliação", "Impacto das práticas de autoavaliação"] },
  { id: "lider-visao", section: "5.2.1", domain: "Liderança e gestão", name: "Visão e estratégia", referents: ["Visão estratégica orientada para a qualidade das aprendizagens", "Documentos orientadores da escola"] },
  { id: "lider-lideranca", section: "5.2.2", domain: "Liderança e gestão", name: "Liderança", referents: ["Mobilização da comunidade educativa", "Desenvolvimento de projetos, parcerias e soluções que promovam a qualidade das aprendizagens"] },
  { id: "lider-gestao", section: "5.2.3", domain: "Liderança e gestão", name: "Gestão", referents: ["Práticas de gestão e organização das crianças e dos alunos", "Ambiente escolar", "Organização, afetação e formação dos recursos humanos", "Organização e afetação dos recursos materiais", "Comunicação interna e externa"] },
  { id: "serv-bemestar", section: "5.3.1", domain: "Prestação do serviço educativo", name: "Desenvolvimento pessoal e bem-estar das crianças e dos alunos", referents: ["Desenvolvimento pessoal e emocional das crianças e dos alunos", "Apoio ao bem-estar das crianças e alunos"] },
  { id: "serv-oferta", section: "5.3.2", domain: "Prestação do serviço educativo", name: "Oferta educativa e gestão curricular", referents: ["Oferta educativa", "Inovação curricular e pedagógica", "Articulação curricular"] },
  { id: "serv-ensino", section: "5.3.3", domain: "Prestação do serviço educativo", name: "Ensino, aprendizagem e avaliação", referents: ["Estratégias de ensino e aprendizagem orientadas para o sucesso", "Promoção da equidade e inclusão de todas as crianças e de todos os alunos", "Avaliação para e das aprendizagens", "Recursos educativos", "Envolvimento das famílias na vida escolar"] },
  { id: "serv-plan", section: "5.3.4", domain: "Prestação do serviço educativo", name: "Planificação e acompanhamento das práticas educativa e letiva", referents: ["Mecanismos de autorregulação", "Mecanismos de regulação por pares e trabalho colaborativo", "Mecanismos de regulação pelas lideranças"] },
  { id: "res-acad", section: "5.4.1", domain: "Resultados", name: "Resultados académicos", referents: ["Resultados do ensino básico geral", "Resultados do ensino secundário", "Resultados de outras ofertas formativas", "Resultados para a equidade, inclusão e excelência"] },
  { id: "res-sociais", section: "5.4.2", domain: "Resultados", name: "Resultados sociais", referents: ["Participação na vida da escola e assunção de responsabilidades", "Cumprimento das regras e disciplina", "Solidariedade e cidadania", "Impacto da escolaridade no percurso dos alunos"] },
  { id: "res-recon", section: "5.4.3", domain: "Resultados", name: "Reconhecimento da comunidade", referents: ["Grau de satisfação da comunidade educativa", "Valorização dos sucessos dos alunos", "Contributo da escola para o desenvolvimento da comunidade envolvente"] },
];

const indicatorLabels: Record<string, string[]> = {
  "auto-dev": `Procedimento(s) sistemático(s) de autoavaliação da escola
Articulação da autoavaliação da escola com os restantes processos de avaliação que ocorrem na escola
Auscultação e participação abrangentes da comunidade educativa
Adequação da autoavaliação à realidade da escola
Centralidade do processo de ensino e aprendizagem
Existência de estratégias de comunicação e de reflexão acerca dos resultados da autoavaliação com a comunidade educativa`.split("\n"),
  "auto-impacto": `Abrangência do processo de recolha de dados
Rigor do processo de análise dos dados
Melhoria contínua do processo de autoavaliação
Monitorização e avaliação das ações de melhoria
Evidências da autoavaliação na melhoria organizacional da escola
Evidências da autoavaliação na melhoria do desenvolvimento curricular
Evidências da autoavaliação na melhoria do processo de ensino e de aprendizagem
Evidências da autoavaliação na definição das necessidades de formação contínua e avaliação do seu impacto
Evidências do contributo da autoavaliação para a melhoria da educação inclusiva (implementação das medidas curriculares, afetação de recursos e funcionamento das estruturas de suporte)`.split("\n"),
  "lider-visao": `Definição clara da visão que sustenta a ação da escola com vista à consecução do Perfil dos Alunos à Saída da Escolaridade Obrigatória
Visão partilhada pelos diferentes atores educativos e mobilizadora da sua ação
Clareza e coerência entre os documentos orientadores da ação da escola
Clareza e coerência dos objetivos, metas e estratégias definidos no projeto educativo
Relevância das opções curriculares constantes dos documentos da escola para o desenvolvimento de todas as áreas de competências consideradas no PASEO`.split("\n"),
  "lider-lideranca": `Orientação da ação para o cumprimento das metas e objetivos educacionais
Motivação das pessoas, desenvolvimento profissional e gestão de conflitos
Incentivo à participação na escola dos diferentes atores educativos
Valorização dos diferentes níveis de liderança, nomeadamente as lideranças intermédias
Incentivo ao desenvolvimento de projetos e soluções inovadoras
Avaliação da eficácia dos projetos, parcerias e soluções
Parcerias com outras instituições e agentes da comunidade que mobilizem recursos e promovam, assim, a qualidade das aprendizagens`.split("\n"),
  "lider-gestao": `Existência de critérios pedagógicos na constituição e gestão dos grupos e turmas
Flexibilidade na gestão do trabalho com os grupos e turmas
Existência, consistência e divulgação na comunidade educativa de critérios na aplicação de medidas disciplinares aos alunos
Envolvimento dos alunos na vida da escola
Promoção de um ambiente escolar desafiador da aprendizagem
Promoção de um ambiente escolar seguro, saudável e ecológico
Promoção de um ambiente escolar socialmente acolhedor, inclusivo e cordial
Distribuição e gestão dos recursos humanos de acordo com as necessidades das crianças e alunos
Gestão dos recursos que valorize as pessoas, o seu desenvolvimento profissional e bem-estar
Gestão dos recursos humanos que impulsione a autonomia e a diversidade organizativa
Práticas de formação contínua dos profissionais, por iniciativa da escola, adequadas às necessidades identificadas e às suas prioridades pedagógicas
Opções tomadas com impactos positivos na qualidade das aprendizagens
Opções tomadas tendo em conta as necessidades e expectativas de todas as crianças e alunos
Opções monitorizadas e ajustadas quando necessário
Diversidade e eficácia dos circuitos de comunicação interna e externa
Rigor no reporte de dados às entidades competentes
Adequação da informação ao público-alvo
Acesso à informação da escola pela comunidade educativa
Divulgação da informação respeitando princípios éticos e deontológicos`.split("\n"),
  "serv-bemestar": `Promoção da autonomia e responsabilidade individual
Promoção da participação e envolvimento na comunidade
Promoção de uma atitude de resiliência
Promoção da assiduidade e pontualidade
Atividades de apoio ao bem-estar pessoal e social
Medidas de prevenção e proteção de comportamentos de risco
Reconhecimento e respeito pela diversidade
Medidas de orientação escolar e profissional`.split("\n"),
  "serv-oferta": `Respostas educativas adaptadas às necessidades de formação dos alunos com vista ao desenvolvimento do Perfil dos Alunos à Saída da Escolaridade Obrigatória
Valorização da dimensão lúdica no desenvolvimento das atividades de enriquecimento curricular/atividades de animação e de apoio à família
Adequação da oferta educativa aos interesses dos alunos e às necessidades de formação da comunidade envolvente
Práticas de organização e gestão do currículo e da aprendizagem para uma educação inclusiva
Integração curricular de atividades culturais, científicas, artísticas e desportivas
Iniciativas de inovação curricular
Iniciativas de inovação pedagógica
Definição de medidas de suporte à aprendizagem e à inclusão que promovam a igualdade de oportunidades de acesso ao currículo
Articulação curricular vertical e horizontal a nível da planificação e desenvolvimento curricular
Articulação com as atividades de enriquecimento curricular/atividades de animação e de apoio à família
Projetos transversais no âmbito da estratégia de educação para a cidadania`.split("\n"),
  "serv-ensino": `Estratégias diversificadas de ensino e aprendizagem com vista à melhoria das aprendizagens, incluindo o desenvolvimento do espírito crítico, a resolução de problemas e o trabalho em equipa
Recurso privilegiado à metodologia de projeto e a atividades experimentais
Estratégias para a manutenção de ambientes de sala de aula propícios à aprendizagem
Medidas universais, seletivas e adicionais de inclusão das crianças e dos alunos
Ações para a melhoria dos resultados das crianças e alunos em grupos de risco, como os oriundos de contextos socioeconómicos desfavorecidos
Práticas de promoção da excelência escolar
Medidas de prevenção da retenção, abandono e desistência
Diversidade de práticas e instrumentos de avaliação nas diferentes modalidades
Aferição de critérios e instrumentos de avaliação
Qualidade e regularidade da informação devolvida às crianças, aos alunos e às famílias
Utilização primordial da avaliação com finalidade formativa
Utilização de recursos educativos diversificados (TIC, biblioteca escolar, centro de recursos educativos)
Adequação dos recursos educativos às características das crianças e dos alunos
Rentabilização do centro de apoio à aprendizagem
Diversidade de formas de participação das famílias na escola
Eficácia das medidas adotadas pela escola para envolver os pais e encarregados de educação no acompanhamento do percurso escolar dos seus educandos
Participação dos pais na equipa multidisciplinar de apoio à educação inclusiva`.split("\n"),
  "serv-plan": `Consistência das práticas de autorregulação no desenvolvimento do currículo
Contribuição da autorregulação para a melhoria da prática letiva
Consistência das práticas de regulação por pares
Formas de colaboração sistemática nos diferentes níveis da planificação e desenvolvimento da atividade letiva
Partilha de práticas científico-pedagógicas relevantes
Reflexão sobre a eficácia das diferentes metodologias de ensino e aprendizagem aplicadas
Contribuição da regulação por pares para a melhoria da prática letiva
Consistência das práticas de regulação pelas lideranças
Contribuição da regulação pelas lideranças para a melhoria da prática letiva`.split("\n"),
  "res-acad": `Percentagem dos alunos da escola que conclui o 1.º ciclo até quatro anos após a entrada no 1.º ano
Percentagem dos alunos da escola que conclui o 2.º ciclo até dois anos após a entrada no 5.º ano
Percentagem dos alunos da escola com percursos diretos de sucesso no 3.º ciclo
Percentagem dos alunos da escola com percursos diretos de sucesso no ensino científico-humanístico
Percentagem dos alunos da escola que conclui o ensino secundário profissional até três anos após ingressar na oferta, entre os que vieram diretamente do 3.º ciclo
Percentagem dos alunos da escola que conclui o ensino artístico especializado integrado até três anos após ingressar na oferta, entre os que vieram diretamente do 3.º ciclo
Taxas de conclusão da oferta dentro do número de anos previsto
Percentagem de adultos certificados em cursos de educação e formação de adultos, face aos que iniciaram a oferta
Taxas anuais de transição dos alunos matriculados no ensino secundário recorrente em regime presencial
Resultados dos alunos oriundos de contextos socioeconómicos desfavorecidos, de origem imigrante e de grupos culturalmente diferenciados
Resultados dos alunos com relatório técnico-pedagógico, programa educativo individual e/ou plano individual de transição
Resultados de desenvolvimento e valorização dos alunos de excelência
Assimetrias internas de resultados`.split("\n"),
  "res-sociais": `Atividades desenvolvidas na escola da iniciativa das crianças e dos alunos
Participação das crianças e alunos nas iniciativas da escola para a formação pessoal e cidadania
Participação dos alunos em diferentes estruturas e órgãos da escola
Percentagem de alunos retidos por faltas
Percentagem das ocorrências em que foram aplicadas medidas disciplinares sancionatórias
Normas e código de conduta
Formas de tratamento dos incidentes disciplinares
Trabalho voluntário
Ações de solidariedade
Ações de apoio à inclusão
Ações de participação democrática
Inserção académica dos alunos
Inserção profissional dos alunos
Inserção dos alunos com plano individual de transição na vida pós-escolar`.split("\n"),
  "res-recon": `Perceção dos alunos acerca da escola
Perceção dos encarregados de educação acerca da escola
Perceção de outras entidades da comunidade acerca da escola
Iniciativas destinadas a valorizar os resultados académicos
Iniciativas destinadas a valorizar os resultados sociais
Reconhecimento por parte da sociedade local e nacional
Envolvimento da escola em iniciativas locais
Disponibilização dos espaços e equipamentos da escola para atividades da comunidade
Participação de adultos em ofertas de educação e formação`.split("\n"),
};

function indicatorId(fieldId: string, index: number) {
  return `${fieldId}:${index + 1}`;
}

const domainOrder = ["Autoavaliação", "Liderança e gestão", "Prestação do serviço educativo", "Resultados"];

const initialEvidence: Evidence[] = [
  { id: 1, fieldId: "auto-dev", claim: "A equipa recolhe dados académicos e perceções da comunidade segundo um calendário anual.", source: "Relatório de autoavaliação", sourceType: "Documental", location: "p. 18", status: "Confirmada", strength: "Moderada", validated: true },
  { id: 2, fieldId: "auto-impacto", claim: "As ações de melhoria são acompanhadas, mas parte dos indicadores não dispõe de metas mensuráveis.", source: "Plano de melhoria", sourceType: "Documental", location: "pp. 7–10", status: "Por triangular", strength: "Moderada", validated: false },
  { id: 3, fieldId: "lider-visao", claim: "O projeto educativo apresenta prioridades coerentes, reconhecidas pelas lideranças intermédias.", source: "Projeto educativo", sourceType: "Documental", location: "p. 6", status: "Por triangular", strength: "Moderada", validated: false },
  { id: 4, fieldId: "lider-gestao", claim: "A distribuição de serviço explicita critérios pedagógicos e necessidades dos alunos.", source: "Critérios de distribuição", sourceType: "Normativa", location: "p. 3", status: "Confirmada", strength: "Forte", validated: true },
  { id: 5, fieldId: "serv-oferta", claim: "A articulação curricular vertical é referida nos departamentos, sem evidência uniforme da sua monitorização.", source: "Atas de departamento", sourceType: "Documental", location: "amostra, p. 9", status: "Contraditória", strength: "Insuficiente", validated: false },
  { id: 6, fieldId: "serv-ensino", claim: "Os planos de turma registam medidas de diferenciação pedagógica e de suporte à aprendizagem.", source: "Planos de turma", sourceType: "Documental", location: "amostra", status: "Confirmada", strength: "Moderada", validated: true },
  { id: 7, fieldId: "serv-plan", claim: "Existem momentos de trabalho colaborativo, mas a observação de aulas não é uma prática generalizada.", source: "Atas e plano de formação", sourceType: "Documental", location: "pp. 12 e 21", status: "Por triangular", strength: "Moderada", validated: false },
  { id: 8, fieldId: "res-acad", claim: "A taxa de percursos diretos no 3.º ciclo ficou abaixo do valor de comparação em dois dos três anos.", source: "Dados de resultados", sourceType: "Quantitativa", location: "2021–2024", status: "Confirmada", strength: "Forte", validated: true },
  { id: 9, fieldId: "res-sociais", claim: "Os alunos revelam elevado sentimento de segurança, com diferenças entre espaços escolares.", source: "Questionários", sourceType: "Quantitativa", location: "itens 20–23", status: "Por triangular", strength: "Moderada", validated: false },
  { id: 10, fieldId: "res-recon", claim: "Encarregados de educação valorizam a disponibilidade dos diretores de turma.", source: "Questionários", sourceType: "Quantitativa", location: "item 14", status: "Por triangular", strength: "Moderada", validated: false },
];

const initialInterviews: Interview[] = [
  { id: 1, panel: "Docentes", fieldId: "serv-oferta", summary: "A articulação existe, mas varia entre departamentos e não é monitorizada de forma uniforme." },
  { id: 2, panel: "Alunos", fieldId: "res-sociais", summary: "Os alunos sentem-se seguros, embora identifiquem comportamentos inadequados em alguns espaços." },
];

const fieldKeywords: Record<string, string[]> = {
  "auto-dev": ["autoavaliação", "equipa de autoavaliação", "auscultação", "planeamento estratégico", "comunidade educativa"],
  "auto-impacto": ["ação de melhoria", "ações de melhoria", "monitorização", "impacto da autoavaliação", "recolha de dados"],
  "lider-visao": ["visão estratégica", "projeto educativo", "documentos orientadores", "perfil dos alunos", "objetivos e metas"],
  "lider-lideranca": ["liderança", "lideranças intermédias", "parceria", "projeto inovador", "mobilização da comunidade"],
  "lider-gestao": ["gestão de recursos", "recursos humanos", "comunicação interna", "distribuição de serviço", "ambiente escolar"],
  "serv-bemestar": ["bem-estar", "desenvolvimento pessoal", "resiliência", "comportamentos de risco", "orientação escolar"],
  "serv-oferta": ["oferta educativa", "gestão curricular", "articulação curricular", "inovação curricular", "educação para a cidadania"],
  "serv-ensino": ["ensino e aprendizagem", "avaliação formativa", "diferenciação pedagógica", "medidas de suporte", "envolvimento das famílias"],
  "serv-plan": ["trabalho colaborativo", "regulação por pares", "observação de aulas", "prática letiva", "planificação"],
  "res-acad": ["resultados académicos", "taxa de conclusão", "taxa de transição", "percursos diretos", "retenção", "sucesso escolar"],
  "res-sociais": ["resultados sociais", "disciplina", "participação dos alunos", "cidadania", "assiduidade", "medidas disciplinares"],
  "res-recon": ["satisfação da comunidade", "reconhecimento da comunidade", "valorização dos sucessos", "comunidade envolvente", "encarregados de educação"],
};

function normalizeText(value: string) {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

function candidateEvidence(fileName: string, chunks: TextChunk[]): CandidateEvidence[] {
  const found: CandidateEvidence[] = [];
  const perField = new Map<string, number>();
  for (const chunk of chunks) {
    const sentences = chunk.text.split(/(?<=[.!?])\s+|\n+/).map((item) => item.replace(/\s+/g, " ").trim()).filter((item) => item.length >= 45 && item.length <= 650);
    for (const sentence of sentences) {
      const normalized = normalizeText(sentence);
      let bestField = "";
      let bestScore = 0;
      let bestTerms: string[] = [];
      Object.entries(fieldKeywords).forEach(([fieldId, keywords]) => {
        const terms = keywords.filter((keyword) => normalized.includes(normalizeText(keyword)));
        const score = terms.length;
        if (score > bestScore) { bestScore = score; bestField = fieldId; bestTerms = terms; }
      });
      if (!bestField || bestScore === 0 || (perField.get(bestField) ?? 0) >= 2) continue;
      perField.set(bestField, (perField.get(bestField) ?? 0) + 1);
      found.push({
        id: Date.now() + found.length,
        fieldId: bestField,
        claim: sentence,
        source: fileName,
        sourceType: "Documental",
        location: chunk.location,
        status: "Por triangular",
        strength: "Insuficiente",
        validated: false,
        matchedTerms: bestTerms,
        analysis: "",
      });
      if (found.length >= 18) return found;
    }
  }
  return found;
}

function inferStatisticalField(text: string) {
  const normalized = normalizeText(text);
  let bestField = "res-acad";
  let bestScore = 0;
  Object.entries(fieldKeywords).forEach(([fieldId, keywords]) => {
    const score = keywords.filter((keyword) => normalized.includes(normalizeText(keyword))).length;
    if (score > bestScore) { bestField = fieldId; bestScore = score; }
  });
  return bestField;
}

function questionnaireAudience(text: string, source: string) {
  const normalized = normalizeText(`${text} ${source}`);
  if (/\bq[ _-]?4\b/.test(normalized)) return "Não docentes";
  if (/\bq[ _-]?[56]\b/.test(normalized)) return "Encarregados de educação";
  if (/\bq[ _-]?3\b/.test(normalized)) return "Docentes";
  if (/\bq[ _-]?[12]\b/.test(normalized)) return "Alunos";
  if (/encarregados de educacao|pais e encarregados|questionario aos pais/.test(normalized)) return "Encarregados de educação";
  if (/nao docentes|pessoal nao docente|assistentes operacionais|assistentes tecnicos/.test(normalized)) return "Não docentes";
  if (/docentes|professores/.test(normalized)) return "Docentes";
  return "Alunos";
}

function extractQuestionnaireRates(source: string, chunk: TextChunk, startId: number) {
  const records: StatisticalRecord[] = [];
  const audience = questionnaireAudience(`${chunk.text.slice(0, 300)} ${source}`, source);
  const rowPattern = /\b(\d{2})[.]?\s+(.{10,520}?)\s+((?:\d+\s+\d{1,3}(?:[.,]\d+)?\s+){5}\d+\s+\d{1,3}(?:[.,]\d+)?)(?=\s+\d{2}[.]?\s+|$)/g;
  const matches = [...chunk.text.matchAll(rowPattern)];
  matches.forEach((match, itemIndex) => {
    const questionText = match[2].replace(/\s+/g, " ").trim();
    const pairs = [...match[3].matchAll(/(\d+)\s+(\d{1,3}(?:[.,]\d+)?)/g)];
    const percentages = pairs.slice(0, 6).map((item) => Number.parseFloat(item[2].replace(",", ".")));
    if (percentages.length !== 6 || percentages.some((value) => !Number.isFinite(value) || value > 100)) return;
    const agreement = percentages[0] + percentages[1];
    const disagreement = percentages[2] + percentages[3];
    const residual = percentages[4] + percentages[5];
    const itemLabel = `${chunk.location} · item ${match[1] || itemIndex + 1}`;
    const questionKey = questionText || itemLabel;
    const baseId = startId + records.length;
    records.push(
      { id: baseId, fieldId: "res-recon", indicator: `Concordo — ${audience}`, value: `${agreement.toFixed(1).replace(".", ",")}%`, context: `question=${questionKey}; category=Concordo; ${itemLabel}`, source, location: itemLabel },
      { id: baseId + 1, fieldId: "res-recon", indicator: `Não concordo — ${audience}`, value: `${disagreement.toFixed(1).replace(".", ",")}%`, context: `question=${questionKey}; category=Não concordo; ${itemLabel}`, source, location: itemLabel },
      { id: baseId + 2, fieldId: "res-recon", indicator: `Não sei — ${audience}`, value: `${residual.toFixed(1).replace(".", ",")}%`, context: `question=${questionKey}; category=Não sei; ${itemLabel}`, source, location: itemLabel },
    );
  });
  return records;
}

function splitStatisticalRow(line: string) {
  const delimiter = line.includes("\t") ? "\t" : line.includes(";") ? ";" : line.includes(",") ? "," : "";
  if (!delimiter) return [line.trim()];
  const cells: string[] = [];
  let value = "";
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (character === '"' && line[index + 1] === '"' && quoted) { value += '"'; index += 1; continue; }
    if (character === '"') { quoted = !quoted; continue; }
    if (character === delimiter && !quoted) { cells.push(value.trim()); value = ""; continue; }
    value += character;
  }
  cells.push(value.trim());
  return cells;
}

function statisticalCellValue(cell: string) {
  const cleaned = cell.trim().replace(/\s+/g, " ");
  if (!/^[-+]?\d+(?:[.,]\d+)?\s*%?$/.test(cleaned)) return null;
  if (/^(?:19|20)\d{2}$/.test(cleaned)) return null;
  return cleaned;
}

function extractTabularStatisticalRecords(source: string, chunk: TextChunk, startId: number) {
  const records: StatisticalRecord[] = [];
  const rows = chunk.text.split(/\r?\n/).map(splitStatisticalRow).filter((cells) => cells.length >= 2);
  let headers: string[] = [];
  rows.forEach((cells, rowIndex) => {
    const numericIndexes = cells.map((cell, index) => statisticalCellValue(cell) !== null ? index : -1).filter((index) => index >= 0);
    if (!numericIndexes.length) {
      if (cells.some((cell) => /(?:19|20)\d{2}|%|valor|total|media|média|taxa/i.test(cell))) headers = cells;
      return;
    }
    const firstNumeric = numericIndexes[0];
    const labelCells = cells.slice(0, firstNumeric).filter(Boolean);
    const indicator = (labelCells.at(-1) || headers[0] || "Indicador estatístico").replace(/^\d+[.)-]?\s*/, "").trim().slice(0, 220);
    if (!isPlausibleStatisticalLabel(indicator)) return;
    numericIndexes.forEach((cellIndex) => {
      const rawValue = statisticalCellValue(cells[cellIndex]);
      if (!rawValue) return;
      const header = headers[cellIndex]?.trim();
      const period = header?.match(/\b(?:19|20)\d{2}(?:\s*[-–/]\s*(?:19|20)?\d{2})?\b/)?.[0];
      const context = [indicator, header, rawValue].filter(Boolean).join(" | ");
      records.push({
        id: startId + records.length,
        fieldId: inferStatisticalField(`${indicator} ${header || ""}`),
        indicator,
        value: rawValue,
        context,
        source,
        location: `${chunk.location} · linha ${rowIndex + 1}`,
        dataset: "general",
        sourceKey: `local|${normalizeText(source)}`,
        period,
      });
    });
  });
  return records;
}

function deduplicateStatisticalRecords(records: StatisticalRecord[]) {
  const unique = new Map<string, StatisticalRecord>();
  records.forEach((record) => {
    const scope = record.dataset === "infoescolas"
      ? `infoescolas|${normalizeText(record.source.replace(/·[^·]+$/, ""))}|${record.sourceScopeCode || infoEscolasRecordScope(record) || normalizeText(record.sourceScope || "")}`
      : `local|${normalizeText(record.source)}`;
    // No InfoEscolas, uma observação é identificada pela escola/oferta,
    // indicador, período e série. O endereço, o texto de contexto e até o valor
    // podem mudar numa reimportação; a versão mais recente deve substituir a
    // anterior, não surgir como uma nova linha. Nos ficheiros locais conserva-se
    // também a localização para não fundir linhas distintas do mesmo ficheiro.
    const key = record.dataset === "infoescolas"
      ? [scope, record.fieldId, normalizeText(record.comparisonKey || record.indicator), record.period || "", record.seriesRole || ""].join("|")
      : [scope, record.fieldId, normalizeText(record.indicator), record.period || "", normalizeText(record.location), record.value].join("|");
    unique.set(key, record);
  });
  return [...unique.values()];
}

function deduplicateStatisticalTreatments(treatments: StatisticalTreatment[], records?: StatisticalRecord[]) {
  const unique = new Map<string, StatisticalTreatment>();
  const activeRecordIds = records ? new Set(records.map((record) => record.id)) : null;
  treatments.forEach((treatment) => {
    if (activeRecordIds && treatment.recordIds.length && !treatment.recordIds.some((id) => activeRecordIds.has(id))) return;
    unique.set(treatment.id, treatment);
  });
  return [...unique.values()];
}

function statisticalScopeRank(record: StatisticalRecord) {
  if (record.dataset !== "infoescolas") return 100;
  const explicit = Number(record.sourceScopeCode);
  if (Number.isFinite(explicit) && explicit >= 1 && explicit <= 5) return explicit;
  const scope = normalizeText(`${record.sourceScope || ""} ${record.source} ${record.indicator}`);
  if (/1\s*(?:o|º)?\s*ciclo|primeiro ciclo/.test(scope)) return 1;
  if (/2\s*(?:o|º)?\s*ciclo|segundo ciclo/.test(scope)) return 2;
  if (/3\s*(?:o|º)?\s*ciclo|terceiro ciclo/.test(scope)) return 3;
  if (/profissional/.test(scope)) return 5;
  if (/secundario|cientifico humanistico/.test(scope)) return 4;
  return 90;
}

function compareStatisticalRecords(a: StatisticalRecord, b: StatisticalRecord) {
  const rank = statisticalScopeRank(a) - statisticalScopeRank(b);
  if (rank) return rank;
  const source = a.source.localeCompare(b.source, "pt-PT", { numeric: true, sensitivity: "base" });
  if (source) return source;
  const indicator = (a.comparisonKey || a.indicator).localeCompare(b.comparisonKey || b.indicator, "pt-PT", { numeric: true, sensitivity: "base" });
  if (indicator) return indicator;
  return (a.period || "").localeCompare(b.period || "", "pt-PT", { numeric: true });
}

function extractStatisticalRecords(source: string, chunks: TextChunk[]) {
  const records: StatisticalRecord[] = [];
  chunks.forEach((chunk) => {
    const questionnaireRates = extractQuestionnaireRates(source, chunk, Date.now() * 1000 + records.length);
    if (questionnaireRates.length) {
      records.push(...questionnaireRates);
      return;
    }
    const tabularRecords = extractTabularStatisticalRecords(source, chunk, Date.now() * 1000 + records.length);
    if (tabularRecords.length) {
      records.push(...tabularRecords);
      return;
    }
    const rawLines = chunk.text.split(/\n+|(?<=[.!?])\s+/).map((line) => line.replace(/[•●▪◦*]+/g, " ").replace(/[ \t]+/g, " ").trim());
    const lines = rawLines.flatMap((line) => {
      if (line.length <= 520) return [line];
      const windows: string[] = [];
      for (const match of line.matchAll(/\b\d+(?:[.,]\d+)?\s*%|\b\d+(?:[.,]\d+)?\b/g)) {
        const index = match.index ?? 0;
        windows.push(line.slice(Math.max(0, index - 120), Math.min(line.length, index + 260)).trim());
        if (windows.length >= 20) break;
      }
      return windows;
    });
    lines.forEach((line) => {
      if (line.length < 12 || line.length > 520) return;
      if (looksLikeExecutableCode(line)) return;
      const percentageMatches = [...line.matchAll(/(?<![\d.,])[-+]?\d{1,3}(?:[.,]\d+)?\s*%/g)];
      const explicitValue = !percentageMatches.length
        ? line.match(/(?:^|[|;\t]|\s[-–—:]\s*)\s*([-+]?\d+(?:[.,]\d+)?)\s*(?=$|[|;\t])/)
        : null;
      const valueMatches = percentageMatches.length ? percentageMatches : explicitValue ? [explicitValue] : [];
      if (!valueMatches.length) return;
      const statisticalLanguage = /%|taxa|média|media|valor|número|numero|índice|indice|percentagem|alunos?|resultados?|participação|participacao|transição|transicao|conclusão|conclusao|retenção|retencao/i.test(line);
      if (!statisticalLanguage) return;
      valueMatches.forEach((match) => {
        const rawValue = (percentageMatches.length ? match[0] : match[1]).trim();
        if (!rawValue.includes("%") && /^(?:19|20)\d{2}$/.test(rawValue)) return;
        const matchIndex = match.index ?? line.indexOf(rawValue);
        const before = line.slice(0, matchIndex).replace(/[|;\t]\s*[^|;\t]{0,45}$/, (tail) => tail);
        const localLabel = before.split(/[|;\t]/).at(-1)?.replace(/^[\s:;,.–—-]+|[\s:;,.–—-]+$/g, "").trim() ?? "";
        const generalLabel = line
          .replace(/(?<![\d.,])[-+]?\d{1,3}(?:[.,]\d+)?\s*%/g, " ")
          .replace(/\b(?:19|20)\d{2}(?:\s*[-–/]\s*(?:19|20)?\d{2})?\b/g, " ")
          .replace(/\s+/g, " ")
          .replace(/^[\s:;,.–—-]+|[\s:;,.–—-]+$/g, "")
          .trim();
        const indicator = (localLabel.length >= 6 ? localLabel : generalLabel).slice(0, 220) || "Indicador estatístico";
        if (!isPlausibleStatisticalLabel(indicator) || indicator.includes("�")) return;
        records.push({ id: Date.now() * 1000 + records.length, fieldId: inferStatisticalField(line), indicator, value: rawValue, context: line, source, location: chunk.location, dataset: "general", sourceKey: `local|${normalizeText(source)}` });
      });
    });
  });
  return deduplicateStatisticalRecords(records).slice(0, 1000);
}

function looksLikeExecutableCode(text: string) {
  const normalized = text.toLowerCase();
  if (/\b(?:function|parseint|parsefloat|isnan|return|document\.|window\.|getelementbyid|queryselector|innerhtml|textcontent|addEventListener)\b/i.test(text)) return true;
  if (/(?:===|!==|=>|\+\+|--|&&|\|\|)|\b(?:var|let|const)\s+[a-z_$][\w$]*\s*=|[{}]\s*(?:else|catch|finally)\b/i.test(text)) return true;
  const codePunctuation = (text.match(/[{}();=]/g) ?? []).length;
  return codePunctuation >= 4 || (normalized.includes("function") && codePunctuation >= 2);
}

function isPlausibleStatisticalLabel(label: string) {
  const cleaned = label.trim();
  if (cleaned.length < 3 || looksLikeExecutableCode(cleaned)) return false;
  const letters = (cleaned.match(/[A-Za-zÀ-ÖØ-öø-ÿ]/g) ?? []).length;
  const codeSymbols = (cleaned.match(/[{}();=<>]/g) ?? []).length;
  return letters >= 3 && codeSymbols <= 2 && letters / Math.max(cleaned.length, 1) >= 0.25;
}

function validStatisticalRecord(record: StatisticalRecord) {
  // O contexto é apenas rastreabilidade. Em questionários e tabelas reconstruídas
  // contém legitimamente expressões como "question=...; category=...", que o
  // filtro genérico de código confundia com conteúdo executável. A admissão ao
  // tratamento deve depender do indicador e do valor efetivamente tratável.
  return isPlausibleStatisticalLabel(record.indicator) && parseStatisticalValue(record.value) !== null;
}

function parseStatisticalValue(value: string) {
  const parsed = Number.parseFloat(value.replace("%", "").replace(",", "."));
  return Number.isFinite(parsed) ? parsed : null;
}

function treatmentIndicatorKey(record: StatisticalRecord) {
  return normalizeText(record.indicator)
    .replace(/\b(?:19|20)\d{2}\b/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 140) || "indicador";
}

function infoEscolasRecordScope(record: StatisticalRecord) {
  if (record.sourceScopeCode) return String(record.sourceScopeCode);
  const text = normalizeText(`${record.comparisonKey || ""} ${record.indicator}`);
  if (/concluem.*1 ciclo.*quatro anos|1 ciclo.*ensino geral/.test(text)) return "1";
  if (/concluem.*2 ciclo.*dois anos|2 ciclo.*geral/.test(text)) return "2";
  if (/concluem.*3 ciclo.*tres anos|antes do 3 ciclo|percursos diretos.*3 ciclo/.test(text)) return "3";
  if (/curso profissional|ensino profissional/.test(text)) return "5";
  if (/cientifico.?humanistico|ensino secundario|antes do secundario/.test(text)) return "4";
  return "";
}

function treatmentPointLabel(record: StatisticalRecord, index: number) {
  if (record.period) return record.period;
  const period = record.context.match(/\b(?:19|20)\d{2}(?:\s*[-–/]\s*(?:19|20)?\d{2})?\b/);
  return period?.[0] ?? `${record.source.slice(0, 18)} ${index + 1}`;
}

function latestThreePeriods(records: StatisticalRecord[]) {
  const periods = [...new Set(records.map((record) => record.period || treatmentPointLabel(record, 0)))];
  return periods.sort((a, b) => a.localeCompare(b, "pt-PT", { numeric: true })).slice(-3);
}

function indicatorIdsForInfoEscolasTreatment(treatment: StatisticalTreatment) {
  const title = normalizeText(treatment.indicator);
  const ids: string[] = [];
  if (/1 ciclo|primeiro ciclo/.test(title)) ids.push(indicatorId("res-acad", 0));
  if (/2 ciclo|segundo ciclo/.test(title)) ids.push(indicatorId("res-acad", 1));
  if (/3 ciclo|terceiro ciclo/.test(title)) ids.push(indicatorId("res-acad", 2));
  if (/cientifico humanistico/.test(title)) ids.push(indicatorId("res-acad", 3));
  if (/profissional/.test(title)) ids.push(indicatorId("res-acad", 4));
  if (/artistico especializado/.test(title)) ids.push(indicatorId("res-acad", 5));
  if (/apoio ase|\base\b/.test(title)) ids.push(indicatorId("res-acad", 9));
  return [...new Set(ids)];
}

function buildInfoEscolasComparison(items: StatisticalRecord[], id: string): StatisticalTreatment {
  const periods = latestThreePeriods(items);
  const selected = items.filter((item) => periods.includes(item.period || treatmentPointLabel(item, 0)));
  const indicator = selected[0]?.comparisonKey || selected[0]?.indicator.split(" — ")[0] || "Indicador do InfoEscolas";
  const rows = periods.map((period) => {
    const school = selected.find((item) => (item.period || treatmentPointLabel(item, 0)) === period && item.seriesRole === "school");
    const national = selected.find((item) => (item.period || treatmentPointLabel(item, 0)) === period && item.seriesRole === "national");
    const schoolValue = school ? parseStatisticalValue(school.value) : null;
    const nationalValue = national ? parseStatisticalValue(national.value) : null;
    return { period, school, national, schoolValue, nationalValue, difference: schoolValue !== null && nationalValue !== null ? schoolValue - nationalValue : null };
  });
  const complete = rows.filter((row) => row.schoolValue !== null && row.nationalValue !== null);
  const reading = rows.map((row) => {
    if (row.schoolValue === null || row.nationalValue === null || row.difference === null) return `${row.period}: comparação incompleta por ausência de uma das séries.`;
    const relation = Math.abs(row.difference) < 0.05 ? "em linha com" : row.difference > 0 ? "acima de" : "abaixo de";
    return `${row.period}: escola ${row.schoolValue.toLocaleString("pt-PT", { maximumFractionDigits: 1 })}% e nacional ${row.nationalValue.toLocaleString("pt-PT", { maximumFractionDigits: 1 })}% — ${Math.abs(row.difference).toLocaleString("pt-PT", { maximumFractionDigits: 1 })} p.p. ${relation} o valor nacional.`;
  }).join(" ");
  const first = complete[0];
  const last = complete.at(-1);
  const trend = first && last && first !== last
    ? `Entre ${first.period} e ${last.period}, a diferença face ao nacional variou de ${first.difference!.toLocaleString("pt-PT", { maximumFractionDigits: 1 })} para ${last.difference!.toLocaleString("pt-PT", { maximumFractionDigits: 1 })} pontos percentuais.`
    : "A série disponível não permite ainda apurar a evolução da diferença face ao nacional.";
  const values = complete.flatMap((row) => [row.schoolValue!, row.nationalValue!]);
  return {
    id,
    fieldId: "res-acad",
    indicator,
    unit: "%",
    summary: `No indicador «${indicator}», a leitura comparada dos três últimos anos letivos disponíveis é a seguinte: ${reading} ${trend} A interpretação deve atender à consistência da tendência e não a um valor anual isolado.`,
    recordIds: selected.map((item) => item.id),
    sources: [...new Set(selected.map((item) => item.source))],
    points: complete.flatMap((row) => [
      { label: `${row.period} · Escola`, value: row.schoolValue!, source: row.school?.source || "InfoEscolas" },
      { label: `${row.period} · Nacional`, value: row.nationalValue!, source: row.national?.source || "InfoEscolas" },
    ]),
    minimum: values.length ? Math.min(...values) : null,
    maximum: values.length ? Math.max(...values) : null,
    average: values.length ? values.reduce((total, value) => total + value, 0) / values.length : null,
    strengths: [],
    improvements: complete.length < 3 ? ["A comparação não cobre três anos letivos completos com ambas as séries."] : [],
    evidenceUse: "academic-comparison",
    sourceKeys: [...new Set(selected.map((item) => item.sourceKey).filter((value): value is string => Boolean(value)))],
  };
}

function buildStatisticalTreatments(records: StatisticalRecord[]) {
  const grouped = new Map<string, StatisticalRecord[]>();
  records.forEach((record) => {
    const unit = record.value.includes("%") ? "%" : "valor";
    const respondentGroup = record.indicator.match(/—\s*(Alunos|Encarregados de educação|Docentes|Não docentes)$/i)?.[1];
    const key = record.dataset === "infoescolas" && record.evidenceUse === "academic-comparison" && record.comparisonKey
      ? `infoescolas|${record.sourceKey || normalizeText(record.source)}|${normalizeText(record.comparisonKey)}`
      : record.dataset === "infoescolas" && record.evidenceUse === "context-only"
        ? `infoescolas-context|${record.sourceKey || normalizeText(record.source)}|${record.fieldId}|${unit}|${treatmentIndicatorKey(record)}`
      : respondentGroup
        ? `questionnaire|${record.sourceKey || normalizeText(record.source)}|${respondentGroup}`
        : `local|${record.sourceKey || normalizeText(record.source)}|${record.fieldId}|${unit}|${treatmentIndicatorKey(record)}`;
    grouped.set(key, [...(grouped.get(key) ?? []), record]);
  });
  return [...grouped.entries()].map(([id, items]): StatisticalTreatment => {
    if (id.startsWith("infoescolas|")) return buildInfoEscolasComparison(items, id);
    const respondentGroup = id.startsWith("questionnaire|") ? id.split("|").at(-1) as StatisticalTreatment["respondentGroup"] : undefined;
    if (respondentGroup) {
      const categories = ["Concordo", "Não concordo", "Não sei"];
      const uniqueQuestions = new Set<string>();
      const points = categories.map((category) => {
        const seen = new Set<string>();
        const values = items.filter((item) => item.indicator.startsWith(`${category} —`)).filter((item) => {
          const question = item.context.match(/question=([^;]+)/)?.[1] ?? item.location;
          const key = normalizeText(question);
          if (seen.has(key)) return false;
          seen.add(key);
          uniqueQuestions.add(key);
          return true;
        }).map((item) => parseStatisticalValue(item.value)).filter((value): value is number => value !== null);
        return { label: category, value: values.length ? values.reduce((total, value) => total + value, 0) / values.length : 0, source: `${values.length} questões únicas` };
      });
      const agreement = points[0].value;
      const disagreement = points[1].value;
      const unknown = points[2].value;
      const seenAgreement = new Set<string>();
      const leastFavourable = items.filter((item) => item.indicator.startsWith("Concordo —")).filter((item) => {
        const question = normalizeText(item.context.match(/question=([^;]+)/)?.[1] ?? item.location);
        if (seenAgreement.has(question)) return false;
        seenAgreement.add(question);
        return true;
      }).map((item) => ({ question: item.context.match(/question=([^;]+)/)?.[1]?.trim() ?? item.location, value: parseStatisticalValue(item.value) ?? 0, source: item.source })).sort((a, b) => a.value - b.value).slice(0, 3);
      const strengths = agreement >= 75 ? [`Predomínio de respostas de concordância (${agreement.toLocaleString("pt-PT", { maximumFractionDigits: 1 })}%).`] : [];
      const improvements = [
        ...(agreement < 60 ? [`Concordância global inferior a 60% (${agreement.toLocaleString("pt-PT", { maximumFractionDigits: 1 })}%).`] : []),
        ...(disagreement >= 15 ? [`Não concordância igual ou superior a 15% (${disagreement.toLocaleString("pt-PT", { maximumFractionDigits: 1 })}%).`] : []),
        ...(unknown >= 10 ? [`Respostas “Não sei/sem resposta” iguais ou superiores a 10% (${unknown.toLocaleString("pt-PT", { maximumFractionDigits: 1 })}%).`] : []),
        ...leastFavourable.map((item) => `Aspeto relativamente menos favorável: «${item.question}» (${item.value.toLocaleString("pt-PT", { maximumFractionDigits: 1 })}% de concordância; ${item.source}).`),
      ];
      const strengthText = strengths.length ? strengths.join(" ") : "Não emerge uma taxa de concordância suficientemente elevada para assinalar um ponto forte global.";
      const improvementText = improvements.length ? improvements.join(" ") : "Não foi possível identificar itens comparáveis para aprofundamento.";
      return {
        id,
        fieldId: "res-recon",
        indicator: `Tendência global — ${respondentGroup}`,
        unit: "%",
        respondentGroup,
        summary: `A análise agregada das respostas de ${respondentGroup.toLocaleLowerCase("pt-PT")}, após deduplicação de ${uniqueQuestions.size} questão(ões), evidencia ${agreement.toLocaleString("pt-PT", { maximumFractionDigits: 1 })}% de concordância, ${disagreement.toLocaleString("pt-PT", { maximumFractionDigits: 1 })}% de não concordância e ${unknown.toLocaleString("pt-PT", { maximumFractionDigits: 1 })}% de respostas “Não sei/sem resposta”. ${strengthText} ${improvementText} Estes resultados traduzem tendências globais de perceção e não permitem, isoladamente, demonstrar impacto.`,
        recordIds: items.map((item) => item.id),
        sources: [...new Set(items.map((item) => item.source))],
        points,
        minimum: null,
        maximum: null,
        average: null,
        strengths,
        improvements,
        sourceKeys: [...new Set(items.map((item) => item.sourceKey).filter((value): value is string => Boolean(value)))],
      };
    }
    const fieldId = items[0].fieldId;
    const unit = items[0].value.includes("%") ? "%" : "valor";
    const points = items.map((item, index) => ({ label: treatmentPointLabel(item, index), value: parseStatisticalValue(item.value), source: item.source })).filter((point): point is { label: string; value: number; source: string } => point.value !== null).sort((a, b) => a.label.localeCompare(b.label, "pt-PT", { numeric: true }));
    const values = points.map((point) => point.value);
    const minimum = values.length ? Math.min(...values) : null;
    const maximum = values.length ? Math.max(...values) : null;
    const average = values.length ? values.reduce((total, value) => total + value, 0) / values.length : null;
    const field = getField(fieldId);
    const indicator = items[0].indicator;
    const suffix = unit === "%" ? "%" : "";
    const questionnaireSeries = /taxa (?:global|residual)/i.test(indicator);
    const evolution = questionnaireSeries
      ? `Nas ${points.length} questões tratadas, a taxa média é de ${average?.toLocaleString("pt-PT", { maximumFractionDigits: 1 })}${suffix}.`
      : points.length > 1
      ? `A série evolui de ${points[0].value.toLocaleString("pt-PT", { maximumFractionDigits: 1 })}${suffix} para ${points.at(-1)?.value.toLocaleString("pt-PT", { maximumFractionDigits: 1 })}${suffix}, correspondendo a uma variação de ${((points.at(-1)?.value ?? points[0].value) - points[0].value).toLocaleString("pt-PT", { maximumFractionDigits: 1 })}${unit === "%" ? " pontos percentuais" : " unidades"}.`
      : `O valor observado é ${points[0]?.value.toLocaleString("pt-PT", { maximumFractionDigits: 1 }) ?? "não apurado"}${suffix}.`;
    const quantitativeReading = values.length
      ? `${evolution} Os valores situam-se entre ${minimum?.toLocaleString("pt-PT", { maximumFractionDigits: 1 })}${suffix} e ${maximum?.toLocaleString("pt-PT", { maximumFractionDigits: 1 })}${suffix}, com média simples de ${average?.toLocaleString("pt-PT", { maximumFractionDigits: 1 })}${suffix}.`
      : "Não foi possível converter os valores da série para formato numérico.";
    return {
      id,
      fieldId,
      indicator,
      unit,
      summary: `No campo ${field.name.toLocaleLowerCase("pt-PT")}, o indicador «${indicator}» é analisado em ${points.length} observação(ões) comparável(eis). ${quantitativeReading} A leitura é descritiva e deve atender ao universo, ao período e à definição do indicador, não permitindo, por si só, estabelecer relações causais.`,
      recordIds: items.map((item) => item.id),
      sources: [...new Set(items.map((item) => item.source))],
      points,
      minimum,
      maximum,
      average,
      strengths: [],
      improvements: [],
      evidenceUse: id.startsWith("infoescolas-context|") ? "context-only" : undefined,
      sourceKeys: [...new Set(items.map((item) => item.sourceKey).filter((value): value is string => Boolean(value)))],
    };
  });
}

function questionnaireSourceRows(records: StatisticalRecord[]) {
  const groups = new Map<string, StatisticalRecord[]>();
  records.filter((record) => record.indicator.startsWith("Concordo —")).forEach((record) => {
    const audience = record.indicator.split("—").at(-1)?.trim() ?? "Comunidade educativa";
    const key = `${record.source}|${audience}`;
    groups.set(key, [...(groups.get(key) ?? []), record]);
  });
  return [...groups.entries()].map(([key, items]) => {
    const [source, audience] = key.split("|");
    const seen = new Set<string>();
    const observations = items.filter((item) => {
      const question = normalizeText(item.context.match(/question=([^;]+)/)?.[1] ?? item.location);
      if (seen.has(question)) return false;
      seen.add(question);
      return true;
    }).flatMap(item => {
      const value = parseStatisticalValue(item.value);
      return value === null ? [] : [{ value, id: item.id }];
    });
    return { source, audience, questions: observations.length, recordIds: observations.map(item => item.id),
      agreement: observations.length ? observations.reduce((sum, item) => sum + item.value, 0) / observations.length : 0 };
  }).sort((a, b) => a.source.localeCompare(b.source, "pt-PT", { numeric: true }));
}

const commentThemes = [
  { name: "Ensino, apoio e relação pedagógica", words: ["professor", "ensino", "aprendiz", "apoio", "aula", "educador"] },
  { name: "Ambiente, inclusão, disciplina e segurança", words: ["ambiente", "inclus", "bullying", "racismo", "disciplina", "seguran", "civismo", "respeito"] },
  { name: "Infraestruturas e bem-estar", words: ["obra", "espaço", "recreio", "ruído", "instala", "equipamento", "bem-estar"] },
  { name: "Gestão, comunicação e valorização profissional", words: ["gestão", "comunica", "opinião", "valoriza", "burocra", "meta", "teip", "lider"] },
];

function accountQuestionTopics(comments: QuestionnaireComment[]) {
  const prompts = [
    ["serv-ensino", "Que práticas ou apoios têm ajudado a aprender? Em que situações são menos úteis ou acessíveis?"],
    ["serv-bemestar", "Em que espaços ou momentos se sentem mais ou menos apoiados e seguros? Podem dar exemplos?"],
    ["lider-gestao", "Como funciona a comunicação e a organização no dia a dia? Em que situações encontram diferenças?"],
    ["lider-gestao", "Que dificuldades ou aspetos positivos observam na utilização dos espaços e equipamentos?"],
  ] as const;
  const items = new Map<string, { group: string; fieldId: string; question: string; sources: Set<string> }>();
  for (const comment of comments) {
    if (!comment.text.trim()) continue;
    const theme = themeForComment(comment.text);
    const index = commentThemes.findIndex(item => item.name === theme);
    const [fieldId, question] = prompts[index === 2 ? 3 : index === 3 ? 2 : index] ??
      ["res-recon", "Que aspetos da experiência escolar consideram importante compreender melhor? Podem dar exemplos?"];
    const key = JSON.stringify([comment.group, question]);
    const item = items.get(key) ?? { group: comment.group, fieldId, question, sources: new Set<string>() };
    if (comment.source.trim()) item.sources.add(comment.source.trim());
    items.set(key, item);
  }
  return [...items.values()];
}

function themeForComment(text: string) {
  const normalized = normalizeText(text);
  return commentThemes.find((theme) => theme.words.some((word) => normalized.includes(normalizeText(word))))?.name ?? "Outras perceções registadas";
}

function buildQuestionnaireReport(schoolName: string, records: StatisticalRecord[], treatments: StatisticalTreatment[], comments: QuestionnaireComment[]) {
  const questionnaireTreatments = treatments.filter((item) => item.respondentGroup);
  const rows = questionnaireSourceRows(records);
  if (!questionnaireTreatments.length) return "Trate primeiro os dados dos questionários para produzir o relatório analítico.";
  const overall = questionnaireTreatments.reduce((sum, item) => sum + (item.points.find((point) => point.label === "Concordo")?.value ?? 0), 0) / questionnaireTreatments.length;
  const quantitative = questionnaireTreatments.map((item) => {
    const agreement = item.points.find((point) => point.label === "Concordo")?.value ?? 0;
    const disagreement = item.points.find((point) => point.label === "Não concordo")?.value ?? 0;
    const unknown = item.points.find((point) => point.label === "Não sei")?.value ?? 0;
    return `Entre ${item.respondentGroup?.toLocaleLowerCase("pt-PT")}, observa-se ${agreement.toLocaleString("pt-PT", { maximumFractionDigits: 1 })}% de concordância, ${disagreement.toLocaleString("pt-PT", { maximumFractionDigits: 1 })}% de não concordância e ${unknown.toLocaleString("pt-PT", { maximumFractionDigits: 1 })}% de respostas «Não sei/sem resposta».`;
  }).join(" ");
  const thematic = new Map<string, QuestionnaireComment[]>();
  comments.forEach((comment) => { const theme = themeForComment(comment.text); thematic.set(theme, [...(thematic.get(theme) ?? []), comment]); });
  const thematicText = [...thematic.entries()].map(([theme, items]) => `${theme}. Os relatos de ${[...new Set(items.map((item) => item.group.toLocaleLowerCase("pt-PT")))].join(" e ")} assinalam ${items.map((item) => item.text.replace(/^[-•\s]+/, "").replace(/[.!?]+$/, "")).join("; ")}. Esta leitura qualitativa contextualiza as tendências estatísticas, sem permitir generalização para além dos testemunhos recolhidos.`).join("\n\n");
  const strengths = questionnaireTreatments.flatMap((item) => item.strengths.map((strength) => `${item.respondentGroup}: ${strength}`));
  const improvements = questionnaireTreatments.flatMap((item) => item.improvements.map((improvement) => `${item.respondentGroup}: ${improvement}`));
  return [
    "RELATÓRIO ANALÍTICO DOS QUESTIONÁRIOS",
    schoolName,
    "",
    "1. Enquadramento e metodologia do diagnóstico",
    `O presente relatório sistematiza a análise dos questionários aplicados à comunidade educativa de ${schoolName}. A leitura combina o tratamento quantitativo das respostas fechadas com a análise temática dos relatos escritos introduzidos na plataforma. As taxas de concordância resultam da agregação de «Concordo totalmente» e «Concordo»; a não concordância agrega «Discordo» e «Discordo totalmente»; «Não sei» inclui também as não respostas. As questões repetidas são deduplicadas antes do cálculo das médias simples.`,
    "",
    "2. Análise quantitativa global por público-alvo",
    `A concordância média entre os públicos analisados situa-se em ${overall.toLocaleString("pt-PT", { maximumFractionDigits: 1 })}%. ${quantitative}`,
    "",
    "Fonte | Público-alvo | Questões válidas | Taxa global de concordância",
    ...rows.map((row) => `${row.source} | ${row.audience} | ${row.questions} | ${row.agreement.toLocaleString("pt-PT", { maximumFractionDigits: 1 })}%`),
    "",
    "3. Leitura qualitativa e articulação com os resultados",
    thematicText || "Não foram ainda introduzidos relatos escritos. A interpretação disponível restringe-se, por isso, às tendências quantitativas globais.",
    "",
    "4. Pontos fortes sinalizados",
    strengths.length ? strengths.map((item) => `• ${item}`).join("\n") : "Não emerge um ponto forte global segundo o limiar de concordância definido.",
    "",
    "5. Áreas de melhoria sinalizadas",
    improvements.length ? improvements.map((item) => `• ${item}`).join("\n") : "Não emerge uma área de melhoria global segundo os limiares definidos.",
    "",
    "6. Síntese conclusiva",
    `Os resultados caracterizam perceções da comunidade e devem ser triangulados com evidência documental, observação e entrevistas. A convergência entre taxas globais e relatos escritos reforça a consistência interpretativa; divergências entre públicos constituem matéria de aprofundamento, não uma conclusão causal.`,
  ].join("\n");
}

function TreatmentChart({ treatment }: { treatment: StatisticalTreatment }) {
  const width = 720;
  const height = 260;
  const left = 54;
  const bottom = 44;
  const chartHeight = height - bottom - 18;
  const maximum = Math.max(...treatment.points.map((point) => point.value), 1);
  const slot = (width - left - 20) / Math.max(treatment.points.length, 1);
  const barWidth = Math.min(64, slot * 0.62);
  return <svg className="treatment-chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`Gráfico do indicador ${treatment.indicator}`}>
    <line x1={left} x2={width - 12} y1={height - bottom} y2={height - bottom} className="chart-axis" />
    {treatment.points.map((point, index) => {
      const barHeight = Math.max(2, (point.value / maximum) * chartHeight);
      const x = left + index * slot + (slot - barWidth) / 2;
      const y = height - bottom - barHeight;
      return <g key={`${point.label}-${index}`}><rect x={x} y={y} width={barWidth} height={barHeight} rx="4" className="chart-bar" /><text x={x + barWidth / 2} y={Math.max(12, y - 6)} textAnchor="middle" className="chart-value">{point.value.toLocaleString("pt-PT", { maximumFractionDigits: 1 })}{treatment.unit === "%" ? "%" : ""}</text><text x={x + barWidth / 2} y={height - 20} textAnchor="middle" className="chart-label">{point.label.slice(0, 18)}</text></g>;
    })}
  </svg>;
}

function QuestionnaireOverviewChart({ treatments }: { treatments: StatisticalTreatment[] }) {
  const width = 820;
  const height = 330;
  const left = 55;
  const bottom = 62;
  const chartHeight = height - bottom - 34;
  const groupSlot = (width - left - 20) / Math.max(treatments.length, 1);
  const colors = ["#5f8b70", "#b66d58", "#b8a563"];
  return <div className="overview-chart-wrap"><div className="chart-legend"><span><i style={{ background: colors[0] }} />Concordo</span><span><i style={{ background: colors[1] }} />Não concordo</span><span><i style={{ background: colors[2] }} />Não sei</span></div><svg className="treatment-chart overview-chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Gráfico geral das respostas por grupo">
    <line x1={left} x2={width - 12} y1={height - bottom} y2={height - bottom} className="chart-axis" />
    {treatments.map((treatment, groupIndex) => {
      const barWidth = Math.min(34, groupSlot / 4.5);
      const startX = left + groupIndex * groupSlot + (groupSlot - barWidth * 3 - 8) / 2;
      return <g key={treatment.id}>{treatment.points.map((point, pointIndex) => {
        const barHeight = (point.value / 100) * chartHeight;
        const x = startX + pointIndex * (barWidth + 4);
        const y = height - bottom - barHeight;
        return <g key={point.label}><rect x={x} y={y} width={barWidth} height={barHeight} rx="3" fill={colors[pointIndex]} /><text x={x + barWidth / 2} y={Math.max(14, y - 5)} textAnchor="middle" className="chart-value">{point.value.toLocaleString("pt-PT", { maximumFractionDigits: 0 })}%</text></g>;
      })}<text x={left + groupIndex * groupSlot + groupSlot / 2} y={height - 28} textAnchor="middle" className="chart-label">{treatment.respondentGroup}</text></g>;
    })}
  </svg></div>;
}

async function extractFile(file: File): Promise<TextChunk[]> {
  const extension = file.name.split(".").pop()?.toLowerCase();
  if (extension === "pdf") {
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/legacy/build/pdf.worker.min.mjs", import.meta.url).toString();
    const document = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
    const chunks: TextChunk[] = [];
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
      const page = await document.getPage(pageNumber);
      const content = await page.getTextContent();
      const text = content.items.map((item) => "str" in item ? `${item.str}${"hasEOL" in item && item.hasEOL ? "\n" : " "}` : "").join("").replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n").trim();
      if (text) chunks.push({ text, location: `p. ${pageNumber}` });
    }
    return chunks;
  }
  if (extension === "docx") {
    const mammoth = await import("mammoth");
    const result = await mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() });
    return result.value.trim() ? [{ text: result.value, location: "texto extraído · sem paginação estável" }] : [];
  }
  if (extension === "xlsx" || extension === "xls") {
    const XLSX = await import("xlsx");
    const workbook = XLSX.read(await file.arrayBuffer(), { type: "array" });
    return workbook.SheetNames.map((name) => ({ text: XLSX.utils.sheet_to_csv(workbook.Sheets[name]), location: `folha “${name}”` })).filter((chunk) => chunk.text.trim());
  }
  if (extension === "csv" || extension === "txt") {
    const text = await file.text();
    return text.trim() ? [{ text, location: "ficheiro de texto" }] : [];
  }
  throw new Error("Formato não suportado para leitura local");
}

async function extractValidatedReportStructure(file: File, reportText: string): Promise<ValidatedReportStructure> {
  if (!file.name.toLowerCase().endsWith(".docx")) {
    return { classificacoes: [], pontosFortes: {}, areasMelhoria: {}, complete: false, warnings: ["A verificação estrutural rigorosa exige o relatório validado em formato Word (.docx)."] };
  }
  const JSZip = (await import("jszip")).default;
  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  const xml = await zip.file("word/document.xml")?.async("string");
  if (!xml) return { classificacoes: [], pontosFortes: {}, areasMelhoria: {}, complete: false, warnings: ["Não foi possível ler a estrutura interna do documento Word."] };
  const documentXml = new DOMParser().parseFromString(xml, "application/xml");
  const tables = Array.from(documentXml.getElementsByTagNameNS("*", "tbl")).map((table) =>
    Array.from(table.children).filter((node) => node.localName === "tr").map((row) =>
      Array.from(row.children).filter((node) => node.localName === "tc").flatMap((cell) => {
        const paragraphs = Array.from(cell.getElementsByTagNameNS("*", "p")).map((paragraph) =>
          Array.from(paragraph.getElementsByTagNameNS("*", "t")).map((node) => node.textContent || "").join("").replace(/\s+/g, " ").trim()
        ).filter(Boolean);
        return paragraphs.length ? paragraphs : [""];
      })
    )
  );
  const structure = parseValidatedReportTables(tables);
  const coreProperties = await zip.file("docProps/core.xml")?.async("string") || "";
  const year = coreProperties.match(/<(?:dcterms:)?modified[^>]*>(20\d{2})-/i)?.[1]
    || coreProperties.match(/<(?:dcterms:)?created[^>]*>(20\d{2})-/i)?.[1]
    || "";
  const labels: string[] = [];
  for (const part of Object.keys(zip.files).filter((name) => /^word\/(?:header|footer)\d+\.xml$/.test(name))) {
    const content = await zip.file(part)?.async("string");
    if (!content) continue;
    const xml = new DOMParser().parseFromString(content, "application/xml");
    for (const paragraph of Array.from(xml.getElementsByTagNameNS("*", "p"))) {
      labels.push(Array.from(paragraph.getElementsByTagNameNS("*", "t")).map((node) => node.textContent || "").join(""));
    }
  }
  return addValidatedMetadata(structure, reportText, [...tables.flat(2), ...labels], year);
}

function addValidatedMetadata(structure: ValidatedReportStructure, reportText: string, tableValues: string[] = [], year = "") {
  const normalizedText = reportText.replace(/\s+/g, " ");
  const school = extractReportSchool(reportText, tableValues);
  const observation = normalizedText.match(/observação da prática educativa e letiva[^.!?]{0,100}?dias?\s+(\d{1,2})(?:\s+e\s+(\d{1,2}))?\s+de\s+([\p{L}]+)(?:\s+de\s+(20\d{2}))?/iu);
  const visits = normalizedText.match(/visita às instalações e entrevistas[^.!?]{0,180}?(?:entre\s+os\s+dias|nos\s+dias|\bde)\s+(\d{1,2})\s*(?:e|a|até|[-–—])\s*(\d{1,2})\s+de\s+([\p{L}]+)(?:\s+de\s+(20\d{2}))?/iu);
  const schools = extractVisitedSchools(reportText, school);
  structure.metadata = {
    school,
    observationDates: observation ? [observation[1] + (observation[2] ? ` e ${observation[2]}` : ""), observation[3], observation[4] || year].filter(Boolean).join(" de ") : "",
    visitDates: visits ? [`${visits[1]} a ${visits[2]}`, visits[3], visits[4] || year].filter(Boolean).join(" de ") : "",
    schools,
  };
  if (!school) structure.warnings.push("Não foi possível confirmar a identificação da unidade orgânica.");
  if (!visits) structure.warnings.push("Não foi possível confirmar as datas das visitas e entrevistas.");
  structure.complete = structure.warnings.length === 0;
  return structure;
}

const privacyPatterns: Array<{ kind: PrivacyFinding["kind"]; pattern: RegExp; replacement?: string }> = [
  { kind: "Contacto", pattern: /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, replacement: "[EMAIL REMOVIDO]" },
  { kind: "Contacto", pattern: /(?<!\d)(?:\+351[ .-]?)?(?:2\d{8}|9[1236]\d{7})(?!\d)/g, replacement: "[TELEFONE REMOVIDO]" },
  { kind: "Identificador", pattern: /\bPT50(?:[ .-]?\d){21}\b/gi, replacement: "[IBAN REMOVIDO]" },
  { kind: "Identificador", pattern: /\b(?:NIF|NIPC|NISS|CC|BI|n[úu]mero de aluno|n\.?[ºo] de aluno)\s*[:#-]?\s*[A-Z0-9][A-Z0-9 .-]{4,20}/gi, replacement: "[IDENTIFICADOR REMOVIDO]" },
  { kind: "Nome possível", pattern: /\b(?:Nome|Aluno|Aluna|Encarregado de Educa[cç][aã]o|Representante legal)\s*:\s*[A-ZÁÀÂÃÉÊÍÓÔÕÚÇ][\p{L}'’-]+(?:\s+(?:d[aeo]s?|e|[A-ZÁÀÂÃÉÊÍÓÔÕÚÇ][\p{L}'’-]+)){1,5}/gu, replacement: "[NOME REMOVIDO]" },
];

const sensitivePattern = /\b(?:sa[úu]de|diagn[óo]stico|defici[êe]ncia|incapacidade|medica[cç][aã]o|doen[cç]a|necessidades? educativas? espec[ií]ficas?|medidas? seletivas?|medidas? adicionais?|processo disciplinar|san[cç][aã]o disciplinar|viol[êe]ncia|bullying|contexto familiar|tribunal|comiss[aã]o de prote[cç][aã]o)\b/gi;

function defaultPrivacyCategory(source: string): PrivacyCategory {
  const normalized = source.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  if (/infoescolas|resultado|estatistic|questionario|taxa|indicador/.test(normalized)) return "Estatístico agregado";
  if (/projeto educativo|regulamento|plano anual|relatorio de autoavaliacao|plano de melhoria/.test(normalized)) return "Institucional público";
  return "Interno";
}

function privacyReview(source: string, chunks: TextChunk[]): PrivacyReview {
  const findings: PrivacyFinding[] = [];
  const sanitizedChunks = chunks.map((chunk, chunkIndex) => {
    let text = chunk.text;
    privacyPatterns.forEach((definition, patternIndex) => {
      definition.pattern.lastIndex = 0;
      text = text.replace(definition.pattern, (value) => {
        findings.push({ id: `${chunkIndex}-${patternIndex}-${findings.length}`, kind: definition.kind, value: value.slice(0, 120), location: chunk.location, redacted: true });
        return definition.replacement ?? "[DADO REMOVIDO]";
      });
    });
    sensitivePattern.lastIndex = 0;
    for (const match of chunk.text.matchAll(sensitivePattern)) {
      findings.push({ id: `${chunkIndex}-s-${findings.length}`, kind: "Informação sensível", value: match[0], location: chunk.location, redacted: false });
      if (findings.length >= 80) break;
    }
    return { ...chunk, text };
  });
  const sensitive = findings.some((finding) => finding.kind === "Informação sensível");
  const direct = findings.filter((finding) => finding.redacted).length;
  const risk: PrivacyRisk = sensitive || direct >= 5 ? "Elevado" : direct > 0 ? "Moderado" : "Baixo";
  return { source, category: defaultPrivacyCategory(source), risk, findings: findings.slice(0, 80), originalChunks: chunks, sanitizedChunks };
}

function getField(id: string) {
  return fields.find((field) => field.id === id) ?? fields[0];
}

function evidenceProbativeProfile(record: Evidence) {
  const text = normalizeText(`${record.claim} ${record.location}`);
  const linkedIndicators = record.indicatorIds?.length ?? 0;
  const hasSpecificLocation = Boolean(record.location.trim()) && !/^(amostra|sem pagina|nao identificada)$/i.test(normalizeText(record.location));
  const hasConcreteData = /\b\d+(?:[.,]\d+)?\s*%|\b(taxa|percentagem|media|resultado|evolucao|aumento|reducao|meta|impacto|efeito|progresso)\b/.test(text);
  const demonstratesPractice = /\b(implementa|realiza|executa|monitoriza|acompanha|aplica|desenvolve|funciona|assegura)\b/.test(text);
  const merelyIntended = /\b(preve|pretende|visa|devera|objetivo|orientacao|regulamento|criterio)\b/.test(text) && !demonstratesPractice && !hasConcreteData;
  const historical = /\b(20(?:0\d|1\d|2[0-4]))\b/.test(text);
  let score = 0;
  if (linkedIndicators > 0) score += linkedIndicators <= 2 ? 3 : 2;
  if (record.claim.trim().length >= 70) score += 1;
  if (hasSpecificLocation) score += 1;
  if (hasConcreteData) score += 2;
  else if (demonstratesPractice) score += 1;
  if (merelyIntended) score -= 1;
  if (historical) score -= 1;
  if (record.status === "Confirmada") score += 1;
  if (record.status === "Contraditória") score -= 2;
  const quality: Strength = score >= 7 ? "Forte" : score >= 4 ? "Moderada" : "Insuficiente";
  const demonstration = hasConcreteData ? (/\b(impacto|efeito|mudanca)\b/.test(text) ? "impacto" : "resultado") : demonstratesPractice ? "prática" : "intenção";
  return { quality, score, demonstration, historical };
}

function independentSourceKey(record: Evidence) {
  return normalizeText(record.source)
    .replace(/\b(anexo|volume|parte|capitulo|pagina|pp?|ficheiro)\b.*$/g, "")
    .replace(/\b(versao|revisto|final)\b/g, "")
    .replace(/\s+/g, " ").trim();
}

function triangulationFor(records: Evidence[]): TriangulationLevel {
  if (records.some((record) => record.status === "Contraditória")) return "Contraditória";
  const sourceFamilies = new Set(records.map(independentSourceKey).filter(Boolean));
  const sourceTypes = new Set(records.map((record) => record.sourceType));
  if (sourceFamilies.size >= 2 && sourceTypes.size >= 2) return "Confirmada";
  if (sourceFamilies.size >= 2 || sourceTypes.size >= 2) return "Parcial";
  return "Não realizada";
}

function strengthFor(records: Evidence[]): Strength {
  if (!records.length) return "Insuficiente";
  const profiles = records.map(evidenceProbativeProfile);
  const average = profiles.reduce((sum, item) => sum + item.score, 0) / profiles.length;
  const strongIndicators = profiles.filter((item) => item.quality === "Forte").length;
  if (average >= 6.5 || strongIndicators >= Math.ceil(records.length / 2)) return "Forte";
  if (average >= 3.5) return "Moderada";
  return "Insuficiente";
}

function fieldDiagnostic(field: Field, records: Evidence[], applicability: Record<string, IndicatorApplicability> = {}) {
  const applicableIds = (indicatorLabels[field.id] ?? []).map((_, index) => indicatorId(field.id, index)).filter((id) => applicability[id] !== "Não aplicável");
  const expected = applicableIds.length;
  const applicableSet = new Set(applicableIds);
  const linked = new Set(records.flatMap((record) => record.indicatorIds ?? []).filter((id) => applicableSet.has(id)));
  const sources = new Set(records.map(independentSourceKey).filter(Boolean));
  const sourceTypes = new Set(records.map((record) => record.sourceType));
  const corpus = normalizeText(records.map((record) => record.claim).join(" "));
  const hasResults = /\b(resultado|resultados|evolucao|melhoria|reducao|aumento|taxa|percentagem|impacto|efeito|mudanca|progresso|eficacia)\b/.test(corpus);
  const profiles = records.map((record) => ({ evidenceId: record.id, indicatorIds: record.indicatorIds ?? [], ...evidenceProbativeProfile(record) }));
  const triangulation = triangulationFor(records);
  return {
    indicatorTotal: expected,
    indicatorCovered: linked.size,
    coveragePercent: expected ? Math.round((linked.size / expected) * 100) : 0,
    evidenceCount: records.length,
    sourceCount: sources.size,
    sourceTypes: [...sourceTypes],
    independentDiversity: triangulation === "Confirmada",
    triangulation,
    hasContradictions: records.some((record) => record.status === "Contraditória"),
    hasResultsOrImpact: hasResults,
    evidenceQuality: strengthFor(records),
    evidenceProfiles: profiles,
    strength: strengthFor(records),
  };
}

function reportHeading(domain: string) {
  const index = domainOrder.indexOf(domain);
  return [`5.1 — Autoavaliação`, `5.2 — Liderança e gestão`, `5.3 — Prestação do serviço educativo`, `5.4 — Resultados`][index];
}

function completeSentence(value: string) {
  const sentence = value.trim().replace(/\s+/g, " ").replace(/\.{2,}$/g, ".").replace(/([!?])\1+$/g, "$1");
  return /[.!?]$/.test(sentence) ? sentence : `${sentence}.`;
}

function lowerInitial(value: string) {
  return value ? `${value.charAt(0).toLocaleLowerCase("pt-PT")}${value.slice(1)}` : value;
}

function cleanEvidenceClaim(value: string) {
  let text = value
    .replace(/[\u2022●▪◦*]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^No campo [^,]+,\s*/i, "")
    .replace(/^\d+\s*[A-Z]?\s*[-–—:]\s*(?:dados|resultados|realização|prestação|liderança|autoavaliação)[^–—:]{0,90}[-–—:]?\s*/i, "")
    .replace(/^(?:dados de realização|evidência documental|constatação)\s*[-–—:]\s*/i, "");

  const structuralLabel = /\b(?:público[- ]alvo|destinatários?|metas? específicas?|objetivos? específicos?|calendarização|recursos necessários|indicadores? de avaliação|responsáveis? pela ação)\b/i;
  const labelIndex = text.search(structuralLabel);
  if (labelIndex === 0) return "";
  if (labelIndex > 0) text = text.slice(0, labelIndex).trim();

  const normalized = normalizeText(text);
  if (/total de questionarios|concordo totalmente.*discordo|n\.?[oº]\s*%.*n\.?[oº]\s*%/.test(normalized)) return "";
  const numericTokens = text.match(/\b\d+(?:[.,]\d+)?%?\b/g)?.length ?? 0;
  const hasAnalyticalVerb = /\b(?:apresenta|regista|situa|evolui|aumenta|diminui|mantém|evidencia|indicia|permite|varia|corresponde)\b/i.test(text);
  if (numericTokens >= 3 && !hasAnalyticalVerb) return "";

  const percentage = text.match(/^(\d+(?:[.,]\d+)?\s*%)\s+(.{12,})$/);
  if (percentage) {
    const indicator = percentage[2].replace(/[.;:,\s]+$/, "");
    return `O indicador «${indicator}» apresenta o valor de ${percentage[1]}.`;
  }

  const words = text.split(/\s+/).filter(Boolean);
  if (text.length < 35 || words.length < 6) return "";
  return completeSentence(text.slice(0, 420));
}

function composeImpactNarrative(records: Array<Evidence & { narrativeClaim: string }>) {
  const corpus = normalizeText(records.map((record) => record.narrativeClaim).join(" "));
  const sentences: string[] = [];
  const monitorsPlanning = /monitoriza|monitorizacao|projeto educativo|plano anual de atividades|\bpaa\b|plano de acao|\bteip\b|estruturas e servicos/.test(corpus);
  const usesIndicators = /indicadores? de eficiencia|indicadores? de eficacia|dados recolhidos.*indicadores|monitorizacao e avaliacao/.test(corpus);
  const followsStudents = /monitorizacao continua dos alunos|apoio educativo mais intensivo|integracao plena na sala/.test(corpus);
  const targetsSuccess = /promover o sucesso|prevenir o abandono|absentismo|oferta extracurricular/.test(corpus);
  if (monitorsPlanning) sentences.push("A informação validada evidencia um sistema de acompanhamento que abrange os principais instrumentos de planeamento, as estruturas e os serviços do Agrupamento, procurando articular a execução das ações com a respetiva monitorização.");
  if (usesIndicators) sentences.push("A recolha de dados é enquadrada em indicadores de eficiência e eficácia, o que favorece uma leitura mais sistemática da concretização das medidas e da sua evolução.");
  if (followsStudents) sentences.push("No apoio educativo, o acompanhamento assume caráter contínuo e ajustável, partindo de uma intervenção mais intensiva e evoluindo para uma integração progressiva dos alunos na sala de aula.");
  if (targetsSuccess) sentences.push("Esta orientação mostra-se coerente com os objetivos de promoção do sucesso, prevenção do abandono e do absentismo e diversificação das oportunidades educativas.");
  if (!sentences.length) {
    const ideas = records.slice(0, 3).map((record) => record.narrativeClaim.replace(/[.!?]+$/, ""));
    sentences.push(`A informação disponível aponta para práticas de acompanhamento e avaliação relacionadas com ${ideas.map(lowerInitial).join("; ")}.`);
  }
  sentences.push("Em termos interpretativos, estas práticas revelam uma preocupação com a regulação dos processos e com o ajustamento das respostas às necessidades identificadas. Contudo, a evidência apresentada sustenta sobretudo a existência e a organização dos mecanismos de monitorização; a demonstração do seu impacto exige resultados comparáveis que permitam relacionar as medidas adotadas com as mudanças efetivamente alcançadas.");
  return sentences.join(" ");
}

function composeGenericAnalyticalNarrative(field: Field, records: Array<Evidence & { narrativeClaim: string }>) {
  const ideas = records.slice(0, 3).map((record) => record.narrativeClaim.replace(/[.!?]+$/, ""));
  const distinct = ideas.filter((idea, index) => ideas.findIndex((candidate) => normalizeText(candidate) === normalizeText(idea)) === index);
  if (!distinct.length) return `A evidência validada ainda não permite construir uma caracterização interpretativa segura do campo ${field.name.toLocaleLowerCase("pt-PT")}.`;
  const synthesis = distinct.length === 1
    ? lowerInitial(distinct[0])
    : `${distinct.slice(0, -1).map(lowerInitial).join("; ")}; e ${lowerInitial(distinct.at(-1) ?? "")}`;
  return `No campo ${field.name.toLocaleLowerCase("pt-PT")}, a informação validada permite identificar como elementos centrais ${synthesis}. Consideradas em conjunto, estas evidências caracterizam as práticas e opções organizacionais abrangidas pelos referentes do campo.`;
}

function composeFieldNarrative(field: Field, records: Evidence[], applicability: Record<string, IndicatorApplicability> = {}) {
  if (!records.length) return "Não existe ainda evidência validada suficiente para caracterizar este campo de análise ou formular um juízo avaliativo sustentado.";

  const confirmed = records.filter((record) => record.status === "Confirmada");
  const contradictory = records.filter((record) => record.status === "Contraditória");
  const provisional = records.filter((record) => record.status === "Por triangular");
  const ordered = [...confirmed, ...provisional, ...contradictory]
    .map((record) => ({ ...record, narrativeClaim: cleanEvidenceClaim(record.claim) }))
    .filter((record) => record.narrativeClaim);
  const strength = strengthFor(ordered);
  const diagnostic = fieldDiagnostic(field, records, applicability);
  if (!ordered.length) return `No campo ${field.name.toLocaleLowerCase("pt-PT")}, os registos validados correspondem sobretudo a fragmentos de tabelas ou listas e não permitem, sem reformulação, construir uma caracterização sintaticamente segura.`;

  const paragraphs: string[] = [field.id === "auto-impacto" ? composeImpactNarrative(ordered) : composeGenericAnalyticalNarrative(field, ordered)];

  if (contradictory.length) {
    paragraphs.push("A existência de informação contraditória impede, nesta fase, uma conclusão estável e requer esclarecimento através de fonte independente ou dos painéis de entrevista.");
  } else if (diagnostic.coveragePercent < 100) {
    paragraphs.push(`A análise cobre ${diagnostic.indicatorCovered} dos ${diagnostic.indicatorTotal} indicadores aplicáveis (${diagnostic.coveragePercent}%), permanecendo os restantes sem evidência validada.`);
  } else if (diagnostic.evidenceQuality === "Insuficiente") {
    paragraphs.push("Todos os indicadores do campo estão cobertos, mas a qualidade probatória das evidências associadas é ainda insuficiente para sustentar uma interpretação robusta.");
  } else if (diagnostic.triangulation === "Não realizada") {
    paragraphs.push("Todos os indicadores do campo estão cobertos por evidência pertinente, embora a interpretação dependa de uma única linha probatória e ainda não esteja triangulada.");
  } else if (diagnostic.triangulation === "Parcial") {
    paragraphs.push("Todos os indicadores do campo estão cobertos por evidência pertinente; a triangulação é parcial, por assentar em fontes próximas ou de natureza pouco diversificada.");
  } else if (!diagnostic.hasResultsOrImpact) {
    paragraphs.push("Todos os indicadores estão cobertos por fontes diversificadas; contudo, a evidência sustenta sobretudo práticas e processos, não permitindo ainda demonstrar resultados ou impacto.");
  } else if (strength === "Forte") paragraphs.push("A cobertura integral dos indicadores e a diversidade das fontes conferem robustez à interpretação.");

  return paragraphs.join(" ");
}

function buildNarratives(evidence: Evidence[], applicability: Record<string, IndicatorApplicability> = {}) {
  return Object.fromEntries(fields.map((field) => [field.id, composeFieldNarrative(field, evidence.filter((record) => record.fieldId === field.id && record.validated), applicability)]));
}

function preserveReviewedNarratives(evidence: Evidence[], narratives: Record<string, string>, applicability: Record<string, IndicatorApplicability> = {}) {
  const completed = buildNarratives(evidence, applicability);
  Object.entries(narratives).forEach(([fieldId, narrative]) => {
    const normalized = normalizeText(narrative);
    const containsStructuralFragments = /[•●▪◦*]|publico[- ]alvo|metas? especificas?|objetivos? especificos?|calendarizacao|recursos necessarios|total de questionarios|concordo totalmente.*discordo|n\.?[oº]\s*%.*n\.?[oº]\s*%/.test(normalized);
    const legacyConcatenation = /evidencia validada permite reconhecer que|em convergencia|acresce que|convergencia observada sustenta uma leitura/.test(normalized);
    if (narrative.trim() && !containsStructuralFragments && !legacyConcatenation) completed[fieldId] = narrative.trim();
  });
  return completed;
}

function buildReport(evidence: Evidence[], narratives: Record<string, string> = {}, applicability: Record<string, IndicatorApplicability> = {}) {
  const academicComparisons = requiredAcademicComparisons(evidence);
  const lines: string[] = [
    "MINUTA DE TRABALHO — SUJEITA A VALIDAÇÃO HUMANA",
    "",
    "Esta minuta foi organizada segundo o quadro de referência fornecido. Os juízos permanecem provisórios até à validação da equipa de avaliação.",
    "",
  ];

  domainOrder.forEach((domain) => {
    lines.push(reportHeading(domain), "");
    fields.filter((field) => field.domain === domain).forEach((field) => {
      const records = evidence.filter((record) => record.fieldId === field.id && record.validated);
      const baseNarrative = narratives[field.id]?.trim() || composeFieldNarrative(field, records, applicability);
      const narrative = field.id === "res-acad"
        ? academicNarrativeForReport(baseNarrative, academicComparisons)
        : baseNarrative;
      lines.push(`${field.section}. ${field.name}`, "", completeSentence(narrative), "");
    });
  });
  lines.push("NOTA DE CONTROLO", "A redação distingue evidência, inferência e juízo. A validação final, a seleção dos pontos fortes e das áreas de melhoria pertencem à equipa de avaliação.");
  return normalizeAcronyms(lines.join("\n"));
}

function isDirectCompletionComparison(value: string) {
  const normalized = normalizeText(value);
  // Os indicadores de equidade relativos aos beneficiários da ação social
  // escolar são, por vezes, a única comparação disponível para o 1.º ou o
  // 2.º ciclo. Não podem ser eliminados antes da redação do relatório.
  if (/\b(?:provas? nacionais?|sem retencoes|retencao|desistencia|por curso)\b/.test(normalized)) return false;
  return /percentagem de alunos.*(?:concluem|concluiram|conclusao).*(?:ciclo|ensino secundario|curso profissional|curso).*(?:em|no prazo de)\s+(?:dois|tres|quatro|[234])\s+anos/.test(normalized)
    || /percursos? diretos? de sucesso.*(?:ciclo|secundario|profissional)/.test(normalized);
}

function hasThreeCompleteAcademicYears(value: string) {
  const rows = [...value.matchAll(/\b((?:19|20)\d{2}[\/\-–](?:\d{2}|(?:19|20)\d{2})):\s*escola\s*-?\d+(?:[,.]\d+)?%\s*e\s*nacional\s*-?\d+(?:[,.]\d+)?%/gi)];
  return new Set(rows.map((row) => row[1])).size >= 3;
}

function requiredAcademicComparisons(records: Evidence[]) {
  return records
    .filter((item) => item.fieldId === "res-acad"
      && item.validated
      && item.sourceType === "Quantitativa"
      && /nacional|país|pais|portugal/i.test(item.claim)
      && (item.statisticalEvidenceUse === "academic-comparison" || isDirectCompletionComparison(item.claim))
      && hasThreeCompleteAcademicYears(item.claim))
    .sort((a, b) => {
      const scopeA = Number(a.statisticalScopeCode || infoEscolasScopeFromText(a.claim) || 99);
      const scopeB = Number(b.statisticalScopeCode || infoEscolasScopeFromText(b.claim) || 99);
      return scopeA - scopeB || a.claim.localeCompare(b.claim, "pt-PT", { numeric: true });
    })
    .map((item) => item.claim.trim())
    .filter((claim, index, claims) => claims.findIndex((candidate) => normalizeText(candidate.match(/indicador\s+«([^»]+)»/i)?.[1] || candidate) === normalizeText(claim.match(/indicador\s+«([^»]+)»/i)?.[1] || claim)) === index);
}

function academicComparisonTitle(value: string) {
  const normalized = normalizeText(value).replace(/(\d)\s*[.º°]+\s*/g, "$1 ");
  if (/provas? nacionais?|sem retencoes|retencao|desistencia|por curso/.test(normalized)) return false;
  return /percentagem de alunos.*concluem.*(?:1|2|3) ciclo.*(?:dois|tres|quatro|[234]) anos/.test(normalized)
    || /percentagem de alunos.*concluem.*cursos? cientifico.?humanisticos?.*tres anos/.test(normalized)
    || /percentagem de alunos.*concluem.*(?:curso|ensino) profissional.*tres anos/.test(normalized);
}

function academicComparisonsFromRawRecords(records: StatisticalRecord[]) {
  const grouped = new Map<string, StatisticalRecord[]>();
  records
    .filter((record) => record.dataset === "infoescolas"
      && (record.seriesRole === "school" || record.seriesRole === "national")
      && academicComparisonTitle(record.comparisonKey || record.indicator))
    .forEach((record) => {
      const key = `${record.sourceKey || normalizeText(record.source)}|${normalizeText(record.comparisonKey || record.indicator)}`;
      grouped.set(key, [...(grouped.get(key) ?? []), { ...record, evidenceUse: "academic-comparison" }]);
    });
  return [...grouped.entries()]
    .map(([id, items]) => buildInfoEscolasComparison(items, `repaired|${id}`).summary)
    .filter((summary) => Boolean(latestAcademicComparison(summary)));
}

function academicComparisonsFromMatrixTreatments(records: Evidence[], treatments: StatisticalTreatment[], rawRecords: StatisticalRecord[]) {
  const matrixTreatmentIds = new Set(records
    .filter((record) => record.fieldId === "res-acad" && record.validated && record.statisticalTreatmentId)
    .map((record) => record.statisticalTreatmentId as string));
  const summaries = treatments
    .filter((treatment) => matrixTreatmentIds.has(treatment.id)
      && treatment.fieldId === "res-acad"
      && /nacional|país|pais|portugal/i.test(treatment.summary)
      && Boolean(latestAcademicComparison(treatment.summary)))
    .map((treatment) => treatment.summary.trim())
    .filter(Boolean);
  const fromEvidence = requiredAcademicComparisons(records);
  const repairedFromRawData = academicComparisonsFromRawRecords(rawRecords);
  return [...repairedFromRawData, ...summaries, ...fromEvidence]
    .filter((value, index, values) => values.findIndex((candidate) => normalizeText(candidate.match(/indicador\s+«([^»]+)»/i)?.[1] || candidate) === normalizeText(value.match(/indicador\s+«([^»]+)»/i)?.[1] || value)) === index)
    .sort((a, b) => Number(infoEscolasScopeFromText(a) || 99) - Number(infoEscolasScopeFromText(b) || 99));
}

function infoEscolasScopeFromText(value: string) {
  const normalized = normalizeText(value).replace(/(\d)\s*[.º°]+\s*/g, "$1 ");
  // As designações do ensino profissional podem mencionar a conclusão
  // prévia do 3.º ciclo. As ofertas têm de ser reconhecidas antes dos ciclos
  // para essa referência contextual não alterar a classificação do indicador.
  if (/profissional/.test(normalized)) return "5";
  if (/cientifico.?humanistico|ensino secundario/.test(normalized)) return "4";
  if (/1 ciclo|primeiro ciclo/.test(normalized)) return "1";
  if (/2 ciclo|segundo ciclo/.test(normalized)) return "2";
  if (/3 ciclo|terceiro ciclo/.test(normalized)) return "3";
  return "";
}

function evidenceRevision(records: Evidence[], fieldId: string) {
  return "v2:" + records
    .filter((record) => record.fieldId === fieldId && record.validated)
    .map((record) => JSON.stringify([record.id, record.status, record.claim, record.source, record.sourceType, record.location, record.strength, record.indicatorIds ?? []]))
    .sort()
    .join("\n");
}

function markEvidenceAsTriangulated(records: Evidence[], fieldIds: Set<string>) {
  return records.map((record) => record.validated && fieldIds.has(record.fieldId) && record.status === "Por triangular"
    ? { ...record, status: "Confirmada" as EvidenceStatus }
    : record);
}

function academicComparisonCoreFacts(value: string) {
  const normalized = normalizeText(value).replace(/−/g, "-");
  return {
    years: [...new Set(normalized.match(/\b(?:19|20)\d{2}\/\d{2}\b/g) ?? [])],
    percentages: [...new Set((normalized.match(/-?\d+(?:[,.]\d+)?\s*%/g) ?? [])
      .map((item) => item.replace(/\s+/g, "").replace(",", ".")))],
  };
}

function containsAcademicComparison(text: string, comparison: string) {
  const normalized = normalizeText(text).replace(/−/g, "-");
  const comparable = normalized.replace(/\s+/g, "").replace(/,/g, ".");
  const core = academicComparisonCoreFacts(comparison);
  // A série já está presente quando conserva todos os anos e os valores
  // percentuais da escola e do nacional. Diferenças em p.p. podem ser
  // legitimamente reformuladas por extenso e não devem provocar a reinserção
  // integral do mesmo bloco no fim da secção.
  return core.years.length > 0
    && core.percentages.length > 0
    && core.years.every((year) => normalized.includes(year))
    && core.percentages.every((value) => comparable.includes(value));
}

function polishAcademicComparison(value: string) {
  return value
    .replace(/\babaixo\s+de\s+o\s+valor\s+nacional\b/gi, "abaixo do valor nacional")
    .replace(/\bacima\s+de\s+o\s+valor\s+nacional\b/gi, "acima do valor nacional")
    .replace(/\babaixo\s+de\s+a\s+média\s+nacional\b/gi, "abaixo da média nacional")
    .replace(/\bacima\s+de\s+a\s+média\s+nacional\b/gi, "acima da média nacional")
    .replace(/\s+([,.;:])/g, "$1")
    .trim();
}

function ensureAcademicComparisonsInNarrative(narrative: string, comparisons: string[]) {
  const missing = comparisons.filter((comparison) => !containsAcademicComparison(narrative, comparison));
  return [narrative.trim(), ...missing.map(polishAcademicComparison)].filter(Boolean).join("\n\n");
}

function compactAcademicComparisonForReport(value: string) {
  const indicator = value.match(/indicador\s+«([^»]+)»/i)?.[1]?.trim() || "conclusão no tempo esperado";
  const rows = [...value.matchAll(/\b((?:19|20)\d{2}[\/\-–](?:\d{2}|(?:19|20)\d{2})):\s*escola\s*(-?\d+(?:[,.]\d+)?)%\s*e\s*nacional\s*(-?\d+(?:[,.]\d+)?)%/gi)]
    .map((match) => ({
      period: match[1],
      school: Number.parseFloat(match[2].replace(",", ".")),
      national: Number.parseFloat(match[3].replace(",", ".")),
    }))
    .filter((row) => Number.isFinite(row.school) && Number.isFinite(row.national));
  if (!rows.length) return polishAcademicComparison(value);
  const format = (number: number) => number.toLocaleString("pt-PT", { maximumFractionDigits: 1 });
  const join = (items: string[]) => items.join(", ").replace(/, ([^,]+)$/, " e $1");
  const years = join(rows.map((row) => row.period));
  const schoolValues = join(rows.map((row) => `${format(row.school)}%`));
  const nationalValues = join(rows.map((row) => `${format(row.national)}%`));
  const differences = join(rows.map((row) => {
    const difference = row.school - row.national;
    return `${difference > 0 ? "+" : ""}${format(difference)} p.p.`;
  }));
  return `No indicador «${indicator}», nos anos letivos ${years}, o agrupamento registou, respetivamente, ${schoolValues}, face a ${nationalValues} no país, correspondendo a diferenças de ${differences}.`;
}

function compactAcademicComparisonsSummary(comparisons: string[]) {
  const items = comparisons.map((value) => {
    const indicator = value.match(/indicador\s+«([^»]+)»/i)?.[1]?.trim() || "conclusão no tempo esperado";
    const rows = [...value.matchAll(/\b((?:19|20)\d{2}[\/\-–](?:\d{2}|(?:19|20)\d{2})):\s*escola\s*(-?\d+(?:[,.]\d+)?)%\s*e\s*nacional\s*(-?\d+(?:[,.]\d+)?)%/gi)]
      .map((match) => ({ school: Number.parseFloat(match[2].replace(",", ".")), national: Number.parseFloat(match[3].replace(",", ".")) }));
    if (rows.length < 3) return "";
    const differences = rows.map((row) => row.school - row.national);
    const format = (number: number) => `${number > 0 ? "+" : ""}${number.toLocaleString("pt-PT", { maximumFractionDigits: 1 })}`;
    const shortLabel = indicator
      .replace(/^Percentagem de alunos (?:do agrupamento )?que /i, "")
      .replace(/^Percentagem de alunos /i, "")
      .replace(/concluem os cursos científico-humanísticos/i, "conclusão dos cursos científico-humanísticos")
      .replace(/concluem o /i, "conclusão do ");
    return `${lowerInitial(shortLabel)} (${differences.map(format).join("; ")} p.p.)`;
  }).filter(Boolean);
  if (!items.length) return "";
  return `Nos três últimos anos letivos disponíveis, os percursos diretos de sucesso situaram-se face à referência nacional do seguinte modo: ${items.join("; ")}.`;
}

function academicScopeLabel(value: string) {
  const scope = infoEscolasScopeFromText(value);
  if (scope === "1") return "1.º ciclo";
  if (scope === "2") return "2.º ciclo";
  if (scope === "3") return "3.º ciclo";
  if (scope === "4") return "cursos científico-humanísticos";
  if (scope === "5") return "ensino profissional";
  return "";
}

function academicComparisonRows(value: string) {
  return [...value.matchAll(/\b((?:19|20)\d{2}[\/\-–](?:\d{2}|(?:19|20)\d{2})):\s*escola\s*(-?\d+(?:[,.]\d+)?)%\s*e\s*nacional\s*(-?\d+(?:[,.]\d+)?)%/gi)]
    .map((match) => ({ period: match[1], school: Number.parseFloat(match[2].replace(",", ".")), national: Number.parseFloat(match[3].replace(",", ".")) }))
    .filter((row) => Number.isFinite(row.school) && Number.isFinite(row.national));
}

function latestAcademicComparison(value: string) {
  return academicComparisonRows(value).at(-1);
}

function structuredAcademicNarrative(comparisons: string[], _qualitative = "") {
  const entries = ["1", "2", "3", "4", "5"].flatMap((scope) => {
    const candidates = comparisons.filter((comparison) => infoEscolasScopeFromText(comparison) === scope);
    return candidates.flatMap((comparison) => {
      const latest = latestAcademicComparison(comparison);
      return latest ? [{ scope, label: academicScopeLabel(comparison), latest, rows: academicComparisonRows(comparison), equity: /\b(?:ASE|ação social escolar)\b/i.test(comparison), comparison }] : [];
    });
  });
  const select = (scope: string, equity: boolean) => entries.find((item) => item.scope === scope && item.equity === equity);
  const generalBasic = ["1", "2", "3"].map((scope) => select(scope, false)).filter((item): item is NonNullable<typeof item> => Boolean(item));
  const equityBasic = ["1", "2", "3"].map((scope) => select(scope, true)).filter((item): item is NonNullable<typeof item> => Boolean(item));
  const secondary = select("4", false) || entries.find((item) => item.scope === "4");
  const professional = select("5", false) || entries.find((item) => item.scope === "5");
  const paragraphs: string[] = [];
  const relative = (item: typeof entries[number]) => {
    const position = (row: typeof item.latest) => row.school > row.national ? "acima da" : row.school < row.national ? "abaixo da" : "em linha com a";
    const latest = position(item.latest);
    return item.rows.length > 1 && item.rows.every(row => position(row) === latest)
      ? `mantém-se ${latest} referência nacional nos anos comparáveis`
      : `situa-se ${latest} referência nacional no último ano com dados comparáveis`;
  };
  if (generalBasic.length) paragraphs.push(generalBasic.map(item => `No ${item.scope}.º ciclo, a conclusão no tempo esperado ${relative(item)}.`).join(" "));
  if (secondary) paragraphs.push(`Nos cursos científico-humanísticos, a conclusão no tempo esperado ${relative(secondary)}.`);
  if (professional) paragraphs.push(`No ensino profissional, a conclusão no tempo esperado ${relative(professional)}.`);
  if (equityBasic.length) {
    paragraphs.push(`Entre os alunos beneficiários da ação social escolar (ASE), ${equityBasic.map(item => `a conclusão no ${item.scope}.º ciclo ${relative(item)}`).join("; ")}.`);
  }
  return paragraphs.join("\n\n");
}

function academicNarrativeForReport(narrative: string, comparisons: string[]) {
  let qualitative = narrative.trim();
  comparisons.forEach((comparison) => { qualitative = qualitative.replace(comparison, "").trim(); });
  qualitative = qualitative.split(/\n{2,}/).filter((paragraph) => {
    const percentages = paragraph.match(/-?\d+(?:[,.]\d+)?\s*%/g)?.length ?? 0;
    return !(percentages >= 4 && /nacional|país|pais|portugal/i.test(paragraph));
  }).join(" ").replace(/\s+/g, " ").trim();
  const qualitativeSentences = qualitative
    .split(/(?<=[.!?])\s+(?=[A-ZÁÀÂÃÉÊÍÓÔÕÚÇ])/)
    .filter((sentence) => sentence.length >= 30 && !/\b(?:evidência validada|base probatória|indicadores aplicáveis|triangulação)\b/i.test(sentence))
    .slice(0, 3)
    .join(" ");
  return structuredAcademicNarrative(comparisons, qualitativeSentences);
}

function academicScopesPresent(value: string) {
  const normalized = normalizeText(value);
  return new Set([
    /\b1 ciclo|primeiro ciclo/.test(normalized) ? "1" : "",
    /\b2 ciclo|segundo ciclo/.test(normalized) ? "2" : "",
    /\b3 ciclo|terceiro ciclo/.test(normalized) ? "3" : "",
    /cientifico.?humanistico|ensino secundario/.test(normalized) ? "4" : "",
    /ensino profissional|cursos? profissionais?/.test(normalized) ? "5" : "",
  ].filter(Boolean));
}

function ensureAcademicScopeCoverage(report: string, comparisons: string[], fallback: string) {
  const expected = new Set(comparisons.map(infoEscolasScopeFromText).filter(Boolean));
  const expression = /(\n5\.4\.1\.?\s+[^\n]*\n)([\s\S]*?)(?=\n5\.4\.2\.?\s+)/i;
  const match = expression.exec(report);
  if (!match) return report;
  const present = academicScopesPresent(match[2]);
  if (match[2].trim() && !/\d\s*%|\bp\s*\.\s*p\s*\.|pontos percentuais/iu.test(match[2]) &&
    [...expected].every((scope) => present.has(scope))) return report;
  if (!fallback.trim()) return report;
  return report.replace(expression, `${match[1]}\n${fallback.trim()}\n`);
}

function replaceAcademicSectionInReport(report: string, narrative: string) {
  const expression = /(\n5\.4\.1\.?\s+[^\n]*\n)[\s\S]*?(?=\n5\.4\.2\.?\s+)/i;
  if (!expression.test(report)) return ensureAcademicComparisonsInReport(report, []);
  return report.replace(expression, (_whole, heading: string) => `${heading}\n${completeSentence(narrative)}\n`);
}

function sanitizeAcademicSectionInReport(report: string) {
  const expression = /(\n5\.4\.1\.?\s+[^\n]*\n)([\s\S]*?)(?=\n5\.4\.2\.?\s+)/i;
  const match = expression.exec(report);
  if (!match) return report;
  const paragraphs = match[2]
    .split(/\n{2,}/)
    .map((paragraph) => paragraph.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .filter((paragraph) => !/^(?:No indicador «|A leitura comparada dos três últimos anos|Entre 20\d{2}\/\d{2} e 20\d{2}\/\d{2}|A interpretação deve atender)/i.test(paragraph));
  const unique = paragraphs.filter((paragraph, index) => paragraphs.findIndex((candidate) => normalizeText(candidate) === normalizeText(paragraph)) === index);
  let body = unique.slice(0, 4).join("\n\n");
  if (body.length > 4_200) {
    const sentences = body.split(/(?<=[.!?])\s+(?=[A-ZÁÀÂÃÉÊÍÓÔÕÚÇ])/);
    body = "";
    for (const sentence of sentences) {
      if (body.length + sentence.length > 4_200) break;
      body = `${body}${body ? " " : ""}${sentence}`;
    }
  }
  return report.replace(expression, `${match[1]}\n${body.trim()}\n`);
}

function ensureAcademicComparisonsInReport(report: string, comparisons: string[]) {
  const missing = comparisons.filter((comparison) => !containsAcademicComparison(report, comparison));
  if (!missing.length) return report;
  const block = missing.map(compactAcademicComparisonForReport).join("\n\n");
  const nextSection = /\n5\.4\.2\.?\s+/i;
  const match = nextSection.exec(report);
  if (!match || match.index === undefined) return `${report.trim()}\n\n${block}`;
  return `${report.slice(0, match.index).trimEnd()}\n\n${block}\n${report.slice(match.index)}`;
}

const negativeConclusionPattern = /\b(?:não|sem|insuficiente|limitad[ao]s?|fragilidad|desigual|irregular|carece|lacuna|contradit|abaixo|reduzid[ao]s?|não permite|não demonstra|por consolidar|necessita|requer)\b/i;
const boilerplateConclusionPattern = /\b(?:evidência validada|base probatória|formulação do juízo|validação da equipa|fontes? independente|não demonstram?, por si só)\b/i;

function conclusionSentence(value: string) {
  return completeSentence(value.replace(/^No campo [^,]+,\s*/i, "").replace(/^A informação (?:validada|disponível) (?:permite identificar|evidencia|aponta para)\s*/i, "").trim());
}

function conclusionClauses(value: string) {
  return value
    .split(/(?<=[.!?])\s+|\s+(?:mas|contudo|porém|todavia|não obstante)\s+/i)
    .map((item) => item.trim())
    .filter((item) => item.length >= 35 && !boilerplateConclusionPattern.test(item));
}

function representativeConclusionEvidence(records: Evidence[], limit = 5) {
  const statusWeight: Record<EvidenceStatus, number> = { Contraditória: 5, Confirmada: 4, "Por triangular": 2, Ausente: 1 };
  const strengthWeight: Record<Strength, number> = { Forte: 3, Moderada: 2, Insuficiente: 1 };
  const ordered = [...records].sort((a, b) =>
    (statusWeight[b.status] + strengthWeight[b.strength]) - (statusWeight[a.status] + strengthWeight[a.strength]));
  const selected: Evidence[] = [];
  const sourceTypes = new Set<string>();
  ordered.forEach((record) => {
    if (selected.length >= limit) return;
    if (!sourceTypes.has(record.sourceType) || selected.length < Math.min(3, limit)) {
      selected.push(record);
      sourceTypes.add(record.sourceType);
    }
  });
  ordered.forEach((record) => {
    if (selected.length < limit && !selected.some((item) => item.id === record.id)) selected.push(record);
  });
  return selected.slice(0, limit);
}

function conclusionIndicatorProfiles(field: Field, records: Evidence[], applicability: Record<string, IndicatorApplicability>) {
  const profiles = (indicatorLabels[field.id] ?? []).map((label, index) => {
    const id = indicatorId(field.id, index);
    const linked = records.filter((record) => record.indicatorIds?.includes(id));
    return {
      id,
      label,
      applicability: applicability[id] ?? "Por confirmar",
      count: linked.length,
      strength: strengthFor(linked),
      triangulation: triangulationFor(linked),
      status: [...new Set(linked.map((record) => record.status))],
      sourceTypes: [...new Set(linked.map((record) => record.sourceType))],
      evidence: representativeConclusionEvidence(linked, 3).map((record) => record.claim.slice(0, 320)),
    };
  });
  const unlinked = records.filter((record) => !(record.indicatorIds?.length));
  return {
    profiles,
    unlinkedCount: unlinked.length,
    unlinkedEvidence: representativeConclusionEvidence(unlinked, 4).map((record) => record.claim.slice(0, 320)),
  };
}

function conclusionSourceProfiles(records: Evidence[]) {
  return (["Documental", "Quantitativa", "Testemunhal", "Normativa"] as Evidence["sourceType"][]).map((sourceType) => {
    const sourceRecords = records.filter((record) => record.sourceType === sourceType);
    return {
      sourceType,
      count: sourceRecords.length,
      confirmed: sourceRecords.filter((record) => record.status === "Confirmada").length,
      contradictory: sourceRecords.filter((record) => record.status === "Contraditória").length,
      evidence: representativeConclusionEvidence(sourceRecords, 5).map((record) => record.claim.slice(0, 360)),
    };
  }).filter((profile) => profile.count > 0);
}

function conclusionEvaluativeBalance(records: Evidence[]) {
  const positivePattern = /\b(?:acima|sucesso|melhoria|evolução favorável|elevad[ao]s?|robust[ao]s?|consolid|generaliz|articula|participa|envolv|inova|eficaz|impacto positivo|satisfa|reconhec|inclus|equidade|sem retenções|ausência de retenções)\b/i;
  const limitationPattern = /\b(?:abaixo|insucesso|fragilidad|insuficiente|dificuldade|desigual|irregular|lacuna|contradit|reduzid[ao]s?|carece|por consolidar|não demonstra|não permite|ausência de monitorização|ausência de metas)\b/i;
  let positive = 0;
  let limitation = 0;
  let mixed = 0;
  records.forEach((record) => {
    const hasPositive = positivePattern.test(record.claim);
    const hasLimitation = limitationPattern.test(record.claim);
    if (hasPositive && hasLimitation) mixed += 1;
    else if (hasPositive) positive += 1;
    else if (hasLimitation) limitation += 1;
  });
  return { positive, limitation, mixed, neutral: Math.max(0, records.length - positive - limitation - mixed) };
}

function localDomainConclusions(narratives: Record<string, string>, evidence: Evidence[]): DomainConclusion[] {
  return domainOrder.map((domain) => {
    const domainFields = fields.filter((field) => field.domain === domain);
    const domainRecords = evidence.filter((record) => record.validated && domainFields.some((field) => field.id === record.fieldId));
    const sentences = domainFields.flatMap((field) => conclusionClauses(narratives[field.id] || composeFieldNarrative(field, domainRecords.filter((record) => record.fieldId === field.id))));
    const improvements = sentences.filter((item) => negativeConclusionPattern.test(item)).slice(0, 4).map(conclusionSentence);
    const strengths = sentences.filter((item) => !negativeConclusionPattern.test(item)).slice(0, 4).map(conclusionSentence);
    const covered = domainFields.filter((field) => domainRecords.some((record) => record.fieldId === field.id)).length;
    const strongFields = domainFields.filter((field) => strengthFor(domainRecords.filter((record) => record.fieldId === field.id)) === "Forte").length;
    let rating: Rating = "Por definir";
    if (covered === domainFields.length && strengths.length > improvements.length && strongFields >= Math.ceil(domainFields.length / 2)) rating = "Muito bom";
    else if (covered >= Math.ceil(domainFields.length / 2) && strengths.length > improvements.length) rating = "Bom";
    else if (covered > 0 && strengths.length && improvements.length) rating = "Suficiente";
    else if (covered > 0 && improvements.length > strengths.length) rating = "Insuficiente";
    const rationale = rating === "Por definir"
      ? "A cobertura ou a robustez da evidência ainda não permite propor uma menção com segurança."
      : `A proposta considera a cobertura de ${covered}/${domainFields.length} campos, ${strongFields} campo(s) com evidência forte e o predomínio relativo de ${strengths.length} leitura(s) positiva(s) face a ${improvements.length} limitação(ões). A menção requer validação pela equipa e não decorre de uma média automática.`;
    return { domain, strengths, improvements, rating, rationale };
  });
}

function conclusionsExport(conclusions: DomainConclusion[]) {
  const lines = ["QUADRO-RESUMO DAS CLASSIFICAÇÕES", ""];
  conclusions.forEach((item) => lines.push(`${item.domain}: ${item.rating}`, item.rationale, ""));
  lines.push("PONTOS FORTES", "");
  conclusions.forEach((item) => lines.push(item.domain, ...(item.strengths.length ? item.strengths.map((value) => `• ${value}`) : ["[A validar]" ]), ""));
  lines.push("ÁREAS DE MELHORIA", "");
  conclusions.forEach((item) => lines.push(item.domain, ...(item.improvements.length ? item.improvements.map((value) => `• ${value}`) : ["[A validar]" ]), ""));
  lines.push("NOTA", "As classificações, os pontos fortes e as áreas de melhoria constituem propostas de trabalho sujeitas a validação pela equipa de avaliação.");
  return lines.join("\n");
}

function createAnalysisBlocks(chunks: TextChunk[], targetSize = 8_000, overlapSize = 800): AnalysisBlock[] {
  const units: TextChunk[] = [];
  chunks.forEach((chunk) => {
    if (chunk.text.length <= targetSize) units.push(chunk);
    else {
      let start = 0;
      let part = 1;
      while (start < chunk.text.length) {
        const end = Math.min(start + targetSize, chunk.text.length);
        units.push({ text: chunk.text.slice(start, end), location: `${chunk.location} · parte ${part}` });
        if (end === chunk.text.length) break;
        start = Math.max(end - overlapSize, start + 1);
        part += 1;
      }
    }
  });

  const blocks: AnalysisBlock[] = [];
  let current: TextChunk[] = [];
  let currentSize = 0;
  for (const unit of units) {
    if (current.length && currentSize + unit.text.length > targetSize) {
      blocks.push({ text: current.map((item) => `[${item.location}]\n${item.text}`).join("\n\n"), label: `${current[0].location} — ${current[current.length - 1].location}` });
      const previous = current[current.length - 1];
      const overlapText = previous.text.slice(-overlapSize);
      current = overlapText ? [{ text: overlapText, location: `${previous.location} · contexto sobreposto` }] : [];
      currentSize = overlapText.length;
    }
    current.push(unit);
    currentSize += unit.text.length;
  }
  if (current.length) blocks.push({ text: current.map((item) => `[${item.location}]\n${item.text}`).join("\n\n"), label: `${current[0].location} — ${current[current.length - 1].location}` });
  return blocks;
}

const simplifiedDomainNames = ["Autoavaliação", "Liderança e Gestão", "Prestação do Serviço Educativo", "Resultados"] as const;

function reportSection(text: string, startNumber: number, endNumber?: number) {
  const start = new RegExp(`(?:^|\\n)\\s*${startNumber}\\.\\s+`, "im").exec(text);
  if (!start) return "";
  const from = start.index + start[0].length;
  if (!endNumber) return text.slice(from);
  const rest = text.slice(from);
  const end = new RegExp(`(?:^|\\n)\\s*${endNumber}\\.\\s+`, "im").exec(rest);
  return end ? rest.slice(0, end.index) : rest;
}

function canonicalSimplifiedDomain(value: string): typeof simplifiedDomainNames[number] | "" {
  const normalized = normalizeText(value.replace(/[*#:|]/g, " ").trim());
  if (/^autoavaliacao\b/.test(normalized)) return "Autoavaliação";
  if (/^lideranca e gestao\b/.test(normalized)) return "Liderança e Gestão";
  if (/^prestacao do servico educativo\b/.test(normalized)) return "Prestação do Serviço Educativo";
  if (/^resultados\b/.test(normalized) && !/^resultados academicos/.test(normalized) && !/^resultados sociais/.test(normalized)) return "Resultados";
  return "";
}

function cleanSimplifiedItem(value: string) {
  return value.replace(/^\s*(?:[•§▪◦*-]|\d+[.)])\s*/, "").replace(/\s+/g, " ").trim();
}

function extractDomainItems(section: string) {
  const result: Record<string, string[]> = Object.fromEntries(simplifiedDomainNames.map((domain) => [domain, []]));
  let current: typeof simplifiedDomainNames[number] | "" = "";
  section.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).forEach((line) => {
    const domain = canonicalSimplifiedDomain(line);
    if (domain) { current = domain; return; }
    const item = cleanSimplifiedItem(line);
    if (!current || item.length < 12 || /^(domínio|classificação|pontos fortes|áreas de melhoria)$/i.test(item)) return;
    if (!result[current].some((existing) => normalizeText(existing) === normalizeText(item))) result[current].push(item);
  });
  return result;
}

function simplifyForStudents(value: string) {
  const replacements: Array<[RegExp, string]> = [
    [/procedimentos? de autoavaliação sistemáticos?/gi, "formas regulares de avaliar o trabalho da escola"],
    [/articulação curricular/gi, "ligação entre as diferentes disciplinas"],
    [/metodologias? ativas?/gi, "formas de aprender com participação dos alunos"],
    [/sentido de pertença/gi, "sentir que fazem parte da escola"],
    [/resultados académicos/gi, "resultados escolares"],
    [/monitorização/gi, "acompanhamento regular"],
    [/planeamento estratégico/gi, "definição de objetivos e das formas de os alcançar"],
    [/comunidade educativa/gi, "alunos, famílias e profissionais da escola"],
    [/práticas letivas/gi, "formas de ensinar"],
    [/processos de ensino e de aprendizagem/gi, "formas de ensinar e aprender"],
  ];
  return replacements.reduce((text, [pattern, replacement]) => text.replace(pattern, replacement), value).replace(/\s+/g, " ").trim();
}

function nominalizeImprovement(value: string) {
  const rules: Array<[RegExp, string]> = [
    [/^Reforçar\s+/i, "Reforço de "], [/^Melhorar\s+/i, "Melhoria de "], [/^Aprofundar\s+/i, "Aprofundamento de "],
    [/^Consolidar\s+/i, "Consolidação de "], [/^Promover\s+/i, "Promoção de "], [/^Assegurar\s+/i, "Garantia de "],
    [/^Definir\s+/i, "Definição de "], [/^Monitorizar\s+/i, "Acompanhamento de "], [/^Articular\s+/i, "Articulação de "],
  ];
  const matched = rules.find(([pattern]) => pattern.test(value));
  return matched ? value.replace(matched[0], matched[1]) : value;
}

function localSimplifiedReport(text: string, audience: SimplifiedAudience): SimplifiedReportContent {
  const strengthsRaw = extractDomainItems(reportSection(text, 3, 4));
  const improvementsRaw = extractDomainItems(reportSection(text, 4, 5));
  const transform = (value: string, improvement = false) => audience === "alunos" ? simplifyForStudents(value) : improvement ? nominalizeImprovement(value) : value;
  const points = (source: Record<string, string[]>, improvement = false) => Object.fromEntries(simplifiedDomainNames.map((domain) => [domain, source[domain].length ? source[domain].map((item) => transform(item, improvement)) : [improvement ? "Não foram identificados aspetos específicos a melhorar neste domínio." : "Não foram identificados aspetos específicos a destacar neste domínio."]]));
  const body = reportSection(text, 5);
  const projects = body.split(/\r?\n/).map(cleanSimplifiedItem).filter((line) => line.length > 15 && /\b(projeto|programa|clube|iniciativa|parceria|atividade|mentoria|assembleia|intercambio|voluntariado|curso profissional|dupla certificacao|formacao pratica)\b/i.test(normalizeText(line))).filter((line, index, values) => values.findIndex((item) => normalizeText(item) === normalizeText(line)) === index).slice(0, 40).map((item) => transform(item));
  const familyRole = audience === "familias" ? body.split(/\r?\n/).map(cleanSimplifiedItem).filter((line) => line.length > 15 && /\b(familias?|pais|encarregados? de educacao|associacao de pais|escola-familia)\b/i.test(normalizeText(line))).filter((line, index, values) => values.findIndex((item) => normalizeText(item) === normalizeText(line)) === index).slice(0, 12) : [];
  const ratingsSection = reportSection(text, 2, 3);
  const ratingValues = ["Excelente", "Muito bom", "Bom", "Suficiente", "Insuficiente"];
  const classifications = simplifiedDomainNames.map((domain) => {
    const domainIndex = normalizeText(ratingsSection).indexOf(normalizeText(domain));
    const nearby = domainIndex >= 0 ? ratingsSection.slice(domainIndex, domainIndex + 300) : "";
    return { dominio: domain, classificacao: ratingValues.find((rating) => normalizeText(nearby).includes(normalizeText(rating))) || "Não indicada" };
  });
  return {
    introducao: audience === "alunos" ? "Este documento apresenta, de forma simples, o que a avaliação externa identificou sobre a escola." : "Este documento apresenta, em linguagem acessível, os principais resultados da avaliação externa da escola.",
    pontosFortes: points(strengthsRaw),
    areasMelhoria: points(improvementsRaw, true),
    projetosInteressantes: projects.length ? projects : ["Não foram identificados projetos específicos no texto extraído do relatório."],
    papelFamilias: familyRole.length ? familyRole : audience === "familias" ? ["Não foram identificadas referências específicas ao papel das famílias no texto extraído do relatório."] : [],
    classificacoes: classifications,
  };
}

async function createQuestionnaireChart(group: string, title: string, items: any[], audience: SimplifiedAudience, suffix: string, orientation: "vertical" | "horizontal"): Promise<SimplifiedGraph> {
  const canvas = document.createElement("canvas");
  canvas.width = 1600;
  canvas.height = orientation === "vertical" ? 940 : Math.max(720, 250 + items.length * 135);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("O navegador não conseguiu criar os gráficos.");
  const accent = audience === "alunos" ? "#80c342" : "#d41445";
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = "#2b2b2b";
  context.font = "700 32px Arial";
  context.fillText(group, 60, 55);
  context.fillStyle = "#35a8ae";
  context.font = "700 25px Arial";
  context.fillText(title, 60, 100);
  context.font = "20px Arial";
  if (orientation === "vertical") {
    const chartTop = 170;
    const chartBottom = 650;
    const chartLeft = 95;
    const chartRight = 1510;
    const chartHeight = chartBottom - chartTop;
    context.strokeStyle = "#b8c7c3";
    context.lineWidth = 2;
    context.beginPath();
    context.moveTo(chartLeft, chartBottom);
    context.lineTo(chartRight, chartBottom);
    context.stroke();
    [0, 25, 50, 75, 100].forEach((tick) => {
      const y = chartBottom - chartHeight * tick / 100;
      context.strokeStyle = "#e6ecea";
      context.beginPath();
      context.moveTo(chartLeft, y);
      context.lineTo(chartRight, y);
      context.stroke();
      context.fillStyle = "#555555";
      context.font = "18px Arial";
      context.fillText(`${tick}%`, 35, y + 6);
    });
    const slot = (chartRight - chartLeft) / Math.max(1, items.length);
    const barWidth = Math.min(150, slot * 0.48);
    items.forEach((item, index) => {
      const total = Math.max(0, Math.min(100, Number(item.total) || 0));
      const height = chartHeight * total / 100;
      const x = chartLeft + slot * index + (slot - barWidth) / 2;
      context.fillStyle = accent;
      context.fillRect(x, chartBottom - height, barWidth, height);
      context.fillStyle = "#222222";
      context.font = "700 21px Arial";
      const value = `${total.toLocaleString("pt-PT", { maximumFractionDigits: 1 })}%`;
      context.fillText(value, x + (barWidth - context.measureText(value).width) / 2, chartBottom - height - 12);
      context.font = "18px Arial";
      const label = `${item.numero ? `${item.numero}. ` : ""}${item.item || "Item sem designação"}`;
      const words = label.split(/\s+/);
      const lines: string[] = [];
      let line = "";
      words.forEach((word) => {
        const candidate = line ? `${line} ${word}` : word;
        if (context.measureText(candidate).width > slot - 18 && line) { lines.push(line); line = word; }
        else line = candidate;
      });
      if (line) lines.push(line);
      lines.slice(0, 5).forEach((value, lineIndex) => context.fillText(value, x + barWidth / 2 - context.measureText(value).width / 2, chartBottom + 32 + lineIndex * 23));
    });
  } else items.forEach((item, index) => {
    const y = 185 + index * 135;
    const words = `${item.numero ? `${item.numero}. ` : ""}${item.item || "Item sem designação"}`.split(/\s+/);
    const lines: string[] = [];
    let line = "";
    words.forEach((word) => {
      const candidate = line ? `${line} ${word}` : word;
      if (context.measureText(candidate).width > 790 && line) { lines.push(line); line = word; }
      else line = candidate;
    });
    if (line) lines.push(line);
    context.fillStyle = "#333333";
    lines.slice(0, 4).forEach((value, lineIndex) => context.fillText(value, 60, y + lineIndex * 25));
    const total = Math.max(0, Math.min(100, Number(item.total) || 0));
    const barLeft = 930;
    const barWidth = 540;
    context.fillStyle = "#eef1f0";
    context.fillRect(barLeft, y - 20, barWidth, 34);
    context.fillStyle = accent;
    context.fillRect(barLeft, y - 20, barWidth * total / 100, 34);
    context.fillStyle = "#222222";
    context.font = "700 20px Arial";
    context.fillText(`${total.toLocaleString("pt-PT", { maximumFractionDigits: 1 })}%`, barLeft + barWidth + 18, y + 5);
    context.font = "20px Arial";
  });
  const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((value) => value ? resolve(value) : reject(new Error("Não foi possível finalizar o gráfico.")), "image/png"));
  const safeGroup = group.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-+|-+$/g, "").toLowerCase();
  const file = new File([blob], `${audience}-${safeGroup}-${suffix}.png`, { type: "image/png" });
  return { id: `${audience}-${safeGroup}-${suffix}-${crypto.randomUUID()}`, name: `${group} — ${title}`, file, preview: URL.createObjectURL(file), width: canvas.width, height: canvas.height, audience };
}

async function createAutomaticQuestionnaireCharts(analysis: any, audience: SimplifiedAudience) {
  const allowed = audience === "alunos" ? new Set(["Q1", "Q2"]) : new Set(["Q5", "Q6"]);
  const groupCode = (value: string) => normalizeText(value).toUpperCase().match(/\bQ\s*([1-6])\b/)?.[1] ? `Q${normalizeText(value).toUpperCase().match(/\bQ\s*([1-6])\b/)?.[1]}` : "";
  const groups = (Array.isArray(analysis?.grupos) ? analysis.grupos : []).filter((group: any) => allowed.has(groupCode(String(group?.grupo || ""))));
  const charts: SimplifiedGraph[] = [];
  for (const group of groups) {
    if (Array.isArray(group.maiorConcordancia) && group.maiorConcordancia.length) charts.push(await createQuestionnaireChart(group.grupo, "Itens de maior concordância", group.maiorConcordancia, audience, "maior-concordancia", "vertical"));
    if (Array.isArray(group.menorConcordancia) && group.menorConcordancia.length) charts.push(await createQuestionnaireChart(group.grupo, "Itens de menor concordância", group.menorConcordancia, audience, "menor-concordancia", "horizontal"));
  }
  return charts;
}

export default function Home() {
  const [teamBriefStatus, setTeamBriefStatus] = useState("");
  const [teamBriefBusy, setTeamBriefBusy] = useState(false);
  const [view, setView] = useState<View>("visao");
  const [schoolName, setSchoolName] = useState("Agrupamento do Vale");
  const [evidence, setEvidence] = useState<Evidence[]>(initialEvidence);
  const [documentCandidates, setDocumentCandidates] = useState<CandidateEvidence[]>([]);
  const [selectedCandidates, setSelectedCandidates] = useState<number[]>([]);
  const [statisticalRecords, setStatisticalRecords] = useState<StatisticalRecord[]>([]);
  const [selectedStatisticalIds, setSelectedStatisticalIds] = useState<number[]>([]);
  const [statisticalTreatments, setStatisticalTreatments] = useState<StatisticalTreatment[]>([]);
  const [selectedTreatmentIds, setSelectedTreatmentIds] = useState<string[]>([]);
  const [statisticalUrl, setStatisticalUrl] = useState("");
  const [statisticalStatus, setStatisticalStatus] = useState("");
  const [statisticalWorkspace, setStatisticalWorkspace] = useState<"infoescolas" | "general">("infoescolas");
  const [questionnaireComments, setQuestionnaireComments] = useState<QuestionnaireComment[]>([]);
  const [commentGroup, setCommentGroup] = useState<QuestionnaireComment["group"]>("Alunos");
  const [commentSource, setCommentSource] = useState("Relato escrito");
  const [commentText, setCommentText] = useState("");
  const [questionnaireReport, setQuestionnaireReport] = useState("");
  const [interviews, setInterviews] = useState<Interview[]>(initialInterviews);
  const [files, setFiles] = useState<string[]>(["Projeto educativo — demonstração.pdf", "Relatório de autoavaliação — demonstração.docx", "Resultados académicos — demonstração.xlsx"]);
  const [fileAnalysis, setFileAnalysis] = useState<Record<string, FileAnalysis>>({});
  const [privacyReviews, setPrivacyReviews] = useState<PrivacyReview[]>([]);
  const [privacyConfirmed, setPrivacyConfirmed] = useState<string[]>([]);
  const [preparedDocuments, setPreparedDocuments] = useState<PreparedDocument[]>([]);
  const [filterDomain, setFilterDomain] = useState("Todos");
  const [filterStatus, setFilterStatus] = useState("Todos");
  const [interviewPanel, setInterviewPanel] = useState("Conselho Geral");
  const [interviewAgendaId, setInterviewAgendaId] = useState<InterviewAgenda["id"]>("2A");
  const [interviewPanelSearch, setInterviewPanelSearch] = useState("");
  const [interviewField, setInterviewField] = useState(fields[0].id);
  const [interviewText, setInterviewText] = useState("");
  const [interviewCandidates, setInterviewCandidates] = useState<InterviewCandidate[]>([]);
  const [interviewQuestionDrafts, setInterviewQuestionDrafts] = useState<InterviewQuestionDraft[]>([]);
  const [interviewQuestionsStatus, setInterviewQuestionsStatus] = useState("");
  const [interviewQuestionsGenerating, setInterviewQuestionsGenerating] = useState(false);
  const [selectedInterviewCandidates, setSelectedInterviewCandidates] = useState<number[]>([]);
  const [interviewAnalysisStatus, setInterviewAnalysisStatus] = useState("");
  const [interviewAnalyzing, setInterviewAnalyzing] = useState(false);
  const [report, setReport] = useState("");
  const [reportCoverage, setReportCoverage] = useState<{
    school: string; text: string; input: string; viaNarratives: number; excerpts: number | null;
  } | null>(null);
  const [homologated, setHomologated] = useState<HomologatedReport | null>(null);
  const homologatedInput = useRef<HTMLInputElement>(null);
  const [homologatedPreview, setHomologatedPreview] = useState<{ schoolCode: string; document: HomologatedReport } | null>(null);
  const [homologating, setHomologating] = useState(false);
  const [homologatedReadFailed, setHomologatedReadFailed] = useState(false);
  const reportLocked = Boolean(homologated || homologatedPreview || homologating || homologatedReadFailed);
  function applyHomologated(value: HomologatedReport | null) {
    setHomologated(value);
    if (!value) return;
    setReport(value.report);
    setNarratives(value.narratives);
    setConclusions(value.conclusions);
    setFieldRevisions({});
    setChangesPending(false);
  }
  const [fieldRevisions, setFieldRevisions] = useState<FieldRevisions>({});
  const [alignment, setAlignment] = useState<Alignment>({});
  const [alignmentDomain, setAlignmentDomain] = useState("");
  const [includeAcceptedAiFields, setIncludeAcceptedAiFields] = useState(false);
  const [exportMetadata, setExportMetadata] = useState<Record<string, string>>({});
  const [metadataSchool, setMetadataSchool] = useState("");
  function updateReportMetadata(key: string, value: string) {
    setMetadataSchool(overviewSchoolCode);
    setExportMetadata({ ...reportMetadata, [key]: value });
  }
  const [narratives, setNarratives] = useState<Record<string, string>>({});
  const [triangulationRevisions, setTriangulationRevisions] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState(false);
  const [lastUpdated, setLastUpdated] = useState("");
  const [changesPending, setChangesPending] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [showResetConfirm, setShowResetConfirm] = useState(false);
  const [exportStatus, setExportStatus] = useState("");
  const [aiTriangulatingField, setAiTriangulatingField] = useState("");
  const [aiTriangulatingAll, setAiTriangulatingAll] = useState(false);
  const [aiTriangulationStatus, setAiTriangulationStatus] = useState("");
  const [aiReportWriting, setAiReportWriting] = useState(false);
  const [backupStatus, setBackupStatus] = useState("");
  const [conclusions, setConclusions] = useState<DomainConclusion[]>([]);
  const [aiConclusionsWriting, setAiConclusionsWriting] = useState(false);
  const [conclusionsStatus, setConclusionsStatus] = useState("");
  const [indicatorApplicability, setIndicatorApplicability] = useState<Record<string, IndicatorApplicability>>({});
  const [indicatorFieldId, setIndicatorFieldId] = useState("all");
  const [indicatorSuggestions, setIndicatorSuggestions] = useState<IndicatorSuggestion[]>([]);
  const [indicatorDrafts, setIndicatorDrafts] = useState<Record<number, string[]>>({});
  const [indicatorSuggestionStatus, setIndicatorSuggestionStatus] = useState("");
  const [aiSuggestingIndicators, setAiSuggestingIndicators] = useState(false);
  const [simplifiedAudience, setSimplifiedAudience] = useState<SimplifiedAudience>("alunos");
  const [validatedReportName, setValidatedReportName] = useState("");
  const [validatedReportText, setValidatedReportText] = useState("");
  const [validatedReportConfirmed, setValidatedReportConfirmed] = useState(false);
  const [validatedReportStructure, setValidatedReportStructure] = useState<ValidatedReportStructure | null>(null);
  const [validatedReportCover, setValidatedReportCover] = useState<{ file: File; width: number; height: number } | null>(null);
  const [validatedReportCoverPreview, setValidatedReportCoverPreview] = useState("");
  const [simplifiedGraphs, setSimplifiedGraphs] = useState<SimplifiedGraph[]>([]);
  const [simplifiedQuestionnaireFiles, setSimplifiedQuestionnaireFiles] = useState<string[]>([]);
  const [simplifiedQuestionnaireText, setSimplifiedQuestionnaireText] = useState("");
  const [simplifiedQuestionnaireAnalysis, setSimplifiedQuestionnaireAnalysis] = useState<any>({ grupos: [] });
  const [simplifiedReports, setSimplifiedReports] = useState<Partial<Record<SimplifiedAudience, SimplifiedReportContent>>>({});
  const [simplifiedStatus, setSimplifiedStatus] = useState("");
  const [simplifiedWorking, setSimplifiedWorking] = useState(false);
  const [storageHydrated, setStorageHydrated] = useState(false);
  const [schoolCatalog, setSchoolCatalog] = useState<CatalogSchool[]>([]);
  const [overviewSchoolCode, setOverviewSchoolCode] = useState("");
  const aiReportContext = useRef({ overviewSchoolCode, report, conclusions });
  useEffect(() => {
    aiReportContext.current = { overviewSchoolCode, report, conclusions };
  }, [overviewSchoolCode, report, conclusions]);
  useEffect(() => {
    setIncludeAcceptedAiFields(false);
  }, [overviewSchoolCode, report]);
  const reportMetadata = metadataSchool === overviewSchoolCode ? exportMetadata : {};
  const [simplifiedSchoolCode, setSimplifiedSchoolCode] = useState("");
  const [schoolSwitching, setSchoolSwitching] = useState(false);
  const overviewSchool = useMemo(() => schoolCatalog.find((item) => item.code === overviewSchoolCode) || null, [schoolCatalog, overviewSchoolCode]);
  const simplifiedSchool = useMemo(() => schoolCatalog.find((item) => item.code === simplifiedSchoolCode) || null, [schoolCatalog, simplifiedSchoolCode]);

  useEffect(() => {
    let active = true;
    fetch("/catalogo-escolas.json").then((response) => {
      if (!response.ok) throw new Error("Catálogo indisponível.");
      return response.json();
    }).then((items) => { if (active && Array.isArray(items)) setSchoolCatalog(items); })
      .catch(() => { if (active) setBackupStatus("Não foi possível carregar o catálogo de escolas."); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    const stored = window.localStorage.getItem(MAIN_STORAGE_KEY);
    if (!stored) {
      setStorageHydrated(true);
      return;
    }
    let active = true;
    const timer = window.setTimeout(async () => {
      try {
        const data = JSON.parse(stored);
        if (typeof data.overviewSchoolCode === "string") setOverviewSchoolCode(data.overviewSchoolCode);
        const generatedContentIsCurrent = data.analysisEngineVersion === ANALYSIS_ENGINE_VERSION;
        if (Array.isArray(data.evidence)) {
          const analysedSources = Object.keys(data.fileAnalysis ?? {});
          const legacyCandidates = data.documentCandidates ? [] : data.evidence.filter((item: Evidence) => analysedSources.includes(item.source) && item.sourceType === "Documental" && !item.validated && item.status === "Por triangular");
          setEvidence(data.evidence.filter((item: Evidence) => !legacyCandidates.some((candidate: Evidence) => candidate.id === item.id)));
          if (Array.isArray(data.documentCandidates)) setDocumentCandidates(data.documentCandidates.map((item: CandidateEvidence) => ({ ...item, matchedTerms: item.matchedTerms ?? [], analysis: item.analysis ?? "" })));
          else if (legacyCandidates.length) setDocumentCandidates(legacyCandidates.map((item: Evidence) => ({ ...item, matchedTerms: [], analysis: "" })));
        }
        if (Array.isArray(data.interviews)) setInterviews(data.interviews);
        if (Array.isArray(data.interviewCandidates)) setInterviewCandidates(data.interviewCandidates);
        if (Array.isArray(data.interviewQuestionDrafts)) setInterviewQuestionDrafts(data.interviewQuestionDrafts);
        const restoredStatisticalRecords = Array.isArray(data.statisticalRecords) ? deduplicateStatisticalRecords(data.statisticalRecords) : [];
        setStatisticalRecords(restoredStatisticalRecords);
        if (Array.isArray(data.statisticalTreatments)) setStatisticalTreatments(deduplicateStatisticalTreatments(data.statisticalTreatments.filter((item: StatisticalTreatment) => Array.isArray(item.points) && Array.isArray(item.strengths) && Array.isArray(item.improvements)), restoredStatisticalRecords));
        if (Array.isArray(data.questionnaireComments)) setQuestionnaireComments(data.questionnaireComments);
        if (typeof data.questionnaireReport === "string") setQuestionnaireReport(data.questionnaireReport);
        if (data.simplifiedReportVersion === SIMPLIFIED_REPORT_VERSION && data.simplifiedReports && typeof data.simplifiedReports === "object") setSimplifiedReports(data.simplifiedReports);
        else setSimplifiedReports({});
        if (typeof data.validatedReportName === "string") setValidatedReportName(data.validatedReportName);
        if (typeof data.validatedReportText === "string") setValidatedReportText(data.validatedReportText);
        if (typeof data.validatedReportConfirmed === "boolean") setValidatedReportConfirmed(data.validatedReportConfirmed);
        if (data.validatedReportStructure && typeof data.validatedReportStructure === "object") setValidatedReportStructure(data.validatedReportStructure);
        if (data.simplifiedQuestionnaireAnalysis && typeof data.simplifiedQuestionnaireAnalysis === "object") setSimplifiedQuestionnaireAnalysis(data.simplifiedQuestionnaireAnalysis);
        if (Array.isArray(data.files)) setFiles(data.files);
        if (data.fileAnalysis && typeof data.fileAnalysis === "object") setFileAnalysis(data.fileAnalysis);
        if (generatedContentIsCurrent) {
          if (typeof data.report === "string") setReport(data.report);
          setFieldRevisions(readFieldRevisions(data.fieldRevisions));
          setAlignment(readAlignment(data.reportAlignment));
          if (data.narratives && typeof data.narratives === "object") setNarratives(data.narratives);
          if (data.triangulationRevisions && typeof data.triangulationRevisions === "object") setTriangulationRevisions(data.triangulationRevisions);
          if (Array.isArray(data.conclusions)) setConclusions(data.conclusions);
        } else {
          setReport("");
          setFieldRevisions({});
          setAlignment({});
          setNarratives({});
          setTriangulationRevisions({});
          setConclusions([]);
          setChangesPending(true);
          setBackupStatus(`Motor de análise atualizado para ${APP_BUILD.replace(/^.*-/, "")}. As evidências foram preservadas; refaça a triangulação, o relatório e as menções.`);
          window.localStorage.setItem(MAIN_STORAGE_KEY, JSON.stringify({ ...data, analysisEngineVersion: ANALYSIS_ENGINE_VERSION, simplifiedReportVersion: SIMPLIFIED_REPORT_VERSION, simplifiedReports: {}, report: "", narratives: {}, triangulationRevisions: {}, conclusions: [] }));
        }
        if (data.indicatorApplicability && typeof data.indicatorApplicability === "object") setIndicatorApplicability(data.indicatorApplicability);
        if (typeof data.lastUpdated === "string") setLastUpdated(data.lastUpdated);
        if (typeof data.schoolName === "string") setSchoolName(data.schoolName);
        if (typeof data.interviewText === "string") setInterviewText(data.interviewText);
        if (generatedContentIsCurrent && typeof data.changesPending === "boolean") setChangesPending(data.changesPending);
        if (Array.isArray(data.privacyReviews)) setPrivacyReviews(data.privacyReviews);
        if (Array.isArray(data.privacyConfirmed)) setPrivacyConfirmed(data.privacyConfirmed);
        if (Array.isArray(data.preparedDocuments)) setPreparedDocuments(data.preparedDocuments);
        if (typeof data.overviewSchoolCode === "string" && data.overviewSchoolCode) {
          try {
            const final = await readSchoolWorkspace<HomologatedReport>("homologated", data.overviewSchoolCode);
            if (active) applyHomologated(final ?? null);
          } catch {
            if (active) {
              setHomologatedReadFailed(true);
              setBackupStatus("Não foi possível verificar se o relatório está homologado. A edição foi bloqueada; reabra a escola ou recarregue a página.");
            }
          }
        }
      } catch {
        setBackupStatus("Não foi possível restaurar automaticamente os dados guardados. O original foi preservado; exporte uma cópia antes de continuar.");
      } finally {
        if (active) setStorageHydrated(true);
      }
    }, 0);
    return () => { active = false; window.clearTimeout(timer); };
  }, []);

  const visibleEvidence = useMemo(() => evidence.filter((record) => {
    const field = getField(record.fieldId);
    return (filterDomain === "Todos" || field.domain === filterDomain) && (filterStatus === "Todos" || record.status === filterStatus);
  }), [evidence, filterDomain, filterStatus]);

  const coveredFields = new Set(evidence.filter((record) => record.validated).map((record) => record.fieldId)).size;
  const validatedCount = evidence.filter((record) => record.validated).length;
  const pendingEvidenceCount = evidence.filter((record) => !record.validated).length;
  const pendingBreakdown = {
    privacy: privacyReviews.length,
    documents: documentCandidates.length,
    interviews: interviewCandidates.length,
    evidence: pendingEvidenceCount,
  };
  const pendingCount = Object.values(pendingBreakdown).reduce((total, count) => total + count, 0);
  const applicableIndicatorIds = fields.flatMap((field) => (indicatorLabels[field.id] ?? []).map((_, index) => indicatorId(field.id, index)))
    .filter((id) => indicatorApplicability[id] !== "Não aplicável");
  const coveredIndicatorIds = new Set(evidence.filter((record) => record.validated)
    .flatMap((record) => record.indicatorIds ?? []).filter((id) => applicableIndicatorIds.includes(id)));
  const indicatorCoverage = applicableIndicatorIds.length ? (coveredIndicatorIds.size / applicableIndicatorIds.length) * 100 : 0;
  const sourceTypeCount = new Set(evidence.filter((record) => record.validated).map((record) => record.sourceType)).size;
  const allCandidatesSelected = documentCandidates.length > 0 && documentCandidates.every((candidate) => selectedCandidates.includes(candidate.id));
  const orderedStatisticalRecords = useMemo(() => [...statisticalRecords].sort(compareStatisticalRecords), [statisticalRecords]);
  const workspaceStatisticalRecords = useMemo(() => orderedStatisticalRecords.filter((record) => (record.dataset || "general") === statisticalWorkspace), [orderedStatisticalRecords, statisticalWorkspace]);
  const allStatisticalSelected = workspaceStatisticalRecords.length > 0 && workspaceStatisticalRecords.every((record) => selectedStatisticalIds.includes(record.id));
  const promotableTreatments = statisticalTreatments.filter((treatment) => treatment.evidenceUse !== "context-only");
  const orderedStatisticalTreatments = useMemo(() => {
    const recordsById = new Map(statisticalRecords.map((record) => [record.id, record]));
    return [...statisticalTreatments].sort((a, b) => {
      const aRecord = a.recordIds.map((id) => recordsById.get(id)).filter((record): record is StatisticalRecord => Boolean(record)).sort(compareStatisticalRecords)[0];
      const bRecord = b.recordIds.map((id) => recordsById.get(id)).filter((record): record is StatisticalRecord => Boolean(record)).sort(compareStatisticalRecords)[0];
      const rank = (aRecord ? statisticalScopeRank(aRecord) : 100) - (bRecord ? statisticalScopeRank(bRecord) : 100);
      return rank || a.indicator.localeCompare(b.indicator, "pt-PT", { numeric: true, sensitivity: "base" });
    });
  }, [statisticalRecords, statisticalTreatments]);
  const recordDatasetById = useMemo(() => new Map(statisticalRecords.map((record) => [record.id, record.dataset || "general"])), [statisticalRecords]);
  const workspaceStatisticalTreatments = useMemo(() => orderedStatisticalTreatments.filter((treatment) => treatment.recordIds.some((id) => recordDatasetById.get(id) === statisticalWorkspace)), [orderedStatisticalTreatments, recordDatasetById, statisticalWorkspace]);
  const workspacePromotableTreatments = workspaceStatisticalTreatments.filter((treatment) => treatment.evidenceUse !== "context-only");
  const workspaceSelectedTreatmentCount = workspacePromotableTreatments.filter((treatment) => selectedTreatmentIds.includes(treatment.id)).length;
  const allTreatmentsSelected = workspacePromotableTreatments.length > 0 && workspacePromotableTreatments.every((treatment) => selectedTreatmentIds.includes(treatment.id));
  const quantitativeEvidence = evidence.filter((record) => record.sourceType === "Quantitativa" && record.statisticalTreatmentId);
  const validatedEvidenceCount = evidence.filter((record) => record.validated).length;
  const triangulationBatchCount = Math.max(1, Math.ceil(validatedEvidenceCount / 180));

  const overviewSnapshot = () => ({ analysisEngineVersion: ANALYSIS_ENGINE_VERSION, overviewSchoolCode, schoolName, evidence, documentCandidates, statisticalRecords, statisticalTreatments, questionnaireComments, questionnaireReport, interviews, interviewCandidates, interviewQuestionDrafts, files, fileAnalysis, narratives, triangulationRevisions, report, fieldRevisions: report ? fieldRevisions : {}, reportAlignment: report ? alignment : {}, conclusions, indicatorApplicability, lastUpdated, privacyReviews, privacyConfirmed, preparedDocuments, interviewText, changesPending });
  const legacyReportSnapshot = () => {
    if (simplifiedSchoolCode) {
      const old = JSON.parse(localStorage.getItem(MAIN_STORAGE_KEY) || "{}");
      const { simplifiedReportVersion, simplifiedReports, validatedReportName, validatedReportText, validatedReportConfirmed, validatedReportStructure, simplifiedQuestionnaireAnalysis } = old;
      return { simplifiedReportVersion, simplifiedReports, validatedReportName, validatedReportText, validatedReportConfirmed, validatedReportStructure, simplifiedQuestionnaireAnalysis };
    }
    return { simplifiedReportVersion: SIMPLIFIED_REPORT_VERSION, simplifiedReports, validatedReportName, validatedReportText, validatedReportConfirmed, validatedReportStructure, simplifiedQuestionnaireAnalysis };
  };
  const simplifiedSnapshot = () => ({ simplifiedReportVersion: SIMPLIFIED_REPORT_VERSION, simplifiedReports, validatedReportName, validatedReportText, validatedReportConfirmed, validatedReportStructure, validatedReportCover, simplifiedQuestionnaireAnalysis, simplifiedQuestionnaireFiles, simplifiedQuestionnaireText, simplifiedGraphs: simplifiedGraphs.map(({ preview: _preview, ...graph }) => graph) });
  useEffect(() => {
    if (!storageHydrated || !overviewSchoolCode || !report.trim()) return;
    const snapshot = overviewSnapshot();
    try {
      localStorage.setItem(MAIN_STORAGE_KEY, JSON.stringify({ ...legacyReportSnapshot(), ...snapshot }));
    } catch { setBackupStatus("Não foi possível atualizar a cópia do processo aberto neste navegador."); }
    void writeSchoolWorkspace("overview", overviewSchoolCode, snapshot)
      .catch(() => setBackupStatus("Não foi possível guardar o relatório por escola. Use «Guardar esta escola» para tentar novamente."));
    // Gravar quando o relatório muda, sem gravar a cada alteração noutros campos.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storageHydrated, overviewSchoolCode, report, fieldRevisions, alignment]);
  useEffect(() => {
    if (!storageHydrated || !simplifiedSchoolCode || (!simplifiedReports.alunos && !simplifiedReports.familias)) return;
    void writeSchoolWorkspace("simplified", simplifiedSchoolCode, simplifiedSnapshot())
      .catch(() => setSimplifiedStatus("Não foi possível guardar os relatórios por escola. Use «Guardar esta escola» para tentar novamente."));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storageHydrated, simplifiedSchoolCode, simplifiedReports]);
  const overviewBusy = Boolean(homologating || updating || aiTriangulatingField || aiTriangulatingAll || aiReportWriting || aiConclusionsWriting || interviewAnalyzing || interviewQuestionsGenerating || aiSuggestingIndicators || preparedDocuments.some((document) => document.status === "A analisar"));

  function applyOverview(data: Partial<ReturnType<typeof overviewSnapshot>>, school: CatalogSchool) {
    setOverviewSchoolCode(school.code);
    setSchoolName(school.name);
    setEvidence(data.evidence ?? []);
    setDocumentCandidates(data.documentCandidates ?? []);
    setStatisticalRecords(data.statisticalRecords ?? []);
    setStatisticalTreatments(data.statisticalTreatments ?? []);
    setQuestionnaireComments(data.questionnaireComments ?? []);
    setQuestionnaireReport(data.questionnaireReport ?? "");
    setInterviews(data.interviews ?? []);
    setInterviewCandidates(data.interviewCandidates ?? []);
    setInterviewQuestionDrafts(data.interviewQuestionDrafts ?? []);
    setInterviewText(data.interviewText ?? "");
    setFiles(data.files ?? []);
    setFileAnalysis(data.fileAnalysis ?? {});
    setPrivacyReviews(data.privacyReviews ?? []);
    setPrivacyConfirmed(data.privacyConfirmed ?? []);
    setPreparedDocuments(data.preparedDocuments ?? []);
    setReport(data.report ?? "");
    setFieldRevisions(readFieldRevisions(data.fieldRevisions));
    setAlignment(readAlignment(data.reportAlignment));
    setAlignmentDomain("");
    setNarratives(data.narratives ?? {});
    setTriangulationRevisions(data.triangulationRevisions ?? {});
    setConclusions(data.conclusions ?? []);
    setIndicatorApplicability(data.indicatorApplicability ?? {});
    setLastUpdated(data.lastUpdated ?? "");
    setChangesPending(data.changesPending ?? false);
    setSelectedCandidates([]);
    setSelectedStatisticalIds([]);
    setSelectedTreatmentIds([]);
    setSelectedInterviewCandidates([]);
    setIndicatorSuggestions([]);
    setIndicatorDrafts({});
    setFilterDomain("Todos");
    setFilterStatus("Todos");
  }

  async function openOverviewSchool(school: CatalogSchool, link = false) {
    if (!storageHydrated || schoolSwitching || overviewBusy || (school.code === overviewSchoolCode && !homologatedReadFailed)) return;
    setSchoolSwitching(true);
    try {
      const existing = await readSchoolWorkspace<ReturnType<typeof overviewSnapshot>>("overview", school.code);
      const final = await readSchoolWorkspace<HomologatedReport>("homologated", school.code);
      if (link && existing) throw new Error("Já existe trabalho guardado neste código. Abra a escola sem substituir o que está guardado.");
      const current = overviewSnapshot();
      const sameName = schoolNameMatches(schoolName, school);
      const associate = !overviewSchoolCode && !existing && (link || sameName);
      if (associate && !window.confirm(`Associar o trabalho atual de «${schoolName}» a «${school.name}» (${school.code})?`)) return;
      const demoOnly = schoolName === "Agrupamento do Vale" && !changesPending && !localStorage.getItem(MAIN_STORAGE_KEY);
      if (!overviewSchoolCode && !associate && !demoOnly && (files.length || evidence.length || report || interviewText || interviews.length || statisticalRecords.length || documentCandidates.length)) {
        throw new Error("Associe primeiro o processo atualmente aberto à escola correta ou exporte uma cópia e use «Novo processo» antes de mudar de escola.");
      }
      const next = { ...(associate ? current : existing ?? {}), overviewSchoolCode: school.code, schoolName: school.name, analysisEngineVersion: ANALYSIS_ENGINE_VERSION };
      if (overviewSchoolCode) await writeSchoolWorkspace("overview", overviewSchoolCode, current);
      await writeSchoolWorkspace("overview", school.code, next);
      localStorage.setItem(MAIN_STORAGE_KEY, JSON.stringify({ ...legacyReportSnapshot(), ...next }));
      applyOverview(next, school);
      setHomologatedPreview(null);
      setHomologatedReadFailed(false);
      applyHomologated(final ?? null);
      setBackupStatus(`Processo aberto: ${school.name}.`);
    } catch (error) {
      setBackupStatus(error instanceof Error ? error.message : "Não foi possível abrir a escola. O processo aberto foi mantido.");
    } finally { setSchoolSwitching(false); }
  }

  function applySimplified(data: Partial<ReturnType<typeof simplifiedSnapshot>>, school: CatalogSchool) {
    setSimplifiedSchoolCode(school.code);
    setValidatedReportName(data.validatedReportName ?? "");
    setValidatedReportText(data.validatedReportText ?? "");
    setValidatedReportConfirmed(data.validatedReportConfirmed ?? false);
    const structure = data.validatedReportStructure;
    setValidatedReportStructure(structure?.metadata ? { ...structure, metadata: { ...structure.metadata, school: school.name } } : structure ?? null);
    if (validatedReportCoverPreview) URL.revokeObjectURL(validatedReportCoverPreview);
    setValidatedReportCover(data.validatedReportCover ?? null);
    setValidatedReportCoverPreview(data.validatedReportCover ? URL.createObjectURL(data.validatedReportCover.file) : "");
    simplifiedGraphs.forEach((graph) => URL.revokeObjectURL(graph.preview));
    setSimplifiedGraphs((data.simplifiedGraphs ?? []).map((graph) => ({ ...graph, preview: URL.createObjectURL(graph.file) })));
    setSimplifiedQuestionnaireFiles(data.simplifiedQuestionnaireFiles ?? []);
    setSimplifiedQuestionnaireText(data.simplifiedQuestionnaireText ?? "");
    setSimplifiedQuestionnaireAnalysis(data.simplifiedQuestionnaireAnalysis ?? { grupos: [] });
    setSimplifiedReports(data.simplifiedReportVersion === SIMPLIFIED_REPORT_VERSION ? data.simplifiedReports ?? {} : {});
  }

  async function openSimplifiedSchool(school: CatalogSchool, link = false) {
    if (!storageHydrated || schoolSwitching || simplifiedWorking || school.code === simplifiedSchoolCode) return;
    setSchoolSwitching(true);
    try {
      const existing = await readSchoolWorkspace<ReturnType<typeof simplifiedSnapshot>>("simplified", school.code);
      if (link && existing) throw new Error("Já existem relatórios guardados neste código. Abra a escola sem os substituir.");
      const current = simplifiedSnapshot();
      const name = validatedReportStructure?.metadata?.school || extractReportSchool(validatedReportText);
      const associate = !simplifiedSchoolCode && !existing && (link || schoolNameMatches(name, school));
      if (associate && name && !schoolNameMatches(name, school) && schoolCatalog.some((item) => schoolNameMatches(name, item))) throw new Error(`O relatório carregado identifica «${name}». Escolha a escola correspondente.`);
      if (associate && !window.confirm(`Associar os ficheiros já carregados${name ? ` de «${name}»` : ""} a «${school.name}» (${school.code})?`)) return;
      if (!simplifiedSchoolCode && !associate && (validatedReportName || simplifiedQuestionnaireText || simplifiedGraphs.length || Object.keys(simplifiedReports).length)) {
        throw new Error("Associe primeiro os relatórios e ficheiros atualmente abertos à escola correspondente.");
      }
      if (simplifiedSchoolCode) await writeSchoolWorkspace("simplified", simplifiedSchoolCode, current);
      const next = associate ? current : existing ?? {};
      await writeSchoolWorkspace("simplified", school.code, next);
      if (associate && localStorage.getItem(MAIN_STORAGE_KEY)) {
        const old = JSON.parse(localStorage.getItem(MAIN_STORAGE_KEY) || "{}");
        for (const key of ["simplifiedReports", "validatedReportName", "validatedReportText", "validatedReportConfirmed", "validatedReportStructure", "simplifiedQuestionnaireAnalysis"]) delete old[key];
        localStorage.setItem(MAIN_STORAGE_KEY, JSON.stringify(old));
      }
      applySimplified(next, school);
      setSimplifiedStatus(`Escola aberta neste menu: ${school.name}.`);
    } catch (error) {
      setSimplifiedStatus(error instanceof Error ? error.message : "Não foi possível abrir a escola. O trabalho aberto foi mantido.");
    } finally { setSchoolSwitching(false); }
  }

  async function saveSimplifiedSchool() {
    if (!simplifiedSchoolCode || schoolSwitching || simplifiedWorking) return;
    setSchoolSwitching(true);
    try {
      await writeSchoolWorkspace("simplified", simplifiedSchoolCode, simplifiedSnapshot());
      setSimplifiedStatus("Relatórios e ficheiros de trabalho guardados neste navegador.");
    } catch { setSimplifiedStatus("Não foi possível guardar os relatórios neste navegador."); }
    finally { setSchoolSwitching(false); }
  }

  async function saveLocal() {
    if (!storageHydrated) {
      setBackupStatus("A gravação foi bloqueada enquanto os dados anteriores estão a ser restaurados.");
      return;
    }
    try {
      await createAutomaticRecoveryPoint("Antes de guardar manualmente");
      const snapshot = overviewSnapshot();
      if (overviewSchoolCode) await writeSchoolWorkspace("overview", overviewSchoolCode, snapshot);
      window.localStorage.setItem(MAIN_STORAGE_KEY, JSON.stringify({ ...legacyReportSnapshot(), ...snapshot }));
      setSaved(true);
      window.setTimeout(() => setSaved(false), 1800);
    } catch {
      setBackupStatus("Não foi possível guardar com segurança. O estado anterior foi preservado.");
    }
  }

  function exportBackup() {
    const payload = { ...overviewSnapshot(), ...legacyReportSnapshot() };
    const backup = {
      format: "plataforma-aee-backup",
      version: 1,
      exportedAt: new Date().toISOString(),
      payload,
    };
    const safeName = (schoolName || "processo-aee").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").toLowerCase() || "processo-aee";
    const date = new Date().toISOString().slice(0, 10);
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${safeName}-copia-seguranca-${date}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    setBackupStatus("Cópia de segurança exportada.");
    window.setTimeout(() => setBackupStatus(""), 3000);
  }

  async function importBackup(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (overviewBusy || reportLocked) return;
    if (file.size > 25 * 1024 * 1024) {
      setBackupStatus("O ficheiro excede o limite de 25 MB.");
      return;
    }
    try {
      const parsed = JSON.parse(await file.text());
      if (parsed?.format !== "plataforma-aee-backup" || parsed?.version !== 1 || !parsed?.payload) throw new Error("Formato inválido");
      const data = parsed.payload;
      const generatedContentIsCurrent = data.analysisEngineVersion === ANALYSIS_ENGINE_VERSION;
      if (!Array.isArray(data.evidence) || !Array.isArray(data.documentCandidates) || !Array.isArray(data.interviews) || !Array.isArray(data.files) || typeof data.fileAnalysis !== "object" || data.fileAnalysis === null) throw new Error("Conteúdo incompleto");
      if (!window.confirm(`Importar a cópia de segurança de “${data.schoolName || "processo AEE"}”? O trabalho atualmente aberto será substituído.`)) return;
      await createAutomaticRecoveryPoint("Antes de importar uma cópia de segurança");
      if (overviewSchoolCode) await writeSchoolWorkspace("overview", overviewSchoolCode, overviewSnapshot());
      const legacy = simplifiedSchoolCode ? legacyReportSnapshot() : {};
      setOverviewSchoolCode("");
      setHomologated(null);
      setSchoolName(typeof data.schoolName === "string" ? data.schoolName : "Nova escola");
      setEvidence(data.evidence);
      setDocumentCandidates(data.documentCandidates);
      setSelectedCandidates([]);
      const restoredStatisticalRecords = Array.isArray(data.statisticalRecords) ? deduplicateStatisticalRecords(data.statisticalRecords) : [];
      setStatisticalRecords(restoredStatisticalRecords);
      setSelectedStatisticalIds([]);
      setStatisticalTreatments(Array.isArray(data.statisticalTreatments) ? deduplicateStatisticalTreatments(data.statisticalTreatments, restoredStatisticalRecords) : []);
      setSelectedTreatmentIds([]);
      setQuestionnaireComments(Array.isArray(data.questionnaireComments) ? data.questionnaireComments : []);
      setQuestionnaireReport(typeof data.questionnaireReport === "string" ? data.questionnaireReport : "");
      if (!simplifiedSchoolCode) {
      setSimplifiedReports(data.simplifiedReportVersion === SIMPLIFIED_REPORT_VERSION && data.simplifiedReports && typeof data.simplifiedReports === "object" ? data.simplifiedReports : {});
      setValidatedReportName(typeof data.validatedReportName === "string" ? data.validatedReportName : "");
      setValidatedReportText(typeof data.validatedReportText === "string" ? data.validatedReportText : "");
      setValidatedReportConfirmed(Boolean(data.validatedReportConfirmed));
      setValidatedReportStructure(data.validatedReportStructure && typeof data.validatedReportStructure === "object" ? data.validatedReportStructure : null);
      setSimplifiedQuestionnaireAnalysis(data.simplifiedQuestionnaireAnalysis && typeof data.simplifiedQuestionnaireAnalysis === "object" ? data.simplifiedQuestionnaireAnalysis : { grupos: [] });
      setValidatedReportCover(null);
      if (validatedReportCoverPreview) URL.revokeObjectURL(validatedReportCoverPreview);
      setValidatedReportCoverPreview("");
      simplifiedGraphs.forEach((graph) => URL.revokeObjectURL(graph.preview));
      setSimplifiedGraphs([]);
      setSimplifiedQuestionnaireFiles([]);
      setSimplifiedQuestionnaireText("");
      }
      setInterviews(data.interviews);
      setInterviewCandidates(Array.isArray(data.interviewCandidates) ? data.interviewCandidates : []);
      setInterviewQuestionDrafts(Array.isArray(data.interviewQuestionDrafts) ? data.interviewQuestionDrafts : []);
      setSelectedInterviewCandidates([]);
      setFiles(data.files);
      setFileAnalysis(data.fileAnalysis);
      setNarratives(generatedContentIsCurrent && data.narratives && typeof data.narratives === "object" ? data.narratives : {});
      setTriangulationRevisions(generatedContentIsCurrent && data.triangulationRevisions && typeof data.triangulationRevisions === "object" ? data.triangulationRevisions : {});
      setReport(generatedContentIsCurrent && typeof data.report === "string" ? data.report : "");
      setFieldRevisions(generatedContentIsCurrent ? readFieldRevisions(data.fieldRevisions) : {});
      setAlignment(generatedContentIsCurrent ? readAlignment(data.reportAlignment) : {});
      setAlignmentDomain("");
      setConclusions(generatedContentIsCurrent && Array.isArray(data.conclusions) ? data.conclusions : []);
      setIndicatorApplicability(data.indicatorApplicability && typeof data.indicatorApplicability === "object" ? data.indicatorApplicability : {});
      setLastUpdated(typeof data.lastUpdated === "string" ? data.lastUpdated : "");
      setPrivacyReviews([]);
      setPrivacyConfirmed([]);
      setPreparedDocuments([]);
      setChangesPending(false);
      window.localStorage.setItem(MAIN_STORAGE_KEY, JSON.stringify({ ...data, overviewSchoolCode: "", analysisEngineVersion: ANALYSIS_ENGINE_VERSION, simplifiedReportVersion: SIMPLIFIED_REPORT_VERSION, simplifiedReports: data.simplifiedReportVersion === SIMPLIFIED_REPORT_VERSION ? data.simplifiedReports : {}, narratives: generatedContentIsCurrent ? data.narratives : {}, triangulationRevisions: generatedContentIsCurrent ? data.triangulationRevisions : {}, report: generatedContentIsCurrent ? data.report : "", conclusions: generatedContentIsCurrent ? data.conclusions : [], ...legacy }));
      setBackupStatus(generatedContentIsCurrent ? "Cópia importada e guardada neste navegador." : "Cópia anterior importada. As evidências foram preservadas; triangulação, relatório e menções devem ser recalculados na v10.");
      window.setTimeout(() => setBackupStatus(""), 4000);
    } catch {
      setBackupStatus("Não foi possível importar: ficheiro inválido ou danificado.");
    }
  }

  async function updateAnalysis() {
    if (reportLocked) { setBackupStatus("Este relatório só pode ser atualizado pelo carregamento de um novo Word homologado."); return; }
    if (!storageHydrated) {
      setBackupStatus("A atualização foi bloqueada: a plataforma ainda está a restaurar os dados guardados neste navegador.");
      return;
    }
    if (files.length > 0 && evidence.length === 0 && documentCandidates.length === 0 && statisticalRecords.length === 0 && interviews.length === 0) {
      setBackupStatus("Atualização bloqueada: existem documentos no processo, mas ainda não há evidências, dados estatísticos ou entrevistas recuperados. Volte aos Documentos e confirme o estado antes de gravar.");
      setView("documentos");
      return;
    }
    if (report && evidence.some((record) => record.fieldId === "res-acad" && record.validated) && triangulationRevisions["res-acad"] !== evidenceRevision(evidence, "res-acad")) {
      setAiTriangulationStatus("A atualização foi interrompida: a triangulação de 5.4.1 está desatualizada após alterações na Matriz.");
      setView("triangulacao");
      return;
    }
    setUpdating(true);
    try {
      await createAutomaticRecoveryPoint("Antes de atualizar a análise");
    } catch {
      setUpdating(false);
      setBackupStatus("A atualização foi cancelada porque não foi possível criar uma versão automática de recuperação.");
      return;
    }
    const refreshedNarratives = preserveReviewedNarratives(evidence, narratives, indicatorApplicability);
    // Guardar a análise não deve substituir a minuta revista nem contornar
    // a verificação de atualidade no fluxo de redação.
    const refreshedReport = report;
    const timestamp = new Intl.DateTimeFormat("pt-PT", {
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date());
    try {
      const snapshot = { ...overviewSnapshot(), narratives: refreshedNarratives, report: refreshedReport, lastUpdated: timestamp, changesPending: false };
      if (overviewSchoolCode) await writeSchoolWorkspace("overview", overviewSchoolCode, snapshot);
      window.localStorage.setItem(MAIN_STORAGE_KEY, JSON.stringify({ ...legacyReportSnapshot(), ...snapshot }));
      setReport(refreshedReport);
      setNarratives(refreshedNarratives);
      setLastUpdated(timestamp);
      setChangesPending(false);
    } catch {
      setBackupStatus("A atualização não foi gravada. A versão anterior permanece disponível em «Restaurar anterior».");
    }
    window.setTimeout(() => setUpdating(false), 650);
  }

  async function restoreAutomaticRecovery() {
    if (reportLocked) { setBackupStatus("A reposição de uma minuta não pode substituir um relatório homologado."); return; }
    try {
      const snapshot = await latestAutomaticRecoveryPoint();
      if (!snapshot) {
        setBackupStatus("Ainda não existe uma versão automática anterior neste navegador.");
        return;
      }
      const payload = JSON.parse(snapshot.serialized);
      const summary = `${Array.isArray(payload.evidence) ? payload.evidence.length : 0} evidências, ${Array.isArray(payload.statisticalRecords) ? payload.statisticalRecords.length : 0} registos estatísticos e ${Array.isArray(payload.interviews) ? payload.interviews.length : 0} entrevistas`;
      const createdAt = new Intl.DateTimeFormat("pt-PT", { dateStyle: "short", timeStyle: "short" }).format(new Date(snapshot.createdAt));
      if (!window.confirm(`Restaurar a versão automática de ${createdAt} (${summary})? O estado atualmente aberto será substituído.`)) return;
      if (simplifiedSchoolCode) await writeSchoolWorkspace("simplified", simplifiedSchoolCode, simplifiedSnapshot());
      window.localStorage.setItem(MAIN_STORAGE_KEY, snapshot.serialized);
      window.location.reload();
    } catch {
      setBackupStatus("Não foi possível restaurar a versão automática anterior.");
    }
  }

  async function resetProcess() {
    if (overviewBusy || homologatedReadFailed) return;
    try {
      await createAutomaticRecoveryPoint("Antes de reiniciar o processo");
      if (overviewSchoolCode) await writeSchoolWorkspace("overview", overviewSchoolCode, overviewSnapshot());
    } catch {
      setBackupStatus("O reinício foi cancelado porque não foi possível criar uma versão automática de recuperação.");
      setShowResetConfirm(false);
      return;
    }
    const emptyProcess = {
      schoolName: "Nova escola",
      evidence: [] as Evidence[],
      documentCandidates: [] as CandidateEvidence[],
      statisticalRecords: [] as StatisticalRecord[],
      statisticalTreatments: [] as StatisticalTreatment[],
      questionnaireComments: [] as QuestionnaireComment[],
      questionnaireReport: "",
      simplifiedReports: {} as Partial<Record<SimplifiedAudience, SimplifiedReportContent>>,
      interviews: [] as Interview[],
      interviewQuestionDrafts: [] as InterviewQuestionDraft[],
      files: [] as string[],
      fileAnalysis: {} as Record<string, FileAnalysis>,
      report: "",
      narratives: {} as Record<string, string>,
      triangulationRevisions: {} as Record<string, string>,
      conclusions: [] as DomainConclusion[],
      indicatorApplicability: {} as Record<string, IndicatorApplicability>,
      lastUpdated: "",
      analysisEngineVersion: ANALYSIS_ENGINE_VERSION,
      simplifiedReportVersion: SIMPLIFIED_REPORT_VERSION,
    };
    setSchoolName(emptyProcess.schoolName);
    setOverviewSchoolCode("");
    setHomologated(null);
    setHomologatedPreview(null);
    setEvidence(emptyProcess.evidence);
    setDocumentCandidates(emptyProcess.documentCandidates);
    setSelectedCandidates([]);
    setStatisticalRecords(emptyProcess.statisticalRecords);
    setSelectedStatisticalIds([]);
    setStatisticalTreatments(emptyProcess.statisticalTreatments);
    setSelectedTreatmentIds([]);
    setQuestionnaireComments([]);
    setQuestionnaireReport("");
    setInterviews(emptyProcess.interviews);
    setInterviewCandidates([]);
    setInterviewQuestionDrafts([]);
    setSelectedInterviewCandidates([]);
    setInterviewAnalysisStatus("");
    setFiles(emptyProcess.files);
    setFileAnalysis(emptyProcess.fileAnalysis);
    setPrivacyReviews([]);
    setPrivacyConfirmed([]);
    setPreparedDocuments([]);
    setReport(emptyProcess.report);
    setAlignment({});
    setAlignmentDomain("");
    setFieldRevisions({});
    setNarratives(emptyProcess.narratives);
    setTriangulationRevisions(emptyProcess.triangulationRevisions);
    setConclusions(emptyProcess.conclusions);
    setIndicatorApplicability(emptyProcess.indicatorApplicability);
    setLastUpdated(emptyProcess.lastUpdated);
    setChangesPending(false);
    setFilterDomain("Todos");
    setFilterStatus("Todos");
    setView("visao");
    setShowResetConfirm(false);
    window.localStorage.setItem(MAIN_STORAGE_KEY, JSON.stringify({ ...emptyProcess, ...legacyReportSnapshot() }));
  }

  async function handleFiles(event: ChangeEvent<HTMLInputElement>) {
    const selectedFiles = Array.from(event.target.files ?? []);
    const selected = selectedFiles.map((file) => file.name);
    setFiles((current) => [...current, ...selected.filter((name) => !current.includes(name))]);
    if (selected.length) setChangesPending(true);
    event.target.value = "";
    for (const file of selectedFiles) {
      setFileAnalysis((current) => ({ ...current, [file.name]: { status: "A ler", extractedChars: 0, candidates: 0, detail: "Extração local em curso…" } }));
      try {
        const chunks = await extractFile(file);
        const extractedChars = chunks.reduce((total, chunk) => total + chunk.text.length, 0);
        if (extractedChars < 30) {
          setFileAnalysis((current) => ({ ...current, [file.name]: { status: file.name.toLowerCase().endsWith(".pdf") ? "OCR necessário" : "Lido", extractedChars, candidates: 0, detail: file.name.toLowerCase().endsWith(".pdf") ? "O PDF não contém texto pesquisável." : "Não foi encontrado texto utilizável." } }));
          continue;
        }
        const review = privacyReview(file.name, chunks);
        setPrivacyReviews((current) => [...current.filter((item) => item.source !== file.name), review]);
        setPrivacyConfirmed((current) => current.filter((source) => source !== file.name));
        setDocumentCandidates((current) => current.filter((item) => item.source !== file.name));
        setFileAnalysis((current) => ({ ...current, [file.name]: { status: "Privacidade", extractedChars, candidates: 0, detail: `${review.findings.length} sinalizações · risco ${review.risk.toLocaleLowerCase("pt-PT")} · aguarda validação de privacidade.` } }));
        setView("privacidade");
      } catch (error) {
        setFileAnalysis((current) => ({ ...current, [file.name]: { status: "Erro", extractedChars: 0, candidates: 0, detail: error instanceof Error ? error.message : "Não foi possível ler o ficheiro." } }));
      }
    }
  }

  function updatePrivacyCategory(source: string, category: PrivacyCategory) {
    setPrivacyReviews((current) => current.map((review) => review.source === source ? { ...review, category } : review));
    setPrivacyConfirmed((current) => current.filter((item) => item !== source));
  }

  function approvePrivacy(source: string) {
    const review = privacyReviews.find((item) => item.source === source);
    if (!review || !privacyConfirmed.includes(source)) return;
    setPreparedDocuments((current) => [
      ...current.filter((item) => item.source !== source),
      { source, chunks: review.sanitizedChunks, status: "Pronto", message: "Texto minimizado validado e pronto para interpretação por IA." },
    ]);
    setDocumentCandidates((current) => current.filter((item) => item.source !== source));
    setFileAnalysis((current) => ({ ...current, [source]: { status: "Lido", extractedChars: review.sanitizedChunks.reduce((total, chunk) => total + chunk.text.length, 0), candidates: 0, detail: "Privacidade validada · aguarda análise documental por IA." } }));
    setPrivacyReviews((current) => current.filter((item) => item.source !== source));
    setPrivacyConfirmed((current) => current.filter((item) => item !== source));
    setChangesPending(true);
    if (privacyReviews.length === 1) setView("analise");
  }

  async function analyzePreparedDocument(source: string) {
    const document = preparedDocuments.find((item) => item.source === source);
    if (!document || document.status === "A analisar") return;

    // Segmentos maiores reduzem o número de chamadas. Não existe qualquer
    // consolidação posterior por IA: cada resposta gera evidências autónomas.
    const blocks = createAnalysisBlocks(document.chunks, 14_000, 0);
    setPreparedDocuments((current) => current.map((item) => item.source === source ? {
      ...item,
      status: "A analisar",
      message: `${blocks.length} segmento(s) · extração direta de evidências, sem consolidações…`,
    } : item));

    try {
      const collected: CandidateEvidence[] = [];
      for (let index = 0; index < blocks.length; index += 1) {
        const block = blocks[index];
        setPreparedDocuments((current) => current.map((item) => item.source === source ? {
          ...item,
          message: `Segmento ${index + 1} de ${blocks.length} · as evidências anteriores já estão preservadas…`,
        } : item));

        const response = await fetch("/api/analyze-document", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            fileName: source,
            location: block.label,
            text: block.text,
            indicators: fields.flatMap((field) => (indicatorLabels[field.id] ?? []).map((label, indicatorIndex) => ({
              id: indicatorId(field.id, indicatorIndex),
              field: field.name,
              label,
            }))),
          }),
        });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok || payload?.ok === false) throw new Error(payload?.error || `O servidor devolveu o estado ${response.status}.`);
        const extracted = Array.isArray(payload?.evidence) ? payload.evidence : [];

        extracted.forEach((item: any) => {
          const claim = String(item?.afirmacao || "").trim();
          if (!claim) return;
          const field = fields.find((candidate) => normalizeText(candidate.name) === normalizeText(String(item?.campo || "")));
          if (!field) return;
          const location = String(item?.localizacao || block.label).trim();
          const reservation = String(item?.reserva || "").trim();
          const nature = String(item?.natureza || "").trim();
          const proposedIndicatorIds = (Array.isArray(item?.indicadores) ? item.indicadores : [])
            .map(String)
            .filter((id: string) => id.startsWith(`${field.id}:`) && (indicatorLabels[field.id] ?? []).some((_, indicatorIndex) => indicatorId(field.id, indicatorIndex) === id));
          const duplicate = collected.some((candidate) => candidate.fieldId === field.id && normalizeText(candidate.claim) === normalizeText(claim));
          if (duplicate) return;
          collected.push({
            id: Date.now() + collected.length,
            fieldId: field.id,
            claim,
            source,
            sourceType: "Documental",
            location,
            status: "Por triangular",
            strength: "Insuficiente",
            validated: false,
            indicatorIds: proposedIndicatorIds,
            matchedTerms: nature ? [nature] : [],
            analysis: reservation ? `${claim} Reserva: ${reservation}` : claim,
          });
        });

        // Ponto de recuperação imediato: mesmo que um segmento posterior falhe,
        // o trabalho pago até aqui fica disponível na interface e no autosave.
        setDocumentCandidates((current) => [
          ...current.filter((item) => item.source !== source),
          ...collected,
        ]);
        setFileAnalysis((current) => ({
          ...current,
          [source]: {
            ...(current[source] ?? { status: "Lido", extractedChars: 0, candidates: 0, detail: "" }),
            candidates: collected.length,
            detail: `${index + 1}/${blocks.length} segmento(s) concluído(s) · ${collected.length} evidência(s) preservada(s).`,
          },
        }));
      }

      if (!collected.length) throw new Error("Não foram identificadas evidências documentais materialmente relevantes.");
      setPreparedDocuments((current) => current.map((item) => item.source === source ? {
        ...item,
        status: "Concluído",
        message: `${collected.length} evidência(s) extraída(s) em ${blocks.length} chamada(s), sem consolidação paga.`,
      } : item));
      setChangesPending(true);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Não foi possível concluir a extração.";
      setPreparedDocuments((current) => current.map((item) => item.source === source ? {
        ...item,
        status: "Erro",
        message: `${message} As evidências dos segmentos já concluídos foram preservadas.`,
      } : item));
    }
  }

  function discardPrivacyReview(source: string) {
    setPrivacyReviews((current) => current.filter((item) => item.source !== source));
    setPrivacyConfirmed((current) => current.filter((item) => item !== source));
    setFiles((current) => current.filter((item) => item !== source));
    setFileAnalysis((current) => {
      const next = { ...current };
      delete next[source];
      return next;
    });
  }

  function toggleCandidate(id: number) {
    setSelectedCandidates((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);
  }

  function toggleAllCandidates() {
    setSelectedCandidates(allCandidatesSelected ? [] : documentCandidates.map((candidate) => candidate.id));
  }

  function updateCandidateField(id: number, fieldId: string) {
    setDocumentCandidates((current) => current.map((candidate) => candidate.id === id ? { ...candidate, fieldId, indicatorIds: [] } : candidate));
  }

  function updateCandidateAnalysis(id: number, analysis: string) {
    setDocumentCandidates((current) => current.map((candidate) => candidate.id === id ? { ...candidate, analysis } : candidate));
    setChangesPending(true);
  }

  function discardCandidate(id: number) {
    setDocumentCandidates((current) => current.filter((candidate) => candidate.id !== id));
    setSelectedCandidates((current) => current.filter((item) => item !== id));
  }

  function promoteCandidates() {
    const selected = documentCandidates.filter((candidate) => selectedCandidates.includes(candidate.id));
    if (!selected.length) return;
    const promoted: Evidence[] = selected.map((candidate) => ({
      id: candidate.id,
      fieldId: candidate.fieldId,
      claim: candidate.analysis.trim() || candidate.claim,
      source: candidate.source,
      sourceType: candidate.sourceType,
      location: candidate.location,
      status: "Confirmada",
      strength: "Insuficiente",
      validated: true,
      indicatorIds: candidate.indicatorIds ?? [],
    }));
    setEvidence((current) => [...current.filter((item) => !promoted.some((candidate) => candidate.id === item.id)), ...promoted]);
    setDocumentCandidates((current) => current.filter((candidate) => !selectedCandidates.includes(candidate.id)));
    setSelectedCandidates([]);
    setChangesPending(true);
    setView("evidencias");
  }

  function addStatisticalRecords(source: string, chunks: TextChunk[]) {
    const sourceKey = `local|${normalizeText(source)}`;
    const extracted = extractStatisticalRecords(source, chunks).map((record) => ({ ...record, dataset: "general" as const, sourceKey }));
    // Recarregar um ficheiro substitui apenas esse ficheiro. Não se volta a
    // validar nem a filtrar aqui os registos das restantes origens.
    setStatisticalRecords((current) => deduplicateStatisticalRecords([...current.filter((record) => (record.sourceKey || `local|${normalizeText(record.source)}`) !== sourceKey), ...extracted]));
    setStatisticalTreatments((current) => current.filter((treatment) => !(treatment.sourceKeys ?? []).includes(sourceKey) && !treatment.sources.includes(source)));
    setSelectedTreatmentIds((current) => current.filter((id) => !id.includes(sourceKey)));
    setSelectedStatisticalIds((current) => [...new Set([
      ...current.filter((id) => !statisticalRecords.some((record) => record.id === id && (record.sourceKey || `local|${normalizeText(record.source)}`) === sourceKey)),
      ...extracted.map((record) => record.id),
    ])]);
    setChangesPending(true);
    return extracted.length;
  }

  async function handleStatisticalFiles(event: ChangeEvent<HTMLInputElement>) {
    const selectedFiles = Array.from(event.target.files ?? []);
    event.target.value = "";
    setStatisticalStatus(selectedFiles.length ? "A tratar os ficheiros…" : "");
    let total = 0;
    for (const file of selectedFiles) {
      try {
        total += addStatisticalRecords(file.name, await extractFile(file));
      } catch (error) {
        setStatisticalStatus(error instanceof Error ? error.message : "Não foi possível tratar um dos ficheiros.");
      }
    }
    if (selectedFiles.length) setStatisticalStatus(`${total} registos estatísticos identificados em ${selectedFiles.length} ficheiro(s).`);
  }

  async function loadStatisticalUrl() {
    const value = statisticalUrl.trim();
    if (!value) return;
    setStatisticalStatus("A carregar o endereço público…");
    try {
      const url = new URL(value);
      if (!/^https?:$/.test(url.protocol)) throw new Error("Utilize um endereço público HTTP ou HTTPS.");
      const response = await fetch("/api/import-public", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: url.toString() }),
      });
      if (!response.ok) {
        const data = await response.json().catch(() => null) as { error?: string } | null;
        throw new Error(data?.error || `Não foi possível ler o endereço (estado ${response.status}).`);
      }
      const contentType = response.headers.get("content-type") ?? "";
      const finalUrl = response.headers.get("x-source-url") || url.toString();
      const sourceUrl = new URL(finalUrl);
      const headerName = response.headers.get("x-source-filename");
      const fileName = headerName ? decodeURIComponent(headerName) : decodeURIComponent(sourceUrl.pathname.split("/").pop() || "InfoEscolas-online");
      if (contentType.includes("application/json")) {
        const payload = await response.json() as { kind?: string; school?: string; scopeLabel?: string; scopeCode?: string; scopeKey?: string; records?: Array<{ indicator?: string; value?: string; context?: string; location?: string; chartTitle?: string; period?: string; seriesRole?: "school" | "national" | "other"; evidenceUse?: "academic-comparison" | "context-only" }> };
        if (payload.kind !== "infoescolas" || !Array.isArray(payload.records)) throw new Error("O portal devolveu dados num formato não reconhecido.");
        if (overviewSchool && payload.school && schoolCatalog.some(item => item.code !== overviewSchool.code && schoolNameMatches(payload.school!, item, true))
          && !schoolNameMatches(payload.school, overviewSchool, true)) {
          throw new Error("O InfoEscolas identifica uma unidade orgânica diferente da escola ativa. Não foram importados dados.");
        }
        const scopeLabel = payload.scopeLabel || "Oferta não identificada";
        const requestedLevel = url.searchParams.get("nivel") || sourceUrl.searchParams.get("nivel") || "";
        const scopeCode = payload.scopeCode || requestedLevel || scopeLabel;
        // A identidade não depende da chave devolvida pelo portal: para a mesma
        // escola e o mesmo ciclo/oferta é sempre igual, mesmo após redirects.
        const schoolKey = normalizeText(payload.school || sourceUrl.hostname);
        const sourceKey = `infoescolas|${schoolKey}|${String(scopeCode)}`;
        const source = `InfoEscolas · ${payload.school || sourceUrl.hostname} · ${scopeLabel}`;
        const extractedCandidates = payload.records.flatMap((item, index) => {
          const indicator = String(item.indicator ?? "").trim();
          const value = String(item.value ?? "").trim();
          const context = String(item.context ?? "").trim();
          if (!indicator || !value || !context || !isPlausibleStatisticalLabel(indicator) || looksLikeExecutableCode(indicator)) return [];
          return [{ id: Date.now() * 1000 + index, fieldId: "res-acad", indicator, value, context, source, location: String(item.location ?? finalUrl), dataset: "infoescolas", comparisonKey: String(item.chartTitle ?? indicator.split(" — ")[0]).trim(), period: String(item.period ?? "").trim(), seriesRole: item.seriesRole ?? "other", evidenceUse: item.evidenceUse ?? "context-only", sourceKey, sourceScope: scopeLabel, sourceScopeCode: scopeCode } satisfies StatisticalRecord];
        });
        const seenRecords = new Set<string>();
        const extracted = extractedCandidates.filter((record) => {
          const key = [normalizeText(record.comparisonKey || record.indicator), normalizeText(record.indicator), record.period, record.seriesRole, record.value].join("|");
          if (seenRecords.has(key)) return false;
          seenRecords.add(key);
          return true;
        });
        const sameSchool = (record: StatisticalRecord) => normalizeText(record.source).includes(schoolKey);
        const sameScope = (record: StatisticalRecord) => record.dataset === "infoescolas" && (
          record.sourceKey === sourceKey
          || (Boolean(scopeCode) && infoEscolasRecordScope(record) === String(scopeCode) && sameSchool(record))
        );
        // A segunda condição repara dados guardados pela v62 cuja chave ficou
        // errada devido a um redirecionamento: só substitui registos cujo próprio
        // indicador demonstra pertencer ao ciclo agora reimportado.
        setStatisticalRecords((current) => deduplicateStatisticalRecords([...current.filter((record) => !sameScope(record)), ...extracted]));
        setStatisticalTreatments((current) => current.filter((treatment) => !(treatment.sourceKeys ?? []).some((key) => key === sourceKey || (key.startsWith("infoescolas|") && key.endsWith(`|${String(scopeCode)}`) && normalizeText(treatment.sources.join(" ")).includes(schoolKey)))));
        // Todos os dados permanecem disponíveis para tratamento e consulta.
        // Só as comparações académicas serão pré-selecionadas para promoção.
        setSelectedStatisticalIds((current) => [...new Set([
          ...current.filter((id) => !statisticalRecords.some((record) => record.id === id && sameScope(record))),
          ...extracted.map((record) => record.id),
        ])]);
        setSelectedTreatmentIds((current) => current.filter((id) => !id.includes(sourceKey)));
        setChangesPending(true);
        setStatisticalStatus(extracted.length ? `${extracted.length} observações estatísticas de ${scopeLabel} acrescentadas. Os restantes ciclos/ofertas foram preservados.` : "A página da escola foi aberta, mas os gráficos não continham observações reconhecíveis.");
        return;
      }
      let chunks: TextChunk[];
      if (/pdf|spreadsheet|excel|csv/.test(contentType) || /\.(pdf|xlsx?|csv)$/i.test(fileName)) {
        chunks = await extractFile(new File([await response.blob()], fileName, { type: contentType }));
      } else {
        const html = await response.text();
        let text = html;
        if (contentType.includes("html")) {
          const document = new DOMParser().parseFromString(html, "text/html");
          document.querySelectorAll("script, style, noscript, template, svg, canvas").forEach((node) => node.remove());
          const root = document.querySelector("main, [role='main']") ?? document.body;
          root.querySelectorAll("img[alt], [aria-label], [title]").forEach((node) => {
            const label = node.getAttribute("alt") || node.getAttribute("aria-label") || node.getAttribute("title");
            if (label && !node.textContent?.trim()) node.append(` ${label} `);
          });
          root.querySelectorAll("tr").forEach((row) => {
            const cells = [...row.querySelectorAll(":scope > th, :scope > td")].map((cell) => cell.textContent?.replace(/\s+/g, " ").trim()).filter(Boolean);
            if (cells.length) row.replaceChildren(document.createTextNode(cells.join("\t")));
            row.append("\n");
          });
          root.querySelectorAll("br, p, li, h1, h2, h3, h4, h5, h6, section, article, option").forEach((node) => node.append("\n"));
          text = root.textContent ?? "";
        }
        const cleaned = text.replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n").trim();
        if (cleaned.length < 40) throw new Error("A página foi aberta, mas não devolveu dados legíveis. Pode depender de conteúdo gerado dinamicamente ou de uma sessão.");
        chunks = [{ text: cleaned, location: finalUrl }];
      }
      if (!chunks.length) throw new Error("O recurso foi aberto, mas não contém texto ou dados legíveis.");
      const count = addStatisticalRecords(sourceUrl.hostname, chunks);
      setStatisticalStatus(count > 0 ? `${count} registos identificados em ${sourceUrl.hostname}.` : `O endereço foi lido, mas não foram reconhecidos registos estatísticos. Reveja o conteúdo ou carregue o ficheiro original.`);
    } catch (error) {
      setStatisticalStatus(error instanceof Error ? error.message : "Não foi possível carregar o endereço público.");
    }
  }

  function updateStatisticalRecord(id: number, changes: Partial<StatisticalRecord>) {
    setStatisticalRecords((current) => current.map((record) => record.id === id ? { ...record, ...changes } : record));
    setChangesPending(true);
  }

  function toggleStatisticalRecord(id: number) {
    setSelectedStatisticalIds((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);
  }

  function toggleAllStatisticalRecords() {
    const workspaceIds = new Set(workspaceStatisticalRecords.map((record) => record.id));
    setSelectedStatisticalIds((current) => allStatisticalSelected
      ? current.filter((id) => !workspaceIds.has(id))
      : [...new Set([...current, ...workspaceIds])]);
  }

  function deleteSelectedStatisticalSources() {
    const selected = statisticalRecords.filter((record) => selectedStatisticalIds.includes(record.id));
    if (!selected.length) return;
    const sourceKeys = new Set(selected.map((record) => record.sourceKey || `${record.dataset || "general"}|${normalizeText(record.source)}`));
    const recordsToDelete = statisticalRecords.filter((record) => sourceKeys.has(record.sourceKey || `${record.dataset || "general"}|${normalizeText(record.source)}`));
    const recordIds = new Set(recordsToDelete.map((record) => record.id));
    const treatmentsToDelete = statisticalTreatments.filter((treatment) =>
      treatment.recordIds.some((id) => recordIds.has(id)) ||
      (treatment.sourceKeys ?? []).some((key) => sourceKeys.has(key))
    );
    const treatmentIds = new Set(treatmentsToDelete.map((treatment) => treatment.id));
    const affectedFields = new Set(treatmentsToDelete.map((treatment) => treatment.fieldId));
    const sourceNames = [...new Set(recordsToDelete.map((record) => record.dataset === "infoescolas" && record.sourceScope ? `${record.sourceScope} — ${record.source}` : record.source))];
    const confirmed = window.confirm(`Eliminar definitivamente ${sourceNames.length} origem(ns)?\n\n${sourceNames.join("\n")}\n\nSerão também removidos os tratamentos, as evidências estatísticas associadas e as conclusões já produzidas a partir destes dados. O Relatório terá de ser gerado novamente.`);
    if (!confirmed) return;

    setStatisticalRecords((current) => current.filter((record) => !recordIds.has(record.id)));
    setStatisticalTreatments((current) => current.filter((treatment) => !treatmentIds.has(treatment.id)));
    setEvidence((current) => current.filter((item) => !item.statisticalTreatmentId || !treatmentIds.has(item.statisticalTreatmentId)));
    setSelectedStatisticalIds([]);
    setSelectedTreatmentIds((current) => current.filter((id) => !treatmentIds.has(id)));
    setNarratives((current) => Object.fromEntries(Object.entries(current).filter(([fieldId]) => !affectedFields.has(fieldId))));
    setTriangulationRevisions((current) => Object.fromEntries(Object.entries(current).filter(([fieldId]) => !affectedFields.has(fieldId))));
    setReport("");
    setConclusions([]);
    setAiTriangulationStatus("Os dados selecionados e toda a cadeia estatística associada foram eliminados. Repita a triangulação dos campos afetados e gere novamente o Relatório.");
    setStatisticalStatus(`${recordsToDelete.length} registo(s), ${treatmentsToDelete.length} tratamento(s) e as respetivas evidências foram eliminados definitivamente.`);
    setChangesPending(true);
  }

  function treatStatisticalData(dataset?: "general" | "infoescolas") {
    const available = dataset ? statisticalRecords.filter((record) => (record.dataset || "general") === dataset) : statisticalRecords;
    const selectedInScope = available.filter((record) => selectedStatisticalIds.includes(record.id));
    const chosen = selectedInScope.length ? selectedInScope : available;
    const base = chosen.filter(validStatisticalRecord);
    const rejected = chosen.length - base.length;
    // O tratamento pode ignorar uma linha não interpretável, mas nunca apaga os
    // dados de origem. O utilizador pode revê-los ou voltar a carregá-los.
    const treatments = buildStatisticalTreatments(base);
    const treatmentIds = new Set(treatments.map((treatment) => treatment.id));
    setStatisticalTreatments((current) => deduplicateStatisticalTreatments([...current.filter((treatment) => !treatmentIds.has(treatment.id)), ...treatments]));
    setSelectedTreatmentIds((current) => [...new Set([...current.filter((id) => !treatmentIds.has(id)), ...treatments.filter((treatment) => treatment.evidenceUse !== "context-only").map((treatment) => treatment.id)])]);
    const scopeLabel = dataset === "general" ? "ficheiros locais" : dataset === "infoescolas" ? "InfoEscolas" : "todas as fontes";
    setStatisticalStatus(`${treatments.length} síntese(s) de ${scopeLabel} produzida(s) a partir de ${base.length} registo(s). Os tratamentos e dados das restantes fontes foram preservados.${rejected ? ` ${rejected} linha(s) sem estrutura estatística interpretável foram ignoradas no tratamento, mas permanecem nos dados de origem.` : ""}`);
    setChangesPending(true);
  }

  function updateStatisticalTreatment(id: string, summary: string) {
    setStatisticalTreatments((current) => current.map((treatment) => treatment.id === id ? { ...treatment, summary } : treatment));
    setChangesPending(true);
  }

  function toggleTreatment(id: string) {
    setSelectedTreatmentIds((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);
  }

  function toggleAllTreatments() {
    const workspaceIds = new Set(workspacePromotableTreatments.map((treatment) => treatment.id));
    setSelectedTreatmentIds((current) => allTreatmentsSelected
      ? current.filter((id) => !workspaceIds.has(id))
      : [...new Set([...current, ...workspaceIds])]);
  }

  function matrixStateForTreatment(treatment: StatisticalTreatment) {
    const matrixRecord = evidence.find((record) => record.statisticalTreatmentId === treatment.id);
    if (!matrixRecord) return treatment.evidenceUse === "context-only" ? "Contexto · não enviado" : "Por enviar";
    const expectedLocation = `${treatment.recordIds.length} registos · ${treatment.sources.join("; ")}`;
    return matrixRecord.claim === treatment.summary && matrixRecord.fieldId === treatment.fieldId && matrixRecord.location === expectedLocation
      ? treatment.evidenceUse === "context-only" ? "Na Matriz · contexto" : "Na Matriz"
      : "Alterado após envio";
  }

  function promoteContextTreatment(treatment: StatisticalTreatment) {
    const promoted: Evidence = {
      id: Date.now(),
      fieldId: treatment.fieldId,
      claim: treatment.summary,
      source: `Enquadramento estatístico — ${getField(treatment.fieldId).name}`,
      sourceType: "Quantitativa",
      location: `${treatment.recordIds.length} registos · ${treatment.sources.join("; ")}`,
      status: "Por triangular",
      strength: "Insuficiente",
      validated: true,
      indicatorIds: [],
      statisticalTreatmentId: treatment.id,
      statisticalEvidenceUse: "context-only",
      statisticalScopeCode: treatment.sourceKeys?.find((key) => key.startsWith("infoescolas|"))?.split("|").at(-1),
    };
    setEvidence((current) => [...current.filter((item) => item.statisticalTreatmentId !== treatment.id), promoted]);
    setTriangulationRevisions((current) => {
      const next = { ...current };
      delete next[treatment.fieldId];
      return next;
    });
    setChangesPending(true);
    setStatisticalStatus("O dado foi enviado para a Matriz como enquadramento contextual, com robustez insuficiente. Deve ser cruzado com outras fontes e não sustenta, isoladamente, um juízo avaliativo.");
  }

  function promoteStatisticalTreatments() {
    const selected = workspacePromotableTreatments.filter((treatment) => selectedTreatmentIds.includes(treatment.id));
    if (!selected.length) return;
    const promoted: Evidence[] = selected.map((treatment, index) => ({
      id: Date.now() + index,
      fieldId: treatment.fieldId,
      claim: treatment.summary,
      source: `Tratamento estatístico — ${treatment.recordIds.some((id) => recordDatasetById.get(id) === "infoescolas") ? "InfoEscolas" : "Ficheiro local"} — ${getField(treatment.fieldId).name}`,
      sourceType: "Quantitativa",
      location: `${treatment.recordIds.length} registos · ${treatment.sources.join("; ")}`,
      status: "Confirmada",
      strength: "Insuficiente",
      validated: true,
      indicatorIds: treatment.id.startsWith("infoescolas|") ? indicatorIdsForInfoEscolasTreatment(treatment) : [],
      statisticalTreatmentId: treatment.id,
      statisticalEvidenceUse: treatment.evidenceUse,
      statisticalScopeCode: treatment.sourceKeys?.find((key) => key.startsWith("infoescolas|"))?.split("|").at(-1),
    }));
    const promotedIds = new Set(promoted.map((record) => record.statisticalTreatmentId));
    const promotedFields = new Set(promoted.map((record) => record.fieldId));
    setEvidence((current) => [...current.filter((item) => {
      if (item.statisticalTreatmentId && promotedIds.has(item.statisticalTreatmentId)) return false;
      if (!item.statisticalTreatmentId && promotedFields.has(item.fieldId) && item.source.startsWith("Tratamento estatístico —")) return false;
      return true;
    }), ...promoted]);
    setTriangulationRevisions((current) => {
      const next = { ...current };
      selected.forEach((treatment) => { delete next[treatment.fieldId]; });
      return next;
    });
    if (selected.some((treatment) => treatment.fieldId === "res-acad")) {
      setAiTriangulationStatus("Foram acrescentadas ou atualizadas evidências estatísticas em 5.4.1. A triangulação anterior está desatualizada e deve ser repetida antes do Relatório.");
    }
    setChangesPending(true);
    setStatisticalStatus(`${promoted.length} tratamento(s) enviado(s) para a Matriz de evidências. A triangulação só os utilizará enquanto evidências validadas na Matriz.`);
    setView("evidencias");
  }

  function addQuestionnaireComment() {
    const text = commentText.trim();
    if (!text) return;
    setQuestionnaireComments((current) => [...current, { id: Date.now(), group: commentGroup, text, source: commentSource.trim() || "Relato escrito" }]);
    setCommentText("");
    setChangesPending(true);
  }

  function generateQuestionnaireAnalysis() {
    const value = buildQuestionnaireReport(schoolName, statisticalRecords, statisticalTreatments, questionnaireComments);
    setQuestionnaireReport(value);
    setStatisticalStatus("Relatório analítico produzido. Reveja e edite a narrativa antes de a exportar ou enviar para as evidências.");
    setChangesPending(true);
  }

  function promoteQuestionnaireAnalysis() {
    const questionnaireTreatments = statisticalTreatments.filter((item) => item.respondentGroup);
    if (!questionnaireTreatments.length) return;
    const groupReadings = questionnaireTreatments.map((item) => item.summary.replace(/ Estes resultados traduzem[\s\S]*$/, "")).join(" ");
    const strengths = questionnaireTreatments.flatMap((item) => item.strengths.map((value) => `${item.respondentGroup}: ${value}`));
    const improvements = questionnaireTreatments.flatMap((item) => item.improvements.map((value) => `${item.respondentGroup}: ${value}`));
    const claim = `${groupReadings} ${strengths.length ? `Como tendências positivas, assinalam-se ${strengths.join(" ")}` : "Não foi sinalizado um ponto forte global pelos limiares definidos."} ${improvements.length ? `Requerem aprofundamento ${improvements.join(" ")}` : "Não foi sinalizada uma área de melhoria global pelos limiares definidos."} A leitura caracteriza perceções agregadas e carece de triangulação com outras fontes.`;
    const promoted: Evidence = { id: Date.now(), fieldId: "res-recon", claim, source: "Síntese analítica dos questionários", sourceType: "Quantitativa", location: `${questionnaireSourceRows(statisticalRecords).length} questionários/fontes`, status: "Confirmada", strength: "Moderada", validated: true };
    setEvidence((current) => [...current.filter((item) => item.source !== promoted.source), promoted]);
    setChangesPending(true);
    setView("evidencias");
  }

  function addInterview() {
    const summary = interviewText.trim();
    if (!summary) return;
    const id = Date.now();
    setInterviews((current) => [...current, { id, agendaId: interviewAgendaId, panel: interviewPanel, fieldId: interviewField, summary }]);
    setEvidence((current) => [...current, {
      id,
      fieldId: interviewField,
      claim: summary,
      source: `Entrevista · Agenda ${interviewAgendaId} · Painel — ${interviewPanel}`,
      sourceType: "Testemunhal",
      location: `Agenda ${interviewAgendaId} · registo de entrevista`,
      status: "Por triangular",
      strength: "Insuficiente",
      validated: false,
      interviewAgendaId,
      interviewPanel,
    }]);
    setInterviewText("");
    setChangesPending(true);
  }

  async function analyzeInterviewNotes() {
    const text = interviewText.trim();
    if (text.length < 40 || interviewAnalyzing) {
      setInterviewAnalysisStatus(text.length < 40 ? "Introduza um relato suficientemente desenvolvido antes de iniciar a análise." : "");
      return;
    }
    setInterviewAnalyzing(true);
    const analysisAgendaId = interviewAgendaId;
    const analysisPanel = interviewPanel;
    setInterviewAnalysisStatus("A extrair evidências testemunhais numa única chamada, sem consolidações…");
    try {
      const response = await fetch("/api/analyze-interview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agenda: analysisAgendaId, panel: analysisPanel, text }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || payload?.ok === false) throw new Error(payload?.error || `O servidor devolveu o estado ${response.status}.`);
      const proposals = Array.isArray(payload?.evidence) ? payload.evidence : [];
      const generated: InterviewCandidate[] = proposals
        .filter((item: any) => typeof item.afirmacao === "string" && item.afirmacao.trim())
        .map((item: any, index: number) => {
          const field = fields.find((candidate) => normalizeText(candidate.name) === normalizeText(item.campo ?? "")) ?? fields[0];
          return {
            id: Date.now() + index,
            agendaId: analysisAgendaId,
            panel: analysisPanel,
            fieldId: field.id,
            synthesis: item.afirmacao.trim(),
            location: typeof item.localizacao === "string" && item.localizacao.trim() ? item.localizacao.trim() : "relato de entrevista",
            nature: ["perceção", "prática relatada", "resultado referido", "impacto alegado"].includes(item.natureza) ? item.natureza : "perceção",
            support: [],
            reservations: typeof item.reserva === "string" && item.reserva.trim() ? [item.reserva.trim()] : [],
            questions: [],
          };
        });
      if (!generated.length) throw new Error("O relato não contém informação suficientemente sustentada para produzir sínteses por campo.");
      setInterviewCandidates(generated);
      setSelectedInterviewCandidates(generated.map((item) => item.id));
      setInterviewAnalysisStatus(`${generated.length} evidência(s) testemunhal(is) extraída(s) numa única chamada. Reveja antes de promover.`);
      setChangesPending(true);
    } catch (error) {
      setInterviewAnalysisStatus(error instanceof Error ? error.message : "Não foi possível analisar o relato da entrevista.");
    } finally {
      setInterviewAnalyzing(false);
    }
  }

  async function suggestInterviewQuestions() {
    if (interviewQuestionsGenerating) return;
    const relevantEvidence = evidence
      .filter((item) => item.validated)
      .sort((a, b) => (a.status === "Contraditória" ? -1 : 0) - (b.status === "Contraditória" ? -1 : 0))
      .slice(0, 90)
      .map((item) => ({
        campo: getField(item.fieldId).name,
        afirmacao: item.claim.slice(0, 650),
        fonte: item.source,
        localizacao: item.location,
        tipo: item.sourceType,
        estado: item.status,
      }));
    const comments = questionnaireComments.slice(0, 40).map((item) => ({ grupo: item.group, fonte: item.source, comentario: item.text.slice(0, 500) }));
    if (!relevantEvidence.length && !comments.length && !questionnaireReport.trim()) {
      setInterviewQuestionsStatus("Ainda não existem evidências validadas, resultados de questionários ou comentários para fundamentar um guião contextualizado.");
      return;
    }
    if (!window.confirm(`Gerar um guião contextualizado para o painel «${interviewPanel}»? Esta operação utiliza 1 chamada à IA. As questões acrescentadas manualmente serão preservadas.`)) return;
    setInterviewQuestionsGenerating(true);
    setInterviewQuestionsStatus("A cruzar documentos, questionários, comentários e lacunas de evidência…");
    try {
      const response = await fetch("/api/suggest-interview-questions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          agenda: interviewAgendaId,
          panel: interviewPanel,
          evidence: relevantEvidence,
          questionnaireComments: comments,
          questionnaireReport: questionnaireReport.slice(0, 12_000),
        }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || payload?.ok === false) throw new Error(payload?.error || `O servidor devolveu o estado ${response.status}.`);
      const questions = Array.isArray(payload?.questions) ? payload.questions : [];
      const generated: InterviewQuestionDraft[] = questions.filter((item: any) => typeof item.pergunta === "string" && item.pergunta.trim()).map((item: any, index: number) => {
        const field = fields.find((candidate) => normalizeText(candidate.name) === normalizeText(item.campo ?? "")) ?? fields[0];
        return {
          id: `${interviewAgendaId}-${Date.now()}-${index}`,
          agendaId: interviewAgendaId,
          panel: interviewPanel,
          fieldId: field.id,
          question: item.pergunta.trim(),
          rationale: typeof item.finalidade === "string" ? item.finalidade.trim() : "",
          references: Array.isArray(item.referencias) ? item.referencias.filter((value: unknown) => typeof value === "string" && value.trim()).map((value: string) => value.trim()) : [],
          answer: "",
          origin: "ai",
        };
      });
      if (!generated.length) throw new Error("A informação disponível não permitiu formular questões fundamentadas para este painel.");
      setInterviewQuestionDrafts((current) => [...current.filter((item) => item.agendaId !== interviewAgendaId || item.panel !== interviewPanel || item.origin === "manual"), ...generated]);
      setInterviewQuestionsStatus(`${generated.length} questões propostas. Reveja-as antes da entrevista; as referências reproduzem apenas localizações existentes na Matriz.`);
      setChangesPending(true);
    } catch (error) {
      setInterviewQuestionsStatus(error instanceof Error ? error.message : "Não foi possível gerar o guião do painel.");
    } finally {
      setInterviewQuestionsGenerating(false);
    }
  }

  async function suggestAllInterviewQuestions() {
    if (interviewQuestionsGenerating) return;
    const agenda = interviewAgendas.find((item) => item.id === interviewAgendaId);
    if (!agenda) return;
    const relevantEvidence = evidence
      .filter((item) => item.validated)
      .sort((a, b) => (a.status === "Contraditória" ? -1 : 0) - (b.status === "Contraditória" ? -1 : 0))
      .slice(0, 90)
      .map((item) => ({ campo: getField(item.fieldId).name, afirmacao: item.claim.slice(0, 650), fonte: item.source, localizacao: item.location, tipo: item.sourceType, estado: item.status }));
    const comments = questionnaireComments.slice(0, 40).map((item) => ({ grupo: item.group, fonte: item.source, comentario: item.text.slice(0, 500) }));
    if (!relevantEvidence.length && !comments.length && !questionnaireReport.trim()) {
      setInterviewQuestionsStatus("Ainda não existem evidências validadas, resultados de questionários ou comentários para fundamentar os guiões.");
      return;
    }
    const existing = interviewQuestionDrafts.filter((item) => item.agendaId === interviewAgendaId && item.origin !== "manual");
    const answered = existing.filter((item) => item.answer.trim()).length;
    const warning = answered ? `\n\nAtenção: serão substituídas ${existing.length} questões geradas anteriormente, incluindo ${answered} resposta(s) já registada(s). As questões manuais serão preservadas.` : existing.length ? `\n\nSerão substituídas as ${existing.length} questões geradas anteriormente. As questões manuais serão preservadas.` : "";
    if (!window.confirm(`Gerar, numa única chamada à IA, os guiões contextualizados dos ${agenda.panels.length} painéis da Agenda ${agenda.id}?${warning}`)) return;
    setInterviewQuestionsGenerating(true);
    setInterviewQuestionsStatus(`A preparar os guiões dos ${agenda.panels.length} painéis numa única chamada…`);
    try {
      const response = await fetch("/api/suggest-interview-questions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agenda: agenda.id, panels: agenda.panels, evidence: relevantEvidence, questionnaireComments: comments, questionnaireReport: questionnaireReport.slice(0, 12_000) }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || payload?.ok === false) throw new Error(payload?.error || `O servidor devolveu o estado ${response.status}.`);
      const guides = Array.isArray(payload?.panelGuides) ? payload.panelGuides : [];
      const now = Date.now();
      const generated: InterviewQuestionDraft[] = guides.flatMap((guide: any, panelIndex: number) => {
        const matchedPanel = agenda.panels.find((candidate) => normalizeText(candidate) === normalizeText(guide?.painel ?? ""));
        if (!matchedPanel || !Array.isArray(guide?.questoes)) return [];
        return guide.questoes.filter((item: any) => typeof item.pergunta === "string" && item.pergunta.trim()).map((item: any, questionIndex: number) => {
          const field = fields.find((candidate) => normalizeText(candidate.name) === normalizeText(item.campo ?? "")) ?? fields[0];
          return { id: `${agenda.id}-${now}-${panelIndex}-${questionIndex}`, agendaId: agenda.id, panel: matchedPanel, fieldId: field.id, question: item.pergunta.trim(), rationale: typeof item.finalidade === "string" ? item.finalidade.trim() : "", references: Array.isArray(item.referencias) ? item.referencias.filter((value: unknown) => typeof value === "string" && value.trim()).map((value: string) => value.trim()) : [], answer: "", origin: "ai" as const };
        });
      });
      const coveredPanels = new Set(generated.map((item) => item.panel));
      if (!generated.length) throw new Error("A informação disponível não permitiu formular guiões fundamentados.");
      if (coveredPanels.size !== agenda.panels.length) throw new Error(`A resposta ficou incompleta: foram recebidos guiões para ${coveredPanels.size} de ${agenda.panels.length} painéis. Os guiões anteriores foram preservados e não haverá uma segunda chamada automática.`);
      setInterviewQuestionDrafts((current) => [...current.filter((item) => item.agendaId !== agenda.id || item.origin === "manual"), ...generated]);
      setInterviewQuestionsStatus(`${generated.length} questões geradas para os ${coveredPanels.size} painéis da Agenda ${agenda.id}, numa única chamada. Selecione cada painel para rever o respetivo guião.`);
      setChangesPending(true);
    } catch (error) {
      setInterviewQuestionsStatus(error instanceof Error ? error.message : "Não foi possível gerar os guiões da agenda.");
    } finally {
      setInterviewQuestionsGenerating(false);
    }
  }

  function addQuestionsFromAccounts() {
    const panel = normalizeText(interviewPanel);
    const audience = /assistentes tecnicos|pessoal administrativo|nao docentes/.test(panel) ? "Não docentes"
      : /encarregados de educacao|representantes dos pais/.test(panel) ? "Encarregados de educação"
      : /\balunos\b/.test(panel) ? "Alunos"
      : /docentes|coordenadores de departamento|diretores de turma|diretores de curso/.test(panel) ? "Docentes" : null;
    const existing = new Set(interviewQuestionDrafts.filter(item => item.agendaId === interviewAgendaId && item.panel === interviewPanel).map(item => item.question));
    const additions: InterviewQuestionDraft[] = accountQuestionTopics(questionnaireComments)
      .filter(item => item.group === audience && !existing.has(item.question))
      .map((item, index) => ({
        id: `relatos-${Date.now()}-${index}`, agendaId: interviewAgendaId, panel: interviewPanel, fieldId: item.fieldId,
        question: item.question, rationale: "Aprofundar perceções dos respondentes; não constitui conclusão probatória.",
        references: [...item.sources].map(source => `Relatos — ${item.group} · ${source}`), answer: "", origin: "manual",
      }));
    if (!additions.length) { setInterviewQuestionsStatus("Não há novas questões de relatos para este painel."); return; }
    setInterviewQuestionDrafts(current => [...current, ...additions]);
    setInterviewQuestionsStatus(`${additions.length} questão(ões) de relatos inserida(s), sem utilizar a API.`);
    setChangesPending(true);
  }

  function updateInterviewQuestion(id: string, changes: Partial<InterviewQuestionDraft>) {
    setInterviewQuestionDrafts((current) => current.map((item) => item.id === id ? { ...item, ...changes } : item));
    setChangesPending(true);
  }

  function addManualInterviewQuestion() {
    const draft: InterviewQuestionDraft = {
      id: `${interviewAgendaId}-manual-${Date.now()}`,
      agendaId: interviewAgendaId,
      panel: interviewPanel,
      fieldId: interviewField,
      question: "",
      rationale: "Questão acrescentada pela equipa de avaliação.",
      references: [],
      answer: "",
      origin: "manual",
    };
    setInterviewQuestionDrafts((current) => [...current, draft]);
    setInterviewQuestionsStatus("Questão manual acrescentada. Preencha a pergunta e, se pertinente, a referência documental.");
    setChangesPending(true);
    window.setTimeout(() => document.getElementById(`interview-question-${draft.id}`)?.focus(), 0);
  }

  function transferInterviewAnswers() {
    const answered = interviewQuestionDrafts.filter((item) => item.agendaId === interviewAgendaId && item.panel === interviewPanel && item.question.trim() && item.answer.trim());
    if (!answered.length) {
      setInterviewQuestionsStatus("Registe pelo menos uma resposta antes de a transferir para as notas completas.");
      return;
    }
    const block = [`GUIÃO E REGISTO — AGENDA ${interviewAgendaId}`, `Painel: ${interviewPanel}`, "", ...answered.flatMap((item, index) => {
      const reference = item.references.length ? [`Referências de preparação: ${item.references.join("; ")}`] : [];
      return [`${index + 1}. [${getField(item.fieldId).section} — ${getField(item.fieldId).name}] ${item.question}`, ...reference, `Resposta: ${item.answer.trim()}`, ""];
    })].join("\n").trim();
    setInterviewText((current) => current.trim() ? `${current.trim()}\n\n${block}` : block);
    setInterviewQuestionsStatus(`${answered.length} resposta(s) transferida(s) para «Notas completas ou síntese global da entrevista».`);
    setChangesPending(true);
    window.setTimeout(() => document.getElementById("interview-notes")?.scrollIntoView({ behavior: "smooth", block: "center" }), 0);
  }

  function toggleInterviewCandidate(id: number) {
    setSelectedInterviewCandidates((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);
  }

  function toggleAllInterviewCandidates() {
    const allSelected = interviewCandidates.length > 0 && interviewCandidates.every((item) => selectedInterviewCandidates.includes(item.id));
    setSelectedInterviewCandidates(allSelected ? [] : interviewCandidates.map((item) => item.id));
  }

  function updateInterviewCandidate(id: number, changes: Partial<InterviewCandidate>) {
    setInterviewCandidates((current) => current.map((item) => item.id === id ? { ...item, ...changes } : item));
    setChangesPending(true);
  }

  function promoteInterviewCandidates() {
    const selected = interviewCandidates.filter((item) => selectedInterviewCandidates.includes(item.id));
    if (!selected.length) return;
    setInterviews((current) => [...current, ...selected.map((item) => ({ id: item.id, agendaId: item.agendaId, panel: item.panel, fieldId: item.fieldId, summary: item.synthesis }))]);
    setEvidence((current) => [...current, ...selected.map((item): Evidence => ({
      id: item.id,
      fieldId: item.fieldId,
      claim: item.synthesis,
      source: `Entrevista · ${item.agendaId ? `Agenda ${item.agendaId}` : "agenda não registada"} · Painel — ${item.panel}`,
      sourceType: "Testemunhal",
      location: `${item.agendaId ? `Agenda ${item.agendaId}` : "Agenda não registada"} · ${item.location} · ${item.nature} · validação humana`,
      status: "Por triangular",
      strength: "Insuficiente",
      validated: true,
      interviewAgendaId: item.agendaId,
      interviewPanel: item.panel,
    }))]);
    setInterviewCandidates((current) => current.filter((item) => !selectedInterviewCandidates.includes(item.id)));
    setSelectedInterviewCandidates([]);
    setInterviewText("");
    setInterviewAnalysisStatus(`${selected.length} síntese(s) validada(s) e enviadas para as Evidências.`);
    setChangesPending(true);
    setView("evidencias");
  }

  function changeInterviewContext(nextAgendaId: InterviewAgenda["id"], nextPanel: string) {
    if (interviewAnalyzing) {
      setInterviewAnalysisStatus("A agenda e o painel não podem ser alterados enquanto a análise está em curso.");
      return;
    }
    const hasDraft = interviewText.trim().length > 0;
    const hasPendingProposals = interviewCandidates.length > 0;
    if ((hasDraft || hasPendingProposals) && (nextAgendaId !== interviewAgendaId || nextPanel !== interviewPanel)) {
      const confirmed = window.confirm(`Existem ${hasPendingProposals ? "propostas por validar e " : ""}notas associadas à Agenda ${interviewAgendaId} — ${interviewPanel}.\n\nOK: descartar estes elementos e mudar de painel.\nCancelar: permanecer no painel atual.`);
      if (!confirmed) return;
      setInterviewText("");
      setInterviewCandidates([]);
      setSelectedInterviewCandidates([]);
      setInterviewAnalysisStatus("As notas e propostas não validadas foram descartadas antes da mudança de painel.");
    }
    setInterviewAgendaId(nextAgendaId);
    setInterviewPanel(nextPanel);
    setInterviewPanelSearch("");
  }

  function hasCurrentTriangulation(fieldId: string) {
    return Boolean(narratives[fieldId]?.trim()) &&
      triangulationRevisions[fieldId] === evidenceRevision(evidence, fieldId);
  }

  const reportInputKey = (values: Record<string, string>) => JSON.stringify([
    fields.map(field => [evidenceRevision(evidence, field.id), triangulationRevisions[field.id], values[field.id] ?? ""]),
    indicatorApplicability,
    academicComparisonsFromMatrixTreatments(evidence, statisticalTreatments, statisticalRecords),
  ]);
  const validatedReportRecords = evidence.filter(item => item.validated && fields.some(field => field.id === item.fieldId));
  const staleReportFields = fields.filter(field =>
    validatedReportRecords.some(item => item.fieldId === field.id) && !hasCurrentTriangulation(field.id));
  const visibleReportCoverage = reportCoverage?.school === overviewSchoolCode && reportCoverage.text === report ? reportCoverage : null;

  function checkReportTriangulation() {
    if (!staleReportFields.length) return true;
    setExportStatus(`Triangulação por atualizar: ${staleReportFields.map(field => field.section).join(", ")}. No menu Triangulação, atualize localmente (sem API) ou com IA antes de redigir. A minuta existente foi preservada.`);
    return false;
  }

  function recordReportCoverage(text: string, values: Record<string, string>, excludedSections: string[], excerpts: number | null) {
    const included = new Set(fields.filter(field => hasCurrentTriangulation(field.id) && !excludedSections.includes(field.section)).map(field => field.id));
    setReportCoverage({ school: overviewSchoolCode, text, input: reportInputKey(values),
      viaNarratives: validatedReportRecords.filter(item => included.has(item.fieldId)).length, excerpts });
  }

  function generateReport() {
    if (reportLocked) return;
    if (!checkReportTriangulation()) { setView("relatorio"); return; }
    const completedNarratives = { ...buildNarratives(evidence, indicatorApplicability), ...narratives };
    const comparisons = academicComparisonsFromMatrixTreatments(evidence, statisticalTreatments, statisticalRecords);
    const academicRecords = evidence.filter((record) => record.fieldId === "res-acad" && record.validated);
    const academicRevision = evidenceRevision(evidence, "res-acad");
    const academicOutdated = academicRecords.length > 0 && triangulationRevisions["res-acad"] !== academicRevision;
    const academicComparisonsMissing = comparisons.some((comparison) => !containsAcademicComparison(completedNarratives["res-acad"] || "", comparison));

    // A minuta local tem de poder ser gerada sem obrigar a uma chamada à API.
    // Quando o InfoEscolas acrescenta ou atualiza evidências em 5.4.1,
    // recompomos apenas este campo localmente e preservamos as restantes
    // narrativas já revistas pela equipa.
    if (academicOutdated || academicComparisonsMissing) {
      completedNarratives["res-acad"] = ensureAcademicComparisonsInNarrative(
        composeFieldNarrative(getField("res-acad"), academicRecords, indicatorApplicability),
        comparisons,
      );
    }
    setNarratives(completedNarratives);
    const localReport = buildReport(evidence, completedNarratives, indicatorApplicability);
    const academicSection = structuredAcademicNarrative(comparisons, completedNarratives["res-acad"] || "");
    let text: string;
    try {
      text = preserveProtectedReportFields(normalizeAcronyms(replaceAcademicSectionInReport(localReport, academicSection)),
        protectedReportFields(report, fieldRevisions, false));
    } catch (error) {
      setExportStatus(error instanceof Error ? error.message : "Não foi possível preservar os campos revistos.");
      return;
    }
    setReport(text);
    recordReportCoverage(text, completedNarratives, [], null);
    setExportStatus(academicOutdated || academicComparisonsMissing
      ? "Minuta local gerada. A narrativa de 5.4.1 foi sincronizada automaticamente com as evidências validadas do InfoEscolas, sem utilizar a API."
      : "Minuta local gerada sem utilizar a API.");
    setChangesPending(true);
    setView("relatorio");
  }

  function refreshNarratives() {
    const validated = evidence.filter((record) => record.validated);
    const refreshed = buildNarratives(validated, indicatorApplicability);
    const comparisons = requiredAcademicComparisons(validated);
    if (refreshed["res-acad"] && comparisons.length) {
      refreshed["res-acad"] = ensureAcademicComparisonsInNarrative(refreshed["res-acad"], comparisons);
    }
    const completedFieldIds = new Set(fields.filter((field) => validated.some((record) => record.fieldId === field.id)).map((field) => field.id));
    const synchronizedEvidence = markEvidenceAsTriangulated(evidence, completedFieldIds);
    setEvidence(synchronizedEvidence);
    setNarratives(refreshed);
    setTriangulationRevisions(Object.fromEntries(fields
      .filter((field) => validated.some((record) => record.fieldId === field.id))
      .map((field) => [field.id, evidenceRevision(synchronizedEvidence, field.id)])));
    setAiTriangulationStatus(`${validated.length} evidência(s) validada(s) atualizada(s) localmente. A triangulação está sincronizada com a Matriz; pode rever as narrativas e gerar o Relatório sem utilizar a API.`);
    setChangesPending(true);
  }

  async function suggestIndicatorsWithAi() {
    const selectedFields = indicatorFieldId === "all" ? fields : [getField(indicatorFieldId)];
    const selectedFieldIds = new Set(selectedFields.map((field) => field.id));
    const records = evidence.filter((record) => selectedFieldIds.has(record.fieldId) && record.validated);
    if (!records.length) {
      setIndicatorSuggestionStatus("Não existem evidências validadas no âmbito selecionado.");
      return;
    }
    if (records.length > 160) {
      setIndicatorSuggestionStatus(`Existem ${records.length} evidências validadas. Para evitar uma análise global incompleta, selecione os campos individualmente e faça a associação por partes.`);
      return;
    }
    const scope = indicatorFieldId === "all" ? `os ${selectedFields.length} campos` : `o campo ${selectedFields[0].section}`;
    if (!window.confirm(`Esta operação utiliza IA e faz uma única chamada à API para propor indicadores para ${records.length} evidência(s) de ${scope}. As propostas só contam para a cobertura depois da sua confirmação. Pretende continuar?`)) return;
    setAiSuggestingIndicators(true);
    setIndicatorSuggestionStatus(`Associação assistida para ${scope} em curso · 1 chamada…`);
    setIndicatorSuggestions([]);
    setIndicatorDrafts({});
    try {
      const indicators = selectedFields.flatMap((field) => (indicatorLabels[field.id] ?? []).map((label, index) => ({
        id: indicatorId(field.id, index), fieldId: field.id, label,
        applicability: indicatorApplicability[indicatorId(field.id, index)] ?? "Aplicável",
      })));
      const response = await fetch("/api/suggest-indicators", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fields: selectedFields, evidence: records, indicators }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || payload?.ok === false) throw new Error(payload?.error || `O servidor devolveu o estado ${response.status}.`);
      const allowedIds = new Set(indicators.filter((item) => item.applicability !== "Não aplicável").map((item) => item.id));
      const recordIds = new Set(records.map((item) => item.id));
      const suggestions: IndicatorSuggestion[] = (Array.isArray(payload?.suggestions) ? payload.suggestions : [])
        .filter((item: any) => recordIds.has(Number(item?.evidenceId)) && allowedIds.has(String(item?.indicatorId)))
        .map((item: any) => ({
          evidenceId: Number(item.evidenceId),
          indicatorId: String(item.indicatorId),
          justification: String(item.justification || "").trim(),
          confidence: item.confidence === "Alta" ? "Alta" : "Média",
        }));
      const drafts = Object.fromEntries(records.map((record) => {
        const proposed = suggestions.filter((item) => item.evidenceId === record.id).map((item) => item.indicatorId);
        return [record.id, Array.from(new Set([...(record.indicatorIds ?? []), ...proposed]))];
      }));
      setIndicatorSuggestions(suggestions);
      setIndicatorDrafts(drafts);
      setIndicatorSuggestionStatus(`A IA propôs ${suggestions.length} associação(ões) em ${scope}. Reveja, acrescente ou retire indicadores antes de confirmar.`);
    } catch (error) {
      setIndicatorSuggestionStatus(`${error instanceof Error ? error.message : "Não foi possível propor indicadores."} Não foi feita repetição automática paga.`);
    } finally {
      setAiSuggestingIndicators(false);
    }
  }

  function toggleIndicatorDraft(evidenceId: number, id: string) {
    setIndicatorDrafts((current) => {
      const linked = current[evidenceId] ?? [];
      return { ...current, [evidenceId]: linked.includes(id) ? linked.filter((value) => value !== id) : [...linked, id] };
    });
  }

  function confirmIndicatorDrafts() {
    const ids = new Set(Object.keys(indicatorDrafts).map(Number));
    if (!ids.size) return;
    setEvidence((current) => current.map((record) => ids.has(record.id) ? { ...record, indicatorIds: indicatorDrafts[record.id] ?? [] } : record));
    setChangesPending(true);
    setIndicatorSuggestionStatus("Associações confirmadas pela equipa e contabilizadas na cobertura.");
    setIndicatorSuggestions([]);
    setIndicatorDrafts({});
  }

  async function triangulateFieldWithAi(field: Field) {
    const records = evidence.filter((record) => record.fieldId === field.id && record.validated);
    if (!records.length) {
      setAiTriangulationStatus(`${field.section}: não existem evidências validadas para triangular.`);
      return;
    }
    const batches = Array.from({ length: Math.ceil(records.length / 40) }, (_, index) => records.slice(index * 40, (index + 1) * 40));
    const totalCalls = batches.length + (batches.length > 1 ? 1 : 0);
    if (!window.confirm(`Esta operação utiliza IA e processará as ${records.length} evidência(s) do campo ${field.section} em ${batches.length} lote(s)${batches.length > 1 ? ", seguidos de uma síntese final entre lotes" : ""} (${totalCalls} chamada(s)). Pretende continuar?`)) return;
    setAiTriangulatingField(field.id);
    setAiTriangulationStatus(`${field.section}: triangulação por IA em curso · lote 1 de ${batches.length}…`);
    try {
      const narrativesForBatches: string[] = [];
      for (let index = 0; index < batches.length; index += 1) {
        const batch = batches[index];
        setAiTriangulationStatus(`${field.section}: triangulação por IA em curso · lote ${index + 1} de ${batches.length}…`);
        const response = await fetch("/api/triangulate-field", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ field, evidence: batch, diagnostic: fieldDiagnostic(field, batch, indicatorApplicability), mandatoryAcademicComparisons: field.id === "res-acad" ? requiredAcademicComparisons(batch) : [] }),
        });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok || payload?.ok === false) throw new Error(`Lote ${index + 1}: ${payload?.error || `o servidor devolveu o estado ${response.status}`}.`);
        const part = String(payload?.narrative || "").trim();
        if (!part) throw new Error(`Lote ${index + 1}: não foi devolvida uma narrativa.`);
        narrativesForBatches.push(part);
      }
      let integratedNarrative = narrativesForBatches.join("\n\n");
      if (narrativesForBatches.length > 1) {
        setAiTriangulationStatus(`${field.section}: cruzamento final dos ${narrativesForBatches.length} lotes…`);
        const mergeResponse = await fetch("/api/triangulate-field", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            field,
            partialNarratives: narrativesForBatches,
            diagnostic: fieldDiagnostic(field, records, indicatorApplicability),
            mandatoryAcademicComparisons: field.id === "res-acad" ? requiredAcademicComparisons(records) : [],
          }),
        });
        const mergePayload = await mergeResponse.json().catch(() => ({}));
        if (!mergeResponse.ok || mergePayload?.ok === false) throw new Error(`Síntese final: ${mergePayload?.error || `o servidor devolveu o estado ${mergeResponse.status}`}.`);
        integratedNarrative = String(mergePayload?.narrative || "").trim();
      }
      const narrative = ensureAcademicComparisonsInNarrative(integratedNarrative, field.id === "res-acad" ? requiredAcademicComparisons(records) : []);
      if (!narrative) throw new Error("A IA não devolveu uma narrativa utilizável.");
      const synchronizedEvidence = markEvidenceAsTriangulated(evidence, new Set([field.id]));
      setEvidence(synchronizedEvidence);
      setNarratives((current) => ({ ...current, [field.id]: narrative }));
      setTriangulationRevisions((current) => ({ ...current, [field.id]: evidenceRevision(synchronizedEvidence, field.id) }));
      setChangesPending(true);
      setAiTriangulationStatus(`${field.section}: todas as ${records.length} evidências foram trianguladas e cruzadas numa síntese final. Reveja e valide o texto.`);
    } catch (error) {
      setAiTriangulationStatus(`${field.section}: ${error instanceof Error ? error.message : "Não foi possível triangular."} Não foi feita repetição automática paga.`);
    } finally {
      setAiTriangulatingField("");
    }
  }

  async function triangulateAllWithAi() {
    const records = evidence.filter((record) => record.validated);
    const activeFields = fields.filter((field) => records.some((record) => record.fieldId === field.id));
    if (!records.length) {
      setAiTriangulationStatus("Não existem evidências validadas para triangular.");
      return;
    }
    const batches: { fields: Field[]; evidence: Evidence[] }[] = [];
    let batchFields: Field[] = [];
    let batchEvidence: Evidence[] = [];
    activeFields.forEach((field) => {
      const fieldRecords = records.filter((record) => record.fieldId === field.id);
      const chunks = Array.from({ length: Math.ceil(fieldRecords.length / 180) }, (_, index) => fieldRecords.slice(index * 180, (index + 1) * 180));
      chunks.forEach((chunk) => {
        if (batchEvidence.length && batchEvidence.length + chunk.length > 180) {
          batches.push({ fields: batchFields, evidence: batchEvidence });
          batchFields = [];
          batchEvidence = [];
        }
        if (!batchFields.some((item) => item.id === field.id)) batchFields.push(field);
        batchEvidence.push(...chunk);
        if (batchEvidence.length === 180) {
          batches.push({ fields: batchFields, evidence: batchEvidence });
          batchFields = [];
          batchEvidence = [];
        }
      });
    });
    if (batchEvidence.length) batches.push({ fields: batchFields, evidence: batchEvidence });
    const fieldsRequiringMerge = activeFields.filter((field) => records.filter((record) => record.fieldId === field.id).length > 180).length;
    const batchNote = batches.length > 1
      ? `, distribuídas por ${batches.length} chamadas/lotes, sem exclusão silenciosa${fieldsRequiringMerge ? `, mais ${fieldsRequiringMerge} chamada(s) de síntese final entre lotes` : ""}`
      : " numa única chamada";
    if (!window.confirm(`Esta operação utiliza IA para triangular ${records.length} evidência(s) em ${activeFields.length} campo(s)${batchNote}. As narrativas atuais desses campos serão substituídas, mas continuarão editáveis. Pretende continuar?`)) return;
    setAiTriangulatingAll(true);
    setAiTriangulationStatus(`Triangulação global em curso · lote 1 de ${batches.length}…`);
    try {
      const received: any[] = [];
      for (let index = 0; index < batches.length; index += 1) {
        const batch = batches[index];
        setAiTriangulationStatus(`Triangulação global em curso · lote ${index + 1} de ${batches.length} · ${batch.evidence.length} evidência(s)…`);
        const response = await fetch("/api/triangulate-all", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ fields: batch.fields, evidence: batch.evidence, diagnostics: Object.fromEntries(batch.fields.map((field) => [field.id, fieldDiagnostic(field, batch.evidence.filter((record) => record.fieldId === field.id), indicatorApplicability)])), mandatoryAcademicComparisons: requiredAcademicComparisons(batch.evidence) }),
        });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok || payload?.ok === false) throw new Error(`Lote ${index + 1}: ${payload?.error || `o servidor devolveu o estado ${response.status}`}.`);
        if (Array.isArray(payload?.narratives)) received.push(...payload.narratives);
        const completed = new Set((Array.isArray(payload?.narratives) ? payload.narratives : [])
          .filter((item: any) => String(item?.narrative || "").trim()).map((item: any) => String(item.fieldId)));
        const missing = batch.fields.filter(field => !completed.has(field.id));
        if (missing.length) throw new Error(`Lote ${index + 1}: faltam as narrativas de ${missing.map(field => field.section).join(", ")}.`);
      }
      const groupedReceived = received.reduce((acc: Record<string, string[]>, item: any) => {
        const fieldId = String(item?.fieldId || "");
        const value = String(item?.narrative || "").trim();
        if (!fieldId || !value) return acc;
        acc[fieldId] = [...(acc[fieldId] ?? []), value];
        return acc;
      }, {});
      const usable: Array<{ fieldId: string; narrative: string }> = [];
      for (const [fieldId, parts] of Object.entries(groupedReceived)) {
        const field = activeFields.find((item) => item.id === fieldId);
        if (!field || !parts.length) continue;
        let narrative = parts.join("\n\n");
        if (parts.length > 1) {
          const fieldRecords = records.filter((record) => record.fieldId === fieldId);
          setAiTriangulationStatus(`${field.section}: cruzamento final de ${parts.length} lotes…`);
          const mergeResponse = await fetch("/api/triangulate-field", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              field,
              partialNarratives: parts,
              diagnostic: fieldDiagnostic(field, fieldRecords, indicatorApplicability),
              mandatoryAcademicComparisons: field.id === "res-acad" ? requiredAcademicComparisons(fieldRecords) : [],
            }),
          });
          const mergePayload = await mergeResponse.json().catch(() => ({}));
          if (!mergeResponse.ok || mergePayload?.ok === false) throw new Error(`${field.section}, síntese final: ${mergePayload?.error || `o servidor devolveu o estado ${mergeResponse.status}`}.`);
          narrative = String(mergePayload?.narrative || "").trim();
        }
        if (narrative) usable.push({ fieldId, narrative });
      }
      if (!usable.length) throw new Error("A IA não devolveu narrativas utilizáveis.");
      const completedFieldIds = new Set(usable.map((item: any) => String(item.fieldId)));
      const synchronizedEvidence = markEvidenceAsTriangulated(evidence, completedFieldIds);
      setEvidence(synchronizedEvidence);
      setNarratives((current) => ({
        ...current,
        ...Object.fromEntries(usable.map((item: any) => {
          const fieldId = String(item.fieldId);
          const value = String(item.narrative).trim();
          return [fieldId, fieldId === "res-acad" ? ensureAcademicComparisonsInNarrative(value, requiredAcademicComparisons(records)) : value];
        })),
      }));
      setTriangulationRevisions((current) => ({
        ...current,
        ...Object.fromEntries(usable.map((item: any) => [String(item.fieldId), evidenceRevision(synchronizedEvidence, String(item.fieldId))])),
      }));
      setChangesPending(true);
      setBackupStatus("");
      const missing = activeFields.length - usable.length;
      setAiTriangulationStatus(missing
        ? `Foram processadas todas as ${records.length} evidências em ${batches.length} lote(s) e concluídos ${usable.length} de ${activeFields.length} campos. Reveja os ${missing} campo(s) em falta individualmente.`
        : `${usable.length} campos e todas as ${records.length} evidências foram triangulados em ${batches.length} lote(s). Reveja e valide as narrativas.`);
    } catch (error) {
      setAiTriangulationStatus(`${error instanceof Error ? error.message : "Não foi possível triangular globalmente."} As narrativas existentes foram preservadas e não houve repetição automática paga.`);
    } finally {
      setAiTriangulatingAll(false);
    }
  }

  async function downloadTeamBrief() {
    if (!overviewSchool || schoolSwitching || overviewBusy || teamBriefBusy) return;
    setTeamBriefBusy(true);
    setTeamBriefStatus("A compor a síntese…");
    try {
      const { makeTeamBrief } = await import("./team-brief");
      const availableTreatments = deduplicateStatisticalTreatments(statisticalTreatments, statisticalRecords);
      const questionnaires = availableTreatments.filter(item => item.respondentGroup && item.unit === "%");
      const infoescolas = availableTreatments.filter(item => item.evidenceUse === "academic-comparison");
      const treatedQuestionIds = new Set(questionnaires.flatMap(item => item.recordIds));
      const questionnaireRows = questionnaireSourceRows(statisticalRecords.filter(record => treatedQuestionIds.has(record.id))).filter(row => row.questions > 0);
      const coverage = new Map<string, { domain: string; source: string; available: number; considered: number | null; presented: number }>();
      const count = (domain: string, source: string, available: number, presented: number, considered: number | null = null) => {
        const key = JSON.stringify([domain, source]);
        const row = coverage.get(key) ?? { domain, source, available: 0, presented: 0, considered: null };
        row.available += available; row.presented += presented;
        if (considered !== null) row.considered = (row.considered ?? 0) + considered;
        coverage.set(key, row);
      };
      const validPoint = ({ value }: { value: number }) => Number.isFinite(value) && value >= 0 && value <= 100;
      const aggregateIds = new Set(questionnaireRows.filter(row => validPoint({ value: row.agreement })).flatMap(row => row.recordIds));
      for (const item of availableTreatments) {
        const domain = getField(item.fieldId).domain;
        if (item.respondentGroup) {
          const shown = questionnaires.includes(item) && (questionnaireRows.length
            ? item.recordIds.some(id => aggregateIds.has(id)) : item.points.some(validPoint));
          const listed = questionnaires.includes(item) && Boolean(item.strengths.length || item.improvements.length);
          count(domain, "Questionários · tratamentos", 1, Number(shown || listed));
        } else if (item.evidenceUse === "academic-comparison" || item.id.startsWith("infoescolas")) {
          count(domain, "InfoEscolas · tratamentos", 1, Number(infoescolas.includes(item) && item.points.some(validPoint)));
        }
      }
      for (const item of questionnaireComments) {
        const topic = accountQuestionTopics([item])[0];
        count(topic ? getField(topic.fieldId).domain : "Sem domínio", `Relatos · ${item.group}`, 1, Number(Boolean(topic)));
      }
      const blob = await makeTeamBrief({
        school: overviewSchool.name, code: overviewSchool.code, pending: documentCandidates.length,
        coverage,
        domains: [...new Set(fields.map(field => field.domain))].map(name => {
          const domain = conclusions.find(item => item.domain === name);
          const domainRecords = evidence.filter(item => item.validated && fields.some(field => field.id === item.fieldId && field.domain === name));
          const proposals = (pattern: RegExp) => representativeConclusionEvidence(
            domainRecords.filter(item => pattern.test(item.claim)), 3
          ).map(item => `${item.claim} (${[item.source, item.location].filter(Boolean).join(" — ")})`);
          const provisionalStrengths = proposals(/\b(?:acima da (?:média|referência)|evolução favorável|impacto positivo|melhoria comprovada|resultados positivos)\b/iu);
          const provisionalImprovements = proposals(/\b(?:abaixo da (?:média|referência)|dificuldades? (?:em|na|no)|fragilidades? (?:em|na|no)|ausência de (?:metas|monitorização)|por consolidar)\b/iu);
          return {
            name, strengths: domain?.strengths?.length ? domain.strengths : provisionalStrengths.map(item => "Pista a validar: " + item),
            improvements: domain?.improvements?.length ? domain.improvements : provisionalImprovements.map(item => "Pista a validar: " + item),
            questions: [...accountQuestionTopics(questionnaireComments).filter(item => getField(item.fieldId).domain === name)
              .map(item => `A partir de relatos (${item.group}${item.sources.size ? " · " + [...item.sources].join("; ") : ""}): ${item.question}`),
              ...fields.filter(field => field.domain === name).map(field => {
              const records = evidence.filter(item => item.validated && item.fieldId === field.id);
              const disputed = records.find(item => item.status === "Contraditória");
              const pending = records.find(item => item.status === "Por triangular");
              const focus = disputed ?? pending;
              if (!records.length) return `${field.name}: que evidências podemos recolher para apreciar este campo?`;
              if (focus) {
                const excerpt = focus.claim.length > 200 ? focus.claim.slice(0, 195).replace(/\s+\S*$/u, "") + " […]" : focus.claim;
                return `${field.name}: que outras fontes confirmam ou contrariam «${excerpt}» (${[focus.source, focus.location].filter(Boolean).join(" — ")})?`;
              }
              return `${field.name}: que resultados foram observados e que fontes independentes permitem confirmá-los?`;
            })],
            fields: fields.filter(field => field.domain === name).map(field => {
              const records = evidence.filter(item => item.validated && item.fieldId === field.id);
              const packet = reportEvidencePacket(records);
              const current = hasCurrentTriangulation(field.id);
              const reviewed = records.length && current ? (narratives[field.id] || "").trim().split(/\n\s*\n/u)[0] : "";
              const documentSources = new Set(records.filter(item => item.sourceType === "Documental").map(item => item.source)).size;
              const quantitativeSources = new Set(records.filter(item => item.sourceType === "Quantitativa").map(item => item.source)).size;
              const provisional = records.length
                ? `Leitura preliminar: ${documentSources} fonte(s) documental(is) e ${quantitativeSources} quantitativa(s) com registos validados. ${documentSources && quantitativeSources ? "As duas linhas de análise estão disponíveis; confirme a convergência ou divergência na triangulação." : "O cruzamento documental e quantitativo ainda não está sustentado pelas duas linhas de análise."}`
                : "";
              const selectedEvidence = packet.evidence.slice(0, 3);
              for (const item of evidence.filter(item => item.fieldId === field.id)) count(name, `Matriz · ${item.sourceType}`, 1, 0, Number(current && item.validated));
              for (const item of selectedEvidence) count(name, `Matriz · ${item.sourceType}`, 0, 1);
              const rows = selectedEvidence.map(item => [
                item.claim.length <= 550 ? item.claim : item.claim.slice(0, 530).replace(/\s+\S*$/u, "") + " […]",
                [item.source, item.location].filter(Boolean).join(" — "), item.status,
              ]);
              return { name: field.section + " " + field.name,
                narrative: reviewed.length > 1000 ? reviewed.slice(0, 980).replace(/\s+\S*$/u, "") + " […]" : reviewed || provisional, rows };
            }),
          };
        }),
        questionnaires: questionnaireRows.length ? [{
          title: "Concordância média por questionário", source: questionnaireRows.map((row, i) => `${i + 1}. ${row.source}`).join("; "),
          points: questionnaireRows.map((row, i) => ({ label: `${i + 1}. ${row.audience} (${row.questions} itens)`, value: row.agreement })),
        }] : questionnaires.map(item => ({ title: item.indicator, source: item.sources.join("; "), points: item.points })),
        perceptions: questionnaires.filter(item => item.strengths.length || item.improvements.length).map(item =>
          ({ group: item.respondentGroup!, strengths: item.strengths.slice(0, 3), improvements: item.improvements.slice(0, 3) })),
        infoescolas: infoescolas.map(item => ({ title: item.indicator, source: item.sources.join("; "), points: item.points })),
      });
      if (aiReportContext.current.overviewSchoolCode !== overviewSchool.code) {
        setTeamBriefStatus("A escola mudou. A síntese não foi descarregada.");
        return;
      }
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url; link.download = `Sintese-AEE-Equipa-${overviewSchool.code}.docx`; link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
      setTeamBriefStatus("Síntese Word descarregada. Confirme o conteúdo antes de partilhar com a equipa.");
    } catch (error) {
      setTeamBriefStatus(error instanceof Error ? error.message : "Não foi possível exportar a síntese.");
    } finally { setTeamBriefBusy(false); }
  }

  async function improveReportWithAi(onlyPending = false) {
    if (reportLocked || aiReportWriting || aiConclusionsWriting) return;
    if (!overviewSchoolCode || !overviewSchool) {
      setExportStatus("Na Visão Geral, selecione a escola e associe primeiro o processo ativo ao código correto.");
      return;
    }
    if (!checkReportTriangulation()) return;
    let protectedFields: Record<string, string>;
    try {
      protectedFields = protectedReportFields(report, fieldRevisions, !onlyPending && includeAcceptedAiFields);
      if (onlyPending) {
        const pending = new Set(pendingAlignment.map(item => item.domain));
        for (const field of fields.filter(field => !pending.has(field.domain))) {
          const current = reportField(report, field.section);
          if (!current?.text) throw new Error(`${field.section}: não foi possível preservar o campo já confirmado.`);
          protectedFields[field.section] = current.text;
        }
      }
    } catch (error) {
      setExportStatus(error instanceof Error ? error.message : "Não foi possível verificar os campos protegidos.");
      return;
    }
    const protectedSections = Object.keys(protectedFields);
    if (protectedSections.length === fields.length) {
      setExportStatus("Todos os campos estão protegidos. Nenhuma chamada foi efetuada. Para os reescrever, assinala a opção de inclusão expressa.");
      return;
    }
    const completedNarratives = { ...buildNarratives(evidence, indicatorApplicability), ...narratives };
    const comparisons = academicComparisonsFromMatrixTreatments(evidence, statisticalTreatments, statisticalRecords);
    const academicRecords = evidence.filter((record) => record.fieldId === "res-acad" && record.validated);
    const academicRevision = evidenceRevision(evidence, "res-acad");
    const academicOutdated = academicRecords.length > 0 && triangulationRevisions["res-acad"] !== academicRevision;
    const academicComparisonsMissing = comparisons.some((comparison) => !containsAcademicComparison(completedNarratives["res-acad"] || "", comparison));
    if (academicOutdated || academicComparisonsMissing) {
      completedNarratives["res-acad"] = ensureAcademicComparisonsInNarrative(
        completedNarratives["res-acad"] || composeFieldNarrative(getField("res-acad"), academicRecords, indicatorApplicability),
        comparisons,
      );
      setNarratives((current) => ({ ...current, "res-acad": completedNarratives["res-acad"] }));
    }
    const rawLocalDraft = report.trim() || buildReport(evidence, completedNarratives, indicatorApplicability);
    const localDraft = replaceAcademicSectionInReport(rawLocalDraft, structuredAcademicNarrative(comparisons, completedNarratives["res-acad"] || ""));
    if (!fields.some(field => completedNarratives[field.id]?.trim())) {
      setExportStatus("Valide e reveja primeiro as narrativas da triangulação.");
      return;
    }
    const prepareFields = (budget: number) => fields.map(field => {
      const records = evidence.filter(record => record.fieldId === field.id && record.validated);
      const { evidenceProfiles: _profiles, ...diagnostic } = fieldDiagnostic(field, records, indicatorApplicability);
      return {
        section: field.section, domain: field.domain, name: field.name, referents: field.referents,
        narrative: (completedNarratives[field.id] || "").trim(),
        diagnostic,
        ...reportEvidencePacket(records, budget),
      };
    });
    const domainJudgments = conclusions.map(({ domain, rating, rationale, evidenceSupport, ratingLocked, strengths, improvements }) => ({ domain, rating, rationale, evidenceSupport, ratingLocked, strengths, improvements }));
    const encodeReportRequest = (usable: ReturnType<typeof prepareFields>) => JSON.stringify({
      schoolName: overviewSchool.name,
      domainJudgments,
      narratives: usable,
      localDraft: localDraft.split(/\r?\n/u).filter(line => /^\s*5\.[1-4]\b/u.test(line)).join("\n"),
      mandatoryAcademicComparisons: comparisons,
    });
    let usable = prepareFields(Infinity);
    let requestBody = encodeReportRequest(usable);
    if (requestBody.length > 450_000) {
      usable = prepareFields(0);
      requestBody = encodeReportRequest(usable);
      if (requestBody.length <= 450_000) {
        let low = 0;
        let high = 450_000;
        while (high - low > 256) {
          const budget = Math.floor((low + high) / 2);
          const candidate = prepareFields(budget);
          const encoded = encodeReportRequest(candidate);
          if (encoded.length <= 450_000) {
            low = budget;
            usable = candidate;
            requestBody = encoded;
          } else high = budget;
        }
      }
    }
    if (requestBody.length > 450_000) {
      setExportStatus("Mesmo após compactar as evidências, as narrativas e os juízos revistos excedem o limite de uma chamada. A Matriz e a minuta foram preservadas; não houve consumo de saldo.");
      return;
    }
    const omitted = usable.reduce((sum, item) => sum + item.omitted, 0);
    const abbreviated = usable.reduce((sum, item) => sum + item.abbreviated, 0);
    const notice = omitted || abbreviated ? ` O pedido inclui as triangulações e uma seleção por campo (${omitted} extratos de fora do pedido, ${abbreviated} abreviados). A Matriz mantém-se intacta.` : "";
    const protectionNotice = protectedSections.length ? ` O texto dos campos protegidos (${protectedSections.join(", ")}) será mantido.`
      : includeAcceptedAiFields && Object.keys(fieldRevisions).length ? " Os campos com revisão aceite também poderão ser reescritos." : "";
    if (!window.confirm(`Esta operação faz 1 chamada à API para aprimorar o relatório.${protectionNotice}${notice} Pretende continuar?`)) return;
    setIncludeAcceptedAiFields(false);
    setAiReportWriting(true);
    setExportStatus(academicOutdated || academicComparisonsMissing
      ? "5.4.1 foi sincronizado com as evidências validadas. Aprimoramento do relatório por IA em curso · 1 chamada…"
      : "Aprimoramento do relatório por IA em curso · 1 chamada…");
    try {
      const response = await fetch("/api/write-report", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: requestBody,
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || payload?.ok === false) throw new Error(payload?.error || `O servidor devolveu o estado ${response.status}.`);
      const sanitized = sanitizeAcademicSectionInReport(String(payload?.report || "").trim());
      const missing = fields.filter(field => !new RegExp(`^\\s*${field.section.replaceAll(".", "\\.")}\\.?\\s+\\S`, "mu").test(sanitized));
      if (missing.length) throw new Error(`A IA não devolveu todos os campos: ${missing.map(field => field.section).join(", ")}.`);
      const academicFallback = structuredAcademicNarrative(comparisons, completedNarratives["res-acad"] || "");
      // Só recorrer à composição local quando a narrativa da IA não
      // cobre os níveis comparáveis ou volta a apresentar valores absolutos.
      const improved = preserveProtectedReportFields(
        normalizeReportTypography(normalizeAcronyms(ensureAcademicScopeCoverage(sanitized, comparisons, academicFallback))),
        protectedFields,
      );
      if (!improved) throw new Error("A IA não devolveu um relatório utilizável.");
      const problems = reportStructureIssues(improved);
      if (problems.length) throw new Error(problems.join(" "));
      if (aiReportContext.current.overviewSchoolCode !== overviewSchoolCode || aiReportContext.current.report !== report || aiReportContext.current.conclusions !== conclusions) {
        setExportStatus("A escola, a minuta ou as conclusões mudaram durante o aprimoramento. A resposta não foi aplicada.");
        return;
      }
      setReport(improved);
      recordReportCoverage(improved, completedNarratives, protectedSections,
        usable.filter(item => !protectedSections.includes(item.section)).reduce((sum, item) => sum + item.evidence.length, 0));
      setChangesPending(true);
      setBackupStatus("");
      setExportStatus(`Relatório aprimorado numa chamada.${protectionNotice && protectedSections.length ? protectionNotice : ""}${notice} A validação humana continua obrigatória.`);
    } catch (error) {
      if (!report.trim() && aiReportContext.current.overviewSchoolCode === overviewSchoolCode && aiReportContext.current.report === report) setReport(normalizeAcronyms(localDraft));
      setExportStatus(`${error instanceof Error ? error.message : "Não foi possível aprimorar o relatório."} A minuta local foi preservada e não houve repetição automática paga.`);
    } finally {
      setAiReportWriting(false);
    }
  }

  function openExportCenter(content: string, filename: string, format: "docx" | "txt", setStatus: (value: string) => void) {
    if (!content.trim()) return;
    try {
      window.localStorage.setItem("aee-export-pending", JSON.stringify({ content, filename, format, createdAt: Date.now() }));
      setStatus("A abrir o Centro de exportação…");
      window.location.assign("/exportar");
    } catch {
      setStatus("Não foi possível preparar a exportação. O navegador poderá estar a bloquear o armazenamento local necessário.");
    }
  }

  function exportStatisticalServer() {
    const selectedHere = workspaceStatisticalTreatments.filter((item) => selectedTreatmentIds.includes(item.id));
    const treatments = selectedHere.length ? selectedHere : workspaceStatisticalTreatments;
    const detail = treatments.map((item) => `${getField(item.fieldId).section}. ${item.indicator}\n${item.points.map((point) => `${point.label}: ${point.value.toLocaleString("pt-PT", { maximumFractionDigits: 1 })}${item.unit === "%" ? "%" : ""}`).join("\n")}\n${item.summary}\nFontes: ${item.sources.join("; ")}`).join("\n\n");
    const content = [questionnaireReport.trim(), detail].filter(Boolean).join("\n\nANEXO — DETALHE DO TRATAMENTO\n\n");
    openExportCenter(content, "relatorio-tratamento-estatistico-aee", "docx", setStatisticalStatus);
  }

  const domainChecks = domainOrder.map((domain, index) => {
    const key = `5.${index + 1}`;
    const domainFields = fields.filter(field => field.domain === domain);
    const conclusion = conclusions.find(item => item.domain === domain);
    return { key, domain, domainFields, conclusion, ...domainAlignment(report, domainFields, conclusion, alignment[key]) };
  });
  const pendingAlignment = domainChecks.filter(item => item.status !== "Confirmado");
  const activeAlignment = domainChecks.find(item => item.key === alignmentDomain);

  async function downloadReport() {
    if (homologated) {
      const url = URL.createObjectURL(homologated.file);
      const link = document.createElement("a");
      link.href = url; link.download = homologated.name; link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      return;
    }
    if (!report) return;
    if (pendingAlignment.length) {
      setExportStatus(`Confirma primeiro a coerência com o menu 08: ${pendingAlignment.map(item => item.domain).join("; ")}.`);
      return;
    }
    if (!overviewSchoolCode || !overviewSchool) {
      setExportStatus("Na Visão Geral, associe o trabalho à escola correta antes de exportar o relatório IGEC.");
      return;
    }
    setAiReportWriting(true);
    setExportStatus("A preparar o Word no modelo IGEC…");
    try {
      const response = await fetch("/api/export-aee-report", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ school: overviewSchool.name, county: overviewSchool.county, report, conclusions,
          metadata: { ...reportMetadata, intercalary: reportMetadata.intercalaryReason ? reportMetadata.intercalary : "" } }),
      });
      if (!response.ok) throw new Error(await response.text());
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url; link.download = `Projeto-Relatorio-AEE-${overviewSchoolCode}.docx`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
      setExportStatus("Word exportado para a escola da Visão Geral. Reveja o projeto e insira a imagem na capa, se pretendido.");
    } catch (error) {
      setExportStatus(error instanceof Error ? error.message : "Não foi possível compor o Word.");
    } finally { setAiReportWriting(false); }
  }

  async function uploadHomologated(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !overviewSchool || !overviewSchoolCode || overviewBusy || schoolSwitching || !storageHydrated || homologatedReadFailed) return;
    if (!/\.docx$/iu.test(file.name) || !file.size || file.size > 20 * 1024 * 1024) {
      setExportStatus("Seleciona um relatório Word (.docx) até 20 MB."); return;
    }
    setHomologating(true);
    setExportStatus("A ler e validar o relatório final neste navegador…");
    try {
      const text = (await extractFile(file)).map(chunk => chunk.text).join("\n\n");
      const structure = await extractValidatedReportStructure(file, text);
      const sourceSchool = structure.metadata?.school ?? "";
      const schoolMatch = homologatedSchoolMatch(sourceSchool, overviewSchool, schoolCatalog);
      if (schoolMatch !== "match") throw new Error(
        `${schoolMatch === "ambiguous" ? "O nome do Word corresponde a mais do que uma escola no catálogo." : "Não foi possível confirmar a escola."} Escola aberta: ${overviewSchool.code} · ${overviewSchool.name}. Nome no Word: ${sourceSchool || "não identificado"}.`
      );
      const extracted = extractHomologatedFields(text, fields, structure);
      const document: HomologatedReport = { ...extracted, file, name: file.name, importedAt: new Date().toISOString() };
      setHomologatedPreview({ schoolCode: overviewSchoolCode, document });
      setExportStatus("Os 12 campos e os quadros foram reconhecidos. Nenhum dado foi alterado.");
    } catch (error) {
      setExportStatus(`${error instanceof Error ? error.message : "Não foi possível validar o documento."} Nenhuma versão foi substituída.`);
    } finally { setHomologating(false); }
  }

  async function applyHomologatedPreview(close: boolean) {
    const preview = homologatedPreview;
    if (!preview || !overviewSchoolCode || preview.schoolCode !== overviewSchoolCode || overviewBusy || schoolSwitching || homologatedReadFailed || (!close && homologated)) return;
    setHomologating(true);
    try {
      const final = { ...preview.document, importedAt: new Date().toISOString() };
      if (close) {
        await writeSchoolWorkspace("homologated", overviewSchoolCode, final);
        applyHomologated(final);
      } else {
        // A importação para minuta não cria nem substitui um arquivo homologado.
        if (await readSchoolWorkspace<HomologatedReport>("homologated", overviewSchoolCode)) {
          throw new Error("Já existe uma versão fechada para esta escola. Só é possível substituí-la por outro relatório fechado.");
        }
        await createAutomaticRecoveryPoint("Antes de aplicar o Word à minuta");
        setReport(final.report);
        setNarratives(final.narratives);
        setConclusions(final.conclusions.map(item => ({ ...item, ratingLocked: false,
          rationale: "Classificação importada do Word; esta minuta permanece editável." })));
        setFieldRevisions({});
        setChangesPending(true);
      }
      setHomologatedPreview(null);
      setExportStatus(close ? "Relatório homologado guardado neste navegador. A edição está bloqueada."
        : "Os 12 campos e os quadros foram aplicados. A minuta continua editável e não foi marcada como homologada.");
    } catch (error) {
      setExportStatus(`${error instanceof Error ? error.message : "Não foi possível aplicar a importação."} A versão existente foi mantida.`);
    } finally { setHomologating(false); }
  }

  function downloadReportText() {
    if (!report) return;
    openExportCenter(report, "minuta-relatorio-aee", "txt", setExportStatus);
  }

  function generateConclusions() {
    const completedNarratives = preserveReviewedNarratives(evidence, narratives, indicatorApplicability);
    setNarratives(completedNarratives);
    setConclusions(localDomainConclusions(completedNarratives, evidence));
    setConclusionsStatus("Proposta local gerada sem utilização da API. Reveja todos os enunciados e menções.");
    setChangesPending(true);
    setView("conclusoes");
  }

  function updateConclusion(domain: string, changes: Partial<DomainConclusion>) {
    setConclusions((current) => current.map((item) => item.domain === domain ? { ...item, ...changes } : item));
    setChangesPending(true);
  }

  async function improveConclusionsWithAi(fromReport = false) {
    if (aiConclusionsWriting || aiReportWriting || reportLocked) return;
    const changed = domainChecks.filter(item => item.narrativeChanged);
    const targets = new Set((changed.length ? changed : pendingAlignment).map(item => item.domain));
    if (fromReport && (!targets.size || !report.trim() || domainChecks.some(item => targets.has(item.domain) && !item.complete))) {
      setConclusionsStatus("Os domínios a rever precisam de ter todos os campos preenchidos no relatório.");
      return;
    }
    const completedNarratives = preserveReviewedNarratives(evidence, narratives, indicatorApplicability);
    const base = conclusions.length ? conclusions : localDomainConclusions(completedNarratives, evidence);
    const payloadDomains = domainOrder.map((domain) => ({
      domain,
      assessorRating: fromReport ? conclusions.find(item => item.domain === domain)?.rating ?? null : base.find((item) => item.domain === domain)?.ratingLocked ? base.find((item) => item.domain === domain)?.rating : null,
      fields: fields.filter((field) => field.domain === domain).map((field) => {
        const records = evidence.filter((record) => record.validated && record.fieldId === field.id);
        const narrative = completedNarratives[field.id]?.trim() || composeFieldNarrative(field, records, indicatorApplicability);
        const reportText = fromReport && targets.has(domain) ? reportField(report, field.section)?.text : undefined;
        return { section: field.section, name: field.name, narrative: (reportText || narrative).slice(0, 4_500) };
      }),
      evidenceProfile: fields.filter((field) => field.domain === domain).map((field) => {
        const records = evidence.filter((record) => record.validated && record.fieldId === field.id);
        const indicatorProfile = conclusionIndicatorProfiles(field, records, indicatorApplicability);
        const compactIndicatorProfile = {
          ...indicatorProfile,
          profiles: indicatorProfile.profiles.map(({ evidence: _evidence, ...profile }) => profile),
          unlinkedEvidence: [],
        };
        const compactSourceProfiles = conclusionSourceProfiles(records).map(({ evidence: _evidence, ...profile }) => profile);
        return {
          section: field.section,
          count: records.length,
          strength: strengthFor(records),
          triangulation: triangulationFor(records),
          sourceTypes: [...new Set(records.map((record) => record.sourceType))],
          sourceFamilies: new Set(records.map(independentSourceKey).filter(Boolean)).size,
          diagnostic: fieldDiagnostic(field, records, indicatorApplicability),
          indicatorProfiles: compactIndicatorProfile,
          sourceProfiles: compactSourceProfiles,
          evaluativeBalance: conclusionEvaluativeBalance(records),
        };
      }),
      evidenceInventory: fields.filter((field) => field.domain === domain).map((field) => {
        const records = evidence.filter((record) => record.validated && record.fieldId === field.id);
        const distinct = records.filter((record, index, all) => all.findIndex((candidate) => normalizeText(candidate.claim) === normalizeText(record.claim)) === index);
        return {
        section: field.section,
        name: field.name,
        totalCount: records.length,
        records: representativeConclusionEvidence(distinct, 8)
          .map((record) => ({
            claim: record.claim.slice(0, 360),
            sourceType: record.sourceType,
            status: record.status,
            strength: record.strength,
            indicators: record.indicatorIds ?? [],
          })),
        };
      }),
    }));
    if (!payloadDomains.some((item) => item.fields.some((field) => field.narrative.trim()))) {
      setConclusionsStatus("Ainda não existem narrativas trianguladas suficientes para formular conclusões.");
      return;
    }
    const conclusionsRequestBody = JSON.stringify({ schoolName, domains: payloadDomains, fromReport });
    if (conclusionsRequestBody.length > 280_000) {
      setConclusionsStatus(`A revisão não foi enviada nem consumiu saldo: o pedido tem ${conclusionsRequestBody.length.toLocaleString("pt-PT")} caracteres e excede o limite preventivo. Consolide evidências repetidas antes de tentar novamente.`);
      return;
    }
    if (!window.confirm(fromReport
      ? `Rever as conclusões de ${[...targets].join("; ")} com base no relatório? É feita uma chamada à API; as menções e o texto do relatório ficam intactos.`
      : "Esta operação utiliza IA e faz 1 chamada à API para rever os Pontos Fortes, as Áreas de Melhoria e propor as quatro menções. Pretende continuar?")) return;
    setAiConclusionsWriting(true);
    setConclusionsStatus("Revisão por IA em curso · 1 chamada…");
    try {
      const response = await fetch("/api/write-conclusions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: conclusionsRequestBody,
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || payload?.ok === false) throw new Error(payload?.error || `O servidor devolveu o estado ${response.status}.`);
      if (!Array.isArray(payload?.conclusions) || payload.conclusions.length !== domainOrder.length ||
        !domainOrder.every(domain => payload.conclusions.some((item: DomainConclusion) => item?.domain === domain))) throw new Error("A IA não devolveu os quatro domínios esperados.");
      if (aiReportContext.current.overviewSchoolCode !== overviewSchoolCode || aiReportContext.current.report !== report || aiReportContext.current.conclusions !== conclusions) {
        setConclusionsStatus("O processo mudou durante a revisão. A resposta não foi aplicada.");
        return;
      }
      setConclusions((payload.conclusions as DomainConclusion[]).map((item): DomainConclusion | undefined => {
        const previous = base.find((candidate) => candidate.domain === item.domain);
        if (fromReport && !targets.has(item.domain)) return conclusions.find(candidate => candidate.domain === item.domain);
        const evidenceSupport = item.evidenceSupport && item.evidenceSupport !== "Por validar" ? item.evidenceSupport : "Parcialmente sustentada";
        const supportWarning = item.evidenceSupport && item.evidenceSupport !== "Por validar"
          ? String(item.supportWarning || "")
          : "A revisão foi concluída, mas a resposta não classificou explicitamente toda a sustentação probatória; confirme a fundamentação apresentada.";
        if (fromReport) {
          const registered = conclusions.find(candidate => candidate.domain === item.domain);
          return { ...item, rating: registered?.rating ?? "Por definir", ratingLocked: registered?.ratingLocked, evidenceSupport, supportWarning };
        }
        return previous?.ratingLocked
          ? { ...item, rating: previous.rating, ratingLocked: true, evidenceSupport, supportWarning }
          : { ...item, evidenceSupport, supportWarning };
      }).filter((item): item is NonNullable<typeof item> => Boolean(item)));
      setChangesPending(true);
      setBackupStatus("");
      setConclusionsStatus("Proposta revista numa única chamada. Confirme a consistência com o relatório antes de validar.");
    } catch (error) {
      setConclusionsStatus(`${error instanceof Error ? error.message : "Não foi possível rever as conclusões."} A proposta existente foi preservada e não houve repetição automática paga.`);
    } finally {
      setAiConclusionsWriting(false);
    }
  }

  function exportConclusionsWord() {
    if (!conclusions.length) return;
    openExportCenter(conclusionsExport(conclusions), "classificacoes-pontos-fortes-areas-melhoria-aee", "docx", setConclusionsStatus);
  }

  async function loadValidatedReport(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setSimplifiedWorking(true);
    setSimplifiedStatus("A extrair o texto do relatório validado…");
    try {
      const chunks = await extractFile(file);
      const text = chunks.map((item) => item.text).join("\n\n").trim();
      if (text.length < 500) throw new Error("O documento não contém texto suficiente ou necessita de OCR.");
      const isPdf = /\.pdf$/i.test(file.name);
      let structure = isPdf ? undefined : await extractValidatedReportStructure(file, text);
      let cover: { file: File; width: number; height: number } | null = null;
      if (isPdf) {
        const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
        pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/legacy/build/pdf.worker.min.mjs", import.meta.url).toString();
        const loadingTask = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
        try {
        const pdf = await loadingTask.promise;
        const pages = [];
        for (let i = 1; i <= Math.min(pdf.numPages, 15); i++) {
          const current = await pdf.getPage(i);
          const words = (await current.getTextContent()).items.filter((item) => "str" in item);
          const operators = await current.getOperatorList();
          const rules = operators.argsArray.flatMap((args, index) => {
            const bounds = operators.fnArray[index] === pdfjs.OPS.constructPath ? args?.[2] : undefined;
            return bounds?.length === 4 && bounds[3] - bounds[1] < 3 && bounds[2] - bounds[0] > 65 ? [Array.from(bounds as ArrayLike<number>)] : [];
          });
          pages.push({ words, rules });
        }
        const labels = pages.flatMap(({ words }) => {
          const lines = new Map<number, string[]>();
          for (const word of words) {
            const y = Math.round(word.transform[5]);
            lines.set(y, [...(lines.get(y) || []), word.str]);
          }
          return [...lines.values()].map((line) => line.join(" ").replace(/\s+/g, " ").trim());
        });
        structure = addValidatedMetadata(parseValidatedReportPdf(pages), text, labels);
        const page = await pdf.getPage(1);
        const ops = await page.getOperatorList();
        let matrix = [1, 0, 0, 1, 0, 0];
        const stack: number[][] = [];
        let best: { area: number; rect: number[] } | undefined;
        for (let i = 0; i < ops.fnArray.length; i++) {
          const op = ops.fnArray[i];
          if (op === pdfjs.OPS.save) stack.push(matrix);
          else if (op === pdfjs.OPS.restore) matrix = stack.pop() || matrix;
          else if (op === pdfjs.OPS.paintFormXObjectBegin) {
            stack.push(matrix);
            const formMatrix = ops.argsArray[i]?.[0];
            if (formMatrix?.length === 6) matrix = pdfjs.Util.transform(matrix, Array.from(formMatrix));
          }
          else if (op === pdfjs.OPS.paintFormXObjectEnd) matrix = stack.pop() || matrix;
          else if (op === pdfjs.OPS.transform) matrix = pdfjs.Util.transform(matrix, ops.argsArray[i]);
          else if (op === pdfjs.OPS.paintImageXObject) {
            const [a,b,c,d,x,y] = matrix;
            const width = Math.abs(a) + Math.abs(c), height = Math.abs(b) + Math.abs(d);
            const area = width * height;
            const [, , pageWidth, pageHeight] = page.view;
            if (width >= 70 && height >= 70 && width / height < 4 && height / width < 4 && area < pageWidth * pageHeight * 0.75 && (!best || area > best.area)) {
              best = { area, rect: [x + Math.min(0,a) + Math.min(0,c), y + Math.min(0,b) + Math.min(0,d), x + Math.max(0,a) + Math.max(0,c), y + Math.max(0,b) + Math.max(0,d)] };
            }
          }
        }
        if (best) {
        const viewport = page.getViewport({ scale: 2.8 });
        const [va, vb, vc, vd, vx, vy] = viewport.transform;
        const [left, bottom, right, top] = best.rect;
        const [x1, y1] = [va * left + vc * bottom + vx, vb * left + vd * bottom + vy];
        const [x2, y2] = [va * right + vc * top + vx, vb * right + vd * top + vy];
        const canvas = document.createElement("canvas");
        canvas.width = Math.ceil(Math.abs(x2 - x1));
        canvas.height = Math.ceil(Math.abs(y2 - y1));
        const context = canvas.getContext("2d");
        if (context) {
          await page.render({ canvas, canvasContext: context, viewport, transform: [1, 0, 0, 1, -Math.min(x1,x2), -Math.min(y1,y2)] }).promise;
          const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
          if (blob) cover = { file: new File([blob], "fotografia-relatorio-validado.png", { type: "image/png" }), width: canvas.width, height: canvas.height };
        }
        }
        } finally {
          await loadingTask.destroy();
        }
      } else if (file.name.toLowerCase().endsWith(".docx")) {
        const JSZip = (await import("jszip")).default;
        const zip = await JSZip.loadAsync(await file.arrayBuffer());
        const documentXml = await zip.file("word/document.xml")?.async("string") || "";
        const relationships = await zip.file("word/_rels/document.xml.rels")?.async("string") || "";
        const firstPageEnd = documentXml.search(/<w:br\b[^>]*w:type="page"/i);
        const firstPageXml = firstPageEnd > 0 ? documentXml.slice(0, firstPageEnd) : documentXml.slice(0, Math.min(documentXml.length, 180_000));
        const firstPageIds = new Set([...firstPageXml.matchAll(/r:embed="([^"]+)"/g)].map((match) => match[1]));
        const firstPageTargets = new Set([...relationships.matchAll(/<Relationship\b[^>]*Id="([^"]+)"[^>]*Target="media\/([^"]+)"[^>]*\/?>(?:<\/Relationship>)?/g)]
          .filter((match) => firstPageIds.has(match[1])).map((match) => `word/media/${match[2]}`));
        const rasterImages = Object.keys(zip.files).filter((name) => /^word\/media\/[^/]+\.(?:png|jpe?g)$/i.test(name));
        const candidates = rasterImages.filter((name) => firstPageTargets.has(name));
        let largest: { bytes: Uint8Array; name: string } | null = null;
        for (const name of candidates.length ? candidates : rasterImages) {
          const bytes = await zip.file(name)?.async("uint8array");
          if (bytes && (!largest || bytes.length > largest.bytes.length)) largest = { bytes, name };
        }
        if (largest) {
          const type = /\.png$/i.test(largest.name) ? "image/png" : "image/jpeg";
          const imageBytes = largest.bytes.slice().buffer as ArrayBuffer;
          const imageFile = new File([imageBytes], `imagem-capa-${largest.name.split("/").at(-1)}`, { type });
          const dimensions = await new Promise<{ width: number; height: number; cropped?: File }>((resolve, reject) => {
            const url = URL.createObjectURL(imageFile);
            const image = new Image();
            image.onload = async () => {
              URL.revokeObjectURL(url);
              const relationshipId = [...firstPageTargets].find((target) => target === largest?.name)
                ? [...relationships.matchAll(/<Relationship\b[^>]*Id="([^"]+)"[^>]*Target="media\/([^"]+)"[^>]*\/?>(?:<\/Relationship>)?/g)]
                  .find((match) => `word/media/${match[2]}` === largest?.name)?.[1]
                : undefined;
              const drawing = relationshipId
                ? [...firstPageXml.matchAll(/<(?:wp:inline|wp:anchor)\b[\s\S]*?<\/(?:wp:inline|wp:anchor)>/g)].find((match) => match[0].includes(`r:embed="${relationshipId}"`))?.[0]
                : undefined;
              const srcRect = drawing?.match(/<a:srcRect\b([^>]*)\/?\s*>/i)?.[1] || "";
              const cropValue = (side: string) => Number(srcRect.match(new RegExp(`\\b${side}="(\\d+)"`, "i"))?.[1] || 0) / 100000;
              const left = cropValue("l"); const top = cropValue("t"); const right = cropValue("r"); const bottom = cropValue("b");
              if (left || top || right || bottom) {
                const sourceX = Math.round(image.naturalWidth * left);
                const sourceY = Math.round(image.naturalHeight * top);
                const sourceWidth = Math.max(1, Math.round(image.naturalWidth * (1 - left - right)));
                const sourceHeight = Math.max(1, Math.round(image.naturalHeight * (1 - top - bottom)));
                const canvas = document.createElement("canvas");
                canvas.width = sourceWidth; canvas.height = sourceHeight;
                const context = canvas.getContext("2d");
                if (context) {
                  context.drawImage(image, sourceX, sourceY, sourceWidth, sourceHeight, 0, 0, sourceWidth, sourceHeight);
                  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/png"));
                  if (blob) return resolve({ width: sourceWidth, height: sourceHeight, cropped: new File([blob], "fotografia-capa-recortada.png", { type: "image/png" }) });
                }
              }
              resolve({ width: image.naturalWidth, height: image.naturalHeight });
            };
            image.onerror = () => { URL.revokeObjectURL(url); reject(new Error("A imagem da capa não pôde ser lida.")); };
            image.src = url;
          });
          cover = { file: dimensions.cropped || imageFile, width: dimensions.width, height: dimensions.height };
        }
      }
      if (!structure) throw new Error("Não foi possível ler a estrutura do relatório.");
      const sourceSchool = structure.metadata?.school;
      if (simplifiedSchool && !schoolNameMatches(sourceSchool || "", simplifiedSchool)) {
        if (sourceSchool && schoolCatalog.some((item) => schoolNameMatches(sourceSchool, item))) {
          throw new Error(`O documento pertence a «${sourceSchool}». Abra essa escola neste menu antes de o carregar.`);
        }
        if (!window.confirm(`O nome no documento (${sourceSchool || "não identificado"}) não coincide com o catálogo. Confirma que pertence a «${simplifiedSchool.name}»?`)) {
          setSimplifiedStatus("Carregamento cancelado. Os ficheiros anteriores foram mantidos.");
          return;
        }
      }
      if (simplifiedSchool && structure.metadata) {
        structure.metadata = { ...structure.metadata, school: simplifiedSchool.name };
        structure.warnings = structure.warnings.filter((warning) => warning !== "Não foi possível confirmar a identificação da unidade orgânica.");
        structure.complete = structure.warnings.length === 0;
      }
      setValidatedReportName(file.name);
      setValidatedReportText(text);
      setValidatedReportStructure(structure);
      if (validatedReportCoverPreview) URL.revokeObjectURL(validatedReportCoverPreview);
      setValidatedReportCover(cover);
      setValidatedReportCoverPreview(cover ? URL.createObjectURL(cover.file) : "");
      setValidatedReportConfirmed(false);
      setSimplifiedReports({});
      setSimplifiedStatus(`${file.name}: ${text.length.toLocaleString("pt-PT")} caracteres extraídos. ${structure.complete ? "As classificações, os pontos fortes e as áreas de melhoria foram verificados nas tabelas do relatório." : `A geração ficou bloqueada: ${structure.warnings.join(" ")}`}${cover ? " A imagem da escola foi recolhida para a capa dos templates." : " Não foi possível identificar uma imagem; confirme a capa antes da exportação."}`);
    } catch (error) {
      setSimplifiedStatus(error instanceof Error ? error.message : "Não foi possível ler o relatório.");
    } finally {
      setSimplifiedWorking(false);
    }
  }

  async function loadSimplifiedQuestionnaires(event: ChangeEvent<HTMLInputElement>) {
    const selected = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (!selected.length) return;
    setSimplifiedWorking(true);
    setSimplifiedStatus("A extrair as tabelas dos questionários…");
    try {
      const sections: string[] = [];
      for (const file of selected) {
        const chunks = await extractFile(file);
        sections.push(`FICHEIRO: ${file.name}\n${chunks.map((item) => `[${item.location}] ${item.text}`).join("\n")}`);
      }
      const combined = sections.join("\n\n").slice(0, 140_000);
      setSimplifiedQuestionnaireFiles(selected.map((file) => file.name));
      setSimplifiedQuestionnaireText(combined);
      setSimplifiedQuestionnaireAnalysis({ grupos: [] });
      setSimplifiedStatus(`${selected.length} ficheiro(s) preparado(s). Use «Analisar questionários» para calcular as tabelas.`);
    } catch (error) {
      setSimplifiedStatus(error instanceof Error ? error.message : "Não foi possível ler os questionários.");
    } finally {
      setSimplifiedWorking(false);
    }
  }

  async function analyzeSimplifiedQuestionnaires() {
    if (!simplifiedQuestionnaireText || simplifiedWorking) return;
    if (!window.confirm("Ler e validar matematicamente todos os questionários, sem chamada à IA?")) return;
    setSimplifiedWorking(true);
    setSimplifiedStatus("A calcular os itens de maior e menor concordância por grupo…");
    try {
      const response = await fetch("/api/analyze-simplified-questionnaires", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: simplifiedQuestionnaireText }) });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || payload?.ok === false) throw new Error(payload?.error || `O servidor devolveu o estado ${response.status}.`);
      setSimplifiedQuestionnaireAnalysis(payload.analysis ?? { grupos: [] });
      const warnings = (payload.analysis?.grupos ?? []).flatMap((group: any) => group.avisos ?? []);
      setSimplifiedStatus(`${payload.analysis?.grupos?.length ?? 0} grupo(s) analisado(s) sem IA.${warnings.length ? ` Foram assinalados ${warnings.length} aviso(s) para revisão.` : " Todos os itens passaram a validação numérica."}`);
    } catch (error) {
      setSimplifiedStatus(error instanceof Error ? error.message : "Não foi possível analisar os questionários.");
    } finally {
      setSimplifiedWorking(false);
    }
  }

  async function loadSimplifiedGraphs(event: ChangeEvent<HTMLInputElement>) {
    const selected = Array.from(event.target.files ?? []).filter((file) => /^image\/(png|jpeg)$/.test(file.type));
    event.target.value = "";
    const loaded = await Promise.all(selected.map((file) => new Promise<SimplifiedGraph>((resolve) => {
      const preview = URL.createObjectURL(file);
      const image = new Image();
      image.onload = () => resolve({ id: `${Date.now()}-${crypto.randomUUID()}`, name: file.name.replace(/\.[^.]+$/, ""), file, preview, width: image.naturalWidth, height: image.naturalHeight });
      image.onerror = () => resolve({ id: `${Date.now()}-${crypto.randomUUID()}`, name: file.name.replace(/\.[^.]+$/, ""), file, preview, width: 1200, height: 700 });
      image.src = preview;
    })));
    setSimplifiedGraphs((current) => [...current, ...loaded].slice(0, 12));
    setSimplifiedStatus(`${loaded.length} gráfico(s) acrescentado(s). Pode editar as legendas e ordenar a seleção removendo e reinserindo.`);
  }

  async function loadSimplifiedCover(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !/^image\/(png|jpeg)$/.test(file.type)) return;
    const dimensions = await new Promise<{ width: number; height: number }>((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const image = new Image();
      image.onload = () => { URL.revokeObjectURL(url); resolve({ width: image.naturalWidth, height: image.naturalHeight }); };
      image.onerror = () => { URL.revokeObjectURL(url); reject(new Error("A fotografia não pôde ser lida.")); };
      image.src = url;
    });
    if (validatedReportCoverPreview) URL.revokeObjectURL(validatedReportCoverPreview);
    setValidatedReportCover({ file, ...dimensions });
    setValidatedReportCoverPreview(URL.createObjectURL(file));
    setSimplifiedStatus("Fotografia da capa substituída. Confirme a pré-visualização antes de gerar os relatórios.");
  }

  async function generateSimplifiedReport(audience: SimplifiedAudience) {
    if (!validatedReportText || !validatedReportConfirmed || !validatedReportStructure?.complete || simplifiedWorking) {
      setSimplifiedStatus(!validatedReportText ? "Carregue primeiro o relatório técnico validado." : !validatedReportStructure?.complete ? "A estrutura do relatório não foi validada. Carregue a versão Word final, com os quadros 2, 3 e 4 completos." : "Confirme primeiro que o documento carregado corresponde à versão validada.");
      return;
    }
    if (!window.confirm(`Gerar o Relatório — ${audience === "alunos" ? "Alunos" : "Famílias"} numa chamada à IA?`)) return;
    setSimplifiedWorking(true);
    setSimplifiedStatus(`A redigir a versão para ${audience === "alunos" ? "alunos" : "famílias"}…`);
    try {
      const response = await fetch("/api/write-simplified-report", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ audience, report: validatedReportText, structure: validatedReportStructure }) });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || payload?.ok === false) throw new Error(payload?.error || `O servidor devolveu o estado ${response.status}.`);
      setSimplifiedReports((current) => ({ ...current, [audience]: payload.content }));
      setSimplifiedAudience(audience);
      setSimplifiedStatus(`Relatório para ${audience === "alunos" ? "alunos" : "famílias"} produzido. A validação humana continua obrigatória antes de exportar.`);
    } catch (error) {
      setSimplifiedStatus(error instanceof Error ? error.message : "Não foi possível gerar o relatório simplificado.");
    } finally {
      setSimplifiedWorking(false);
    }
  }

  function generateSimplifiedReportLocally(audience: SimplifiedAudience) {
    if (!validatedReportText || !validatedReportConfirmed || !validatedReportStructure?.complete) {
      setSimplifiedStatus(!validatedReportText ? "Carregue primeiro o relatório técnico validado." : !validatedReportStructure?.complete ? "A estrutura do relatório não foi validada. Carregue a versão Word final." : "Confirme primeiro que o documento carregado corresponde à versão validada.");
      return;
    }
    const content = localSimplifiedReport(validatedReportText, audience);
    content.classificacoes = validatedReportStructure.classificacoes;
    content.pontosFortes = Object.fromEntries(SIMPLIFIED_DOMAINS.map((domain) => [domain, validatedReportStructure.pontosFortes[domain].map((item) => audience === "alunos" ? simplifyForStudents(item) : item)]));
    content.areasMelhoria = Object.fromEntries(SIMPLIFIED_DOMAINS.map((domain) => [domain, validatedReportStructure.areasMelhoria[domain].map((item) => audience === "alunos" ? simplifyForStudents(item) : nominalizeImprovement(item))]));
    setSimplifiedReports((current) => ({ ...current, [audience]: content }));
    setSimplifiedAudience(audience);
    setSimplifiedStatus(`Rascunho local para ${audience === "alunos" ? "alunos" : "famílias"} criado sem chamada à IA. Reveja sobretudo a simplificação das frases e a seleção dos projetos.`);
  }

  async function buildCompleteSimplifiedPackage() {
    if (!validatedReportText || !validatedReportConfirmed || !validatedReportStructure?.complete || !simplifiedQuestionnaireText || simplifiedWorking) {
      setSimplifiedStatus(!validatedReportText ? "Carregue o relatório técnico validado." : !validatedReportStructure?.complete ? "A estrutura do relatório não foi validada. Carregue a versão Word final." : !validatedReportConfirmed ? "Confirme que o relatório corresponde à versão final validada." : "Carregue os PDF com as respostas aos questionários.");
      return;
    }
    const totalCharacters = validatedReportText.length + simplifiedQuestionnaireText.length;
    if (totalCharacters > 300_000) {
      setSimplifiedStatus(`O conjunto tem ${totalCharacters.toLocaleString("pt-PT")} caracteres e excede o limite preventivo de 300 000. Remova PDF repetidos antes de continuar.`);
      return;
    }
    if (!window.confirm("Produzir os dois relatórios, analisar os questionários, criar os gráficos e descarregar os dois Word numa única operação? Será utilizada 1 chamada à IA.")) return;
    setSimplifiedWorking(true);
    setSimplifiedStatus("Operação única em curso: a analisar questionários e a redigir as duas versões…");
    try {
      const response = await fetch("/api/build-simplified-package", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ report: validatedReportText, questionnaires: simplifiedQuestionnaireText, structure: validatedReportStructure }) });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || payload?.ok === false) throw new Error(payload?.error || `O servidor devolveu o estado ${response.status}.`);
      const packageData = payload?.package;
      if (!packageData?.alunos || !packageData?.familias || !Array.isArray(packageData?.questionarios?.grupos) || !packageData.questionarios.grupos.length) throw new Error("A resposta ficou incompleta. Não foram exportados documentos nem efetuada uma segunda chamada.");
      setSimplifiedReports({ alunos: packageData.alunos, familias: packageData.familias });
      setSimplifiedQuestionnaireAnalysis(packageData.questionarios);
      setSimplifiedGraphs((current) => {
        current.filter((graph) => graph.audience).forEach((graph) => URL.revokeObjectURL(graph.preview));
        return current.filter((graph) => !graph.audience);
      });
      setSimplifiedStatus("A preencher os dois templates Word e a atualizar os gráficos editáveis…");
      await exportSimplifiedReport("alunos", packageData.alunos, packageData.questionarios, []);
      await exportSimplifiedReport("familias", packageData.familias, packageData.questionarios, []);
      setSimplifiedStatus(`Operação concluída: 1 chamada à IA apenas para os textos; ${packageData.questionarios.grupos.length} questionário(s) calculado(s) sem IA; dois templates Word preenchidos.`);
    } catch (error) {
      setSimplifiedStatus(error instanceof Error ? error.message : "Não foi possível produzir o pacote completo.");
    } finally {
      setSimplifiedWorking(false);
    }
  }

  function updateSimplifiedList(audience: SimplifiedAudience, section: "pontosFortes" | "areasMelhoria", domain: string, value: string) {
    setSimplifiedReports((current) => {
      const content = current[audience];
      if (!content) return current;
      return { ...current, [audience]: { ...content, [section]: { ...content[section], [domain]: value.split("\n").map((item) => item.trim()).filter(Boolean) } } };
    });
  }

  async function exportSimplifiedReport(audience: SimplifiedAudience, contentOverride?: SimplifiedReportContent, analysisOverride?: any, graphsOverride?: SimplifiedGraph[]) {
    const content = contentOverride ?? simplifiedReports[audience];
    if (!content || (simplifiedWorking && !contentOverride)) return;
    if (!contentOverride) setSimplifiedWorking(true);
    setSimplifiedStatus("A compor o documento Word com o template e os gráficos…");
    try {
      const analysis = analysisOverride ?? simplifiedQuestionnaireAnalysis;
      const graphs = (graphsOverride ?? simplifiedGraphs).filter((graph) => !graph.audience || graph.audience === audience);
      const form = new FormData();
      form.append("audience", audience);
      const reportSchool = simplifiedSchool?.name || validatedReportStructure?.metadata?.school;
      if (!reportSchool) throw new Error("Volte a carregar o relatório técnico para confirmar a identificação da escola.");
      form.append("school", reportSchool);
      form.append("content", JSON.stringify(content));
      form.append("questionnaireAnalysis", JSON.stringify(analysis));
      form.append("sourceReport", validatedReportText);
      form.append("reportMetadata", JSON.stringify(validatedReportStructure?.metadata || {}));
      form.append("graphManifest", JSON.stringify(graphs.map(({ id, name, width, height }) => ({ id, name, width, height }))));
      graphs.forEach((graph) => form.append(`graph-${graph.id}`, graph.file, graph.file.name));
      if (validatedReportCover) {
        form.append("cover", validatedReportCover.file, validatedReportCover.file.name);
        form.append("coverWidth", String(validatedReportCover.width));
        form.append("coverHeight", String(validatedReportCover.height));
      }
      const response = await fetch("/api/export-simplified-report", { method: "POST", body: form });
      if (!response.ok) throw new Error(await response.text() || "Não foi possível exportar o documento.");
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `${reportSchool}-${audience}.docx`.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-zA-Z0-9_.-]+/g, "-");
      link.click();
      URL.revokeObjectURL(url);
      setSimplifiedStatus("Documento Word exportado. Confirme a paginação final e a legibilidade dos gráficos.");
    } catch (error) {
      setSimplifiedStatus(error instanceof Error ? error.message : "Não foi possível exportar o relatório.");
    } finally {
      if (!contentOverride) setSimplifiedWorking(false);
    }
  }

  const nav: { id: View; label: string; step: string }[] = [
    { id: "visao", label: "Visão geral", step: "00" },
    { id: "documentos", label: "Documentos", step: "01" },
    { id: "privacidade", label: "Privacidade", step: "02" },
    { id: "analise", label: "Análise documental", step: "03" },
    { id: "estatistica", label: "Análise estatística", step: "04" },
    { id: "evidencias", label: "Evidências", step: "05" },
    { id: "entrevistas", label: "Entrevistas", step: "06" },
    { id: "triangulacao", label: "Triangulação", step: "07" },
    { id: "conclusoes", label: "Pontos fortes e melhoria", step: "08" },
    { id: "relatorio", label: "Relatório", step: "09" },
    { id: "simplificados", label: "Relatórios simplificados", step: "10" },
    { id: "revisao", label: "Revisão de relatórios", step: "11" },
  ];

  const teamBriefReady = evidence.some(item => item.validated && item.sourceType === "Documental")
    && deduplicateStatisticalTreatments(statisticalTreatments, statisticalRecords).some(item => item.points.length > 0);
  const teamBriefAction = <div className="quality-gate">
    <strong>Síntese para a equipa</strong>
    <span>{!overviewSchool ? "Associe primeiro o processo à escola correta na Visão Geral." : !teamBriefReady
      ? "A exportação ficará disponível quando existirem evidências documentais validadas e dados estatísticos tratados."
      : "Descarregue um único Word com as evidências, propostas registadas, questões a aprofundar por domínio e gráficos disponíveis. Para incluir propostas, registe-as primeiro no menu Conclusões. A exportação não utiliza a API."}</span>
    <div className="action-row"><button type="button" className="button secondary" onClick={downloadTeamBrief}
      disabled={!overviewSchool || !teamBriefReady || !storageHydrated || schoolSwitching || overviewBusy || teamBriefBusy}>
      {teamBriefBusy ? "A exportar…" : "Descarregar síntese Word"}
    </button>{teamBriefStatus && <span role="status">{teamBriefStatus}</span>}</div>
  </div>;

  return (
    <main className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark">AEE</span>
          <div><strong>Plataforma de análise</strong><small>Piloto privado · dados fictícios</small></div>
        </div>
        <nav aria-label="Fluxo de trabalho">
          {nav.map((item) => (
            <button key={item.id} className={view === item.id ? "nav-item active" : "nav-item"}
              disabled={(!storageHydrated || reportLocked) && !["visao", "relatorio", "simplificados", "revisao"].includes(item.id)} onClick={() => setView(item.id)}>
              <span>{item.step}</span>{item.label}
            </button>
          ))}
        </nav>
        <div className="privacy-card">
          <span className="privacy-dot" />
          <strong>Modo local</strong>
          <p>Os ficheiros são lidos neste navegador. Excertos só entram na matriz depois de análise e promoção explícita.</p>
        </div>
      </aside>

      <section className="workspace" inert={schoolSwitching}>
        <header className="topbar">
          <div>
            <p className="eyebrow">{view === "revisao" ? "Revisão independente" : "Processo de demonstração"}</p>
            <div className="process-title-row">
              {view === "revisao" ? <strong>Projeto de relatório carregado</strong> : view === "simplificados" ? <strong>{simplifiedSchool?.name || "Relatórios simplificados"}</strong> : overviewSchool ? <strong>{overviewSchool.name}</strong> : <input className="process-name" value={schoolName} onChange={(event) => { setSchoolName(event.target.value); setChangesPending(true); }} aria-label="Nome da escola ou agrupamento" />}
              <span>· Avaliação externa</span>
            </div>
          </div>
          <div className="top-actions">
            <span className="badge">Versão {APP_BUILD}</span>
            <span className="badge safe">Privado</span>
            {view !== "simplificados" && view !== "revisao" && <><div className={changesPending ? "update-state pending" : "update-state"}>
              <small>{changesPending ? "Triangulação automática" : "Última atualização"}</small>
              <strong>{changesPending ? "Minuta por atualizar" : lastUpdated || "Ainda não efetuada"}</strong>
            </div>
            <button className="button update-button" disabled={!storageHydrated || updating || reportLocked} onClick={updateAnalysis} aria-live="polite">{!storageHydrated ? "A restaurar dados…" : homologated ? "Relatório fechado" : updating ? "A atualizar…" : "Atualizar análise"}</button>
            <button className="button secondary" disabled={!storageHydrated} onClick={saveLocal}>{saved ? "Guardado" : "Guardar localmente"}</button>
            <button className="button secondary" onClick={exportBackup}>Exportar cópia</button>
            {!reportLocked && <label className="button secondary" htmlFor="import-backup">Importar cópia</label>}
            <input id="import-backup" type="file" accept="application/json,.json" disabled={reportLocked} onChange={importBackup} hidden />
            <button className="button secondary" disabled={reportLocked} onClick={restoreAutomaticRecovery}>Restaurar anterior</button>
            <button className="button danger-ghost" disabled={homologating} onClick={() => setShowResetConfirm(true)}>Novo processo</button></>}
          </div>
        </header>

        {backupStatus && <div className="statistics-status" role="status">{backupStatus}</div>}

        {showResetConfirm && <div className="modal-backdrop" role="presentation">
          <section className="confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="reset-title">
            <p className="eyebrow">Novo processo</p>
            <h2 id="reset-title">Fechar o processo atual e começar outro?</h2>
            <p>O processo associado a um código será guardado. Os relatórios simplificados não são alterados. Antes da operação será criada uma versão automática de recuperação.</p>
            <div className="action-row"><button className="button secondary" onClick={() => setShowResetConfirm(false)}>Cancelar</button><button className="button danger" onClick={resetProcess}>Fechar e começar outro</button></div>
          </section>
        </div>}

        {view === "visao" && <section className="view">
          <SchoolPicker area="overview" label="Escola do processo AEE" school={overviewSchool} catalog={schoolCatalog} disabled={!storageHydrated || schoolSwitching || overviewBusy} onOpen={openOverviewSchool} onLink={(school) => openOverviewSchool(school, true)} onSave={saveLocal} />
          <div className="hero-grid">
            <div className="hero-copy">
              <p className="eyebrow">Quadro de referência carregado</p>
              <h2>Da fonte ao juízo, com rastreabilidade.</h2>
              <p>A plataforma organiza o trabalho pelos quatro domínios e doze campos de análise do referencial fornecido, mantendo separadas evidência, inferência e avaliação.</p>
              <div className="action-row">{reportLocked
                ? <button className="button primary" onClick={() => setView("relatorio")}>Consultar relatório</button>
                : <><button className="button primary" onClick={() => setView(privacyReviews.length ? "privacidade" : documentCandidates.length ? "analise" : "evidencias")}>{privacyReviews.length ? "Validar privacidade" : documentCandidates.length ? "Rever análise documental" : "Abrir matriz de evidências"}</button><button className="button ghost" onClick={generateReport}>Gerar minuta</button></>}</div>
            </div>
            <div className="progress-panel">
              <span className="progress-value">{Math.round(indicatorCoverage)}%</span>
              <strong>Cobertura dos indicadores</strong>
              <div className="progress-track"><span style={{ width: `${indicatorCoverage}%` }} /></div>
              <small>{coveredIndicatorIds.size} de {applicableIndicatorIds.length} indicadores aplicáveis com evidência</small>
            </div>
          </div>

          <div className="metrics clean-metrics">
            <article><span>Cobertura</span><strong>{Math.round(indicatorCoverage)}%</strong><small>{coveredIndicatorIds.size}/{applicableIndicatorIds.length} indicadores</small></article>
            <article><span>Diversidade</span><strong>{sourceTypeCount}/4</strong><small>tipos de fonte validados</small></article>
            <article><span>Evidências</span><strong>{validatedCount}</strong><small>{evidence.length} registos no total</small></article>
            <article className={pendingCount ? "warning" : ""}><span>Por validar</span><strong>{pendingCount}</strong><small>propostas que ainda não são evidência validada</small></article>
          </div>

          {!reportLocked && storageHydrated && pendingCount > 0 && <section className="ethics-panel" aria-labelledby="pending-title">
            <div className="ethics-intro">
              <p className="eyebrow">Trabalho por concluir</p>
              <h3 id="pending-title">O que falta validar</h3>
              <p>Estes itens não entram na triangulação nem na cobertura. Só passam a evidência depois de revistos e promovidos para a Matriz.</p>
            </div>
            <ul>
              <li><strong>{pendingBreakdown.privacy} · Privacidade</strong><span>Rever e autorizar o texto antes da análise documental.</span>{pendingBreakdown.privacy > 0 && <button className="text-button" onClick={() => setView("privacidade")}>Abrir</button>}</li>
              <li><strong>{pendingBreakdown.documents} · Propostas documentais</strong><span>Confirmar afirmação, localização, campo e indicadores; depois validar e promover.</span>{pendingBreakdown.documents > 0 && <button className="text-button" onClick={() => setView("analise")}>Abrir</button>}</li>
              <li><strong>{pendingBreakdown.interviews} · Propostas testemunhais</strong><span>Rever a síntese e as reservas; depois validar e enviar para a Matriz.</span>{pendingBreakdown.interviews > 0 && <button className="text-button" onClick={() => setView("entrevistas")}>Abrir</button>}</li>
              <li><strong>{pendingBreakdown.evidence} · Registos da Matriz</strong><span>Confirmar ou eliminar os registos ainda não validados.</span>{pendingBreakdown.evidence > 0 && <button className="text-button" onClick={() => setView("evidencias")}>Abrir</button>}</li>
            </ul>
          </section>}

          <section className="ethics-panel" aria-labelledby="ethics-title">
            <div className="ethics-intro">
              <p className="eyebrow">Utilização responsável</p>
              <h3 id="ethics-title">Princípios éticos</h3>
              <p>Instrumento de apoio à análise. O juízo avaliativo e a decisão permanecem sob responsabilidade da equipa.</p>
            </div>
            <ul>
              <li><strong>Proteger</strong><span>Minimizar e anonimizar dados pessoais e sensíveis.</span></li>
              <li><strong>Validar</strong><span>Confirmar fontes, interpretações e conclusões antes de as utilizar.</span></li>
              <li><strong>Contextualizar</strong><span>Considerar contradições, limites, diversidade e possíveis enviesamentos.</span></li>
              <li><strong>Responsabilizar</strong><span>Não automatizar juízos nem decisões sobre pessoas ou escolas.</span></li>
            </ul>
          </section>

          <div className="section-heading"><div><p className="eyebrow">Estrutura oficial</p><h3>Cobertura por domínio</h3></div><span className="source-note">Referencial AEE · 3.º ciclo</span></div>
          <div className="domain-grid">
            {domainOrder.map((domain, index) => {
              const domainFields = fields.filter((field) => field.domain === domain);
              const covered = domainFields.filter((field) => evidence.some((record) => record.fieldId === field.id && record.validated)).length;
              return <article key={domain} className={`domain-card tone-${index + 1}`}>
                <span className="domain-number">0{index + 1}</span>
                <h4>{domain}</h4>
                {(() => {
                  const domainApplicable = domainFields.flatMap((field) => (indicatorLabels[field.id] ?? []).map((_, indicatorIndex) => indicatorId(field.id, indicatorIndex)))
                    .filter((id) => indicatorApplicability[id] !== "Não aplicável");
                  const domainCovered = new Set(evidence.filter((record) => record.validated && domainFields.some((field) => field.id === record.fieldId))
                    .flatMap((record) => record.indicatorIds ?? []).filter((id) => domainApplicable.includes(id)));
                  const percentage = domainApplicable.length ? (domainCovered.size / domainApplicable.length) * 100 : 0;
                  return <><p><strong>{Math.round(percentage)}%</strong> · {domainCovered.size}/{domainApplicable.length} indicadores</p><div className="mini-track"><span style={{ width: `${percentage}%` }} /></div></>;
                })()}
                <details><summary>{covered}/{domainFields.length} campos com evidência</summary><ul>{domainFields.map((field) => <li key={field.id}>{field.section} · {field.name}</li>)}</ul></details>
              </article>;
            })}
          </div>
          <div className="section-heading field-coverage-heading"><div><p className="eyebrow">Leitura detalhada</p><h3>Cobertura por campo de análise</h3><p>A percentagem representa os indicadores aplicáveis com pelo menos uma evidência validada e associada. A diversidade das fontes é apresentada separadamente.</p></div><span className="source-note">Indicadores do Quadro de Referência</span></div>
          <div className="field-coverage-grid">
            {fields.map((field) => {
              const records = evidence.filter((record) => record.fieldId === field.id && record.validated);
              const sourceTypes = new Set(records.map((record) => record.sourceType));
              const labels = indicatorLabels[field.id] ?? [];
              const applicableIds = labels.map((_, index) => indicatorId(field.id, index)).filter((id) => indicatorApplicability[id] !== "Não aplicável");
              const coveredIds = new Set(records.flatMap((record) => record.indicatorIds ?? []).filter((id) => applicableIds.includes(id)));
              const coverage = applicableIds.length ? (coveredIds.size / applicableIds.length) * 100 : 0;
              return <article className="field-coverage-card" key={field.id}>
                <div className="field-coverage-top"><span>{field.section}</span><strong>{Math.round(coverage)}%</strong></div>
                <h4>{field.name}</h4>
                <small>{field.domain}</small>
                <div className="field-track" aria-label={`${Math.round(coverage)}% de cobertura`}><span style={{ width: `${coverage}%` }} /></div>
                <div className="field-coverage-meta"><span>{coveredIds.size}/{applicableIds.length} indicadores com evidência</span><span>{sourceTypes.size}/4 tipos de fonte</span></div>
                <details className="indicator-coverage-detail"><summary>Rever aplicabilidade dos indicadores</summary>
                  <div className="indicator-coverage-list">{labels.map((label, index) => {
                    const id = indicatorId(field.id, index);
                    const linked = coveredIds.has(id);
                    const applicability = indicatorApplicability[id] ?? "Aplicável";
                    return <label key={id}><span><strong>{linked ? "Com evidência" : applicability === "Não aplicável" ? "Não aplicável" : applicability === "Por confirmar" ? "Por confirmar" : "Sem evidência"}</strong>{label}</span><select value={applicability} onChange={(event) => { setIndicatorApplicability((current) => ({ ...current, [id]: event.target.value as IndicatorApplicability })); setChangesPending(true); }}><option>Aplicável</option><option>Por confirmar</option><option>Não aplicável</option></select></label>;
                  })}</div>
                </details>
              </article>;
            })}
          </div>
        </section>}

        {view === "documentos" && <section className="view">
          <div className="page-heading"><div><p className="eyebrow">Agente 1 · Diagnóstico</p><h2>Mapa de fontes</h2><p>Os ficheiros são lidos no navegador e passam primeiro pelo Agente de Privacidade. Só o texto validado segue para análise documental.</p></div><div className="analysis-actions"><span className="badge">{files.length} documento(s) carregado(s)</span><label className="button primary file-button">Ler documentos localmente<input type="file" multiple accept=".pdf,.docx,.xls,.xlsx,.csv,.txt" onChange={handleFiles} /></label></div></div>
          <section className="limitation-panel" aria-labelledby="limitation-title">
            <div className="limitation-header">
              <div>
                <p className="eyebrow">Limite desta versão</p>
                <h3 id="limitation-title">Como ultrapassar esta limitação?</h3>
                <p>A leitura de PDF com texto, DOCX, Excel e CSV é feita localmente. As correspondências automáticas são apenas excertos candidatos e não entram diretamente nas evidências.</p>
              </div>
              <span className="security-label">Extração local · validar sempre as evidências</span>
            </div>

            <div className="solution-grid">
              <article>
                <span className="solution-step">01</span>
                <h4>Ambiente protegido</h4>
                <p>Instalar a aplicação num computador dedicado ou num servidor institucional privado, com acesso reservado à equipa autorizada.</p>
                <ul><li>Autenticação individual</li><li>Perfis e permissões</li><li>Ligação cifrada</li></ul>
              </article>
              <article>
                <span className="solution-step">02</span>
                <h4>Ficheiros e rastreabilidade</h4>
                <p>Guardar os documentos cifrados e processá-los sem os tornar públicos, mantendo a ligação entre cada evidência e a página de origem.</p>
                <ul><li>Armazenamento cifrado</li><li>OCR e extração de texto</li><li>Página, tabela e versão da fonte</li></ul>
              </article>
              <article>
                <span className="solution-step">03</span>
                <h4>Análise assistida</h4>
                <p>Enviar apenas o conteúdo necessário para um serviço de IA aprovado, com regras de retenção, auditoria e validação humana.</p>
                <ul><li>Matriz automática de evidências</li><li>Triangulação por campo</li><li>Minuta no modelo oficial</li></ul>
              </article>
            </div>

            <div className="recommendation-bar">
              <div><strong>Recomendação para começar</strong><span>Piloto local, para um único utilizador, com documentos de teste ou anonimizados.</span></div>
              <div><strong>Para processos identificáveis</strong><span>Servidor institucional, controlo de acessos, cifragem, auditoria e política de eliminação.</span></div>
            </div>
            <div className="current-behaviour"><strong>O que acontece agora?</strong><span>O texto é extraído e classificado provisoriamente. Na “Análise documental”, pode validar cada excerto através da seleção simples ou selecionar todos; a reformulação permanece disponível como opção de edição.</span></div>
          </section>
          <div className="source-list">
            {files.map((file, index) => { const analysis = fileAnalysis[file]; return <article key={`${file}-${index}`}><span className="file-icon">{file.split(".").pop()?.toUpperCase()}</span><div><strong>{file}</strong><small>{analysis ? analysis.detail : index < 3 ? "Fonte fictícia de demonstração" : "A aguardar leitura"}</small>{analysis && <span className="file-meta">{analysis.extractedChars.toLocaleString("pt-PT")} caracteres · {analysis.candidates} candidatas</span>}</div><span className={`badge file-status ${analysis?.status.toLowerCase().replaceAll(" ", "-").normalize("NFD").replace(/[\u0300-\u036f]/g, "") ?? "inventariado"}`}>{analysis?.status ?? "Demonstração"}</span></article>; })}
          </div>
        </section>}

        {view === "privacidade" && <section className="view">
          <div className="page-heading"><div><p className="eyebrow">Agente de Privacidade · Validação prévia</p><h2>Triagem e minimização de dados</h2><p>A deteção é efetuada localmente. Reveja as sinalizações e confirme a versão minimizada antes de permitir a análise documental.</p></div><span className="badge">{privacyReviews.length} por validar</span></div>
          <div className="privacy-warning"><strong>Limite da deteção automática</strong><span>Podem existir nomes, imagens, tabelas ou referências indiretas que não sejam reconhecidos. A confirmação humana é obrigatória. O texto original desta etapa permanece apenas na memória da sessão e não é incluído em “Guardar localmente”.</span></div>
          {privacyReviews.length === 0 ? <div className="empty-analysis"><strong>Não existem documentos a aguardar validação de privacidade.</strong><p>Carregue novos documentos ou prossiga para a análise documental.</p><div className="action-row"><button className="button secondary" onClick={() => setView("documentos")}>Carregar documentos</button><button className="button primary" onClick={() => setView("analise")}>Abrir análise documental</button></div></div> : <div className="privacy-review-list">
            {privacyReviews.map((review) => {
              const directCount = review.findings.filter((finding) => finding.redacted).length;
              const sensitiveCount = review.findings.filter((finding) => finding.kind === "Informação sensível").length;
              const preview = review.sanitizedChunks.map((chunk) => `${chunk.location}\n${chunk.text}`).join("\n\n").slice(0, 5000);
              return <article className="privacy-review-card" key={review.source}>
                <div className="privacy-review-head"><div><p className="eyebrow">Documento em memória</p><h3>{review.source}</h3></div><span className={`risk-badge risk-${review.risk.toLocaleLowerCase("pt-PT")}`}>Risco {review.risk.toLocaleLowerCase("pt-PT")}</span></div>
                <div className="privacy-controls"><label>Natureza do documento<select value={review.category} onChange={(event) => updatePrivacyCategory(review.source, event.target.value as PrivacyCategory)}><option>Institucional público</option><option>Estatístico agregado</option><option>Interno</option><option>Contém dados pessoais</option></select></label><div><strong>{directCount}</strong><span>dados ocultados automaticamente</span></div><div><strong>{sensitiveCount}</strong><span>referências sensíveis a rever</span></div></div>
                {review.findings.length ? <div className="privacy-findings">{review.findings.map((finding) => <div key={finding.id}><span className={finding.redacted ? "finding-state redacted" : "finding-state review"}>{finding.redacted ? "Ocultado" : "Rever"}</span><strong>{finding.kind}</strong><code>{finding.value}</code><small>{finding.location}</small></div>)}</div> : <p className="privacy-clear">Não foram detetados identificadores diretos nem expressões sensíveis. Confirme, ainda assim, o conteúdo do documento.</p>}
                <details className="sanitized-preview"><summary>Pré-visualizar texto que seguirá para análise</summary><pre>{preview}{preview.length >= 5000 ? "\n\n[Pré-visualização limitada; a validação aplica-se ao texto completo.]" : ""}</pre></details>
                <label className="privacy-confirm"><input type="checkbox" checked={privacyConfirmed.includes(review.source)} onChange={() => setPrivacyConfirmed((current) => current.includes(review.source) ? current.filter((item) => item !== review.source) : [...current, review.source])} /><span>Verifiquei o documento e confirmo que a versão proposta não contém dados pessoais desnecessários para a avaliação.</span></label>
                <div className="action-row privacy-actions"><button className="button danger-ghost" onClick={() => discardPrivacyReview(review.source)}>Eliminar documento</button><button className="button primary" disabled={!privacyConfirmed.includes(review.source)} onClick={() => approvePrivacy(review.source)}>Validar e enviar para análise documental</button></div>
              </article>;
            })}
          </div>}
        </section>}

        {view === "analise" && <section className="view">
          <div className="page-heading"><div><p className="eyebrow">Agente 2 · Extração documental por IA</p><h2>Evidências documentais por campo e indicador</h2><p>A IA percorre o texto, extrai factos e propõe imediatamente os indicadores diretamente sustentados. A validação confirma simultaneamente a evidência e as associações revistas.</p></div><div className="analysis-actions"><span className="badge">{documentCandidates.length} evidências · {new Set(documentCandidates.flatMap((item) => item.indicatorIds ?? [])).size} indicadores detetados</span><button className="button secondary" disabled={!documentCandidates.length} onClick={toggleAllCandidates}>{allCandidatesSelected ? "Desmarcar todos" : "Selecionar todos"}</button><button className="button primary" disabled={!selectedCandidates.length} onClick={promoteCandidates}>Validar {selectedCandidates.length || ""} e promover</button></div></div>
          <div className="quality-gate"><strong>Documentos prontos para interpretação</strong><span>Apenas o texto previamente validado no Agente de Privacidade será enviado. O documento original não é transmitido nem guardado por esta etapa.</span></div>
          <div className="ai-document-list">
            {preparedDocuments.map((document) => <article className="ai-document-card" key={document.source}>
              <div><strong>{document.source}</strong><small>{document.chunks.length} secções ou páginas · {document.chunks.reduce((total, chunk) => total + chunk.text.length, 0).toLocaleString("pt-PT")} caracteres</small><span className={`ai-state ${document.status.toLowerCase().replace(" ", "-")}`}>{document.message}</span></div>
              <button className="button primary" disabled={document.status === "A analisar"} onClick={() => analyzePreparedDocument(document.source)}>{document.status === "A analisar" ? "Extração em curso…" : document.status === "Concluído" ? "Reextrair evidências" : "Extrair evidências"}</button>
            </article>)}
          </div>
          {preparedDocuments.length === 0 && documentCandidates.length === 0 && <div className="empty-analysis"><strong>Não existem documentos prontos para interpretação.</strong><p>Carregue um documento, valide a minimização dos dados na etapa Privacidade e regresse a esta área.</p><button className="button secondary" onClick={() => setView("documentos")}>Voltar aos documentos</button></div>}
          {documentCandidates.length > 0 && <><div className="quality-gate human-gate"><strong>Validação humana obrigatória</strong><span>Cada cartão corresponde a uma evidência proposta, ainda não triangulada. Reveja o facto, a localização, o campo e a reserva antes de o promover para a matriz.</span></div><div className="candidate-list">
            {documentCandidates.map((candidate) => { const field = getField(candidate.fieldId); return <article className={selectedCandidates.includes(candidate.id) ? "candidate-card selected" : "candidate-card"} key={candidate.id}>
              <label className="candidate-check"><input type="checkbox" checked={selectedCandidates.includes(candidate.id)} onChange={() => toggleCandidate(candidate.id)} /><span>Validar</span></label>
              <div className="candidate-main"><div className="original-excerpt"><strong>Excerto identificado</strong><p>{candidate.claim}</p><div className="candidate-source"><span>{candidate.source} · {candidate.location}</span></div></div>{candidate.matchedTerms.length > 0 && <div className="matched-terms">{candidate.matchedTerms.map((term) => <span key={term}>{term}</span>)}</div>}<label className="analysis-editor">Formulação analítica — opcional<textarea value={candidate.analysis} onChange={(event) => updateCandidateAnalysis(candidate.id, event.target.value)} placeholder="Se necessário, reformule ou clarifique a interpretação deste excerto antes de o validar." /><small className={candidate.analysis.trim() ? "analysis-ready" : "analysis-neutral"}>{candidate.analysis.trim() ? "Será usada a formulação editada" : "Será usado o excerto selecionado"}</small></label></div>
              <div className="candidate-classification"><label>Campo proposto<select value={candidate.fieldId} onChange={(event) => updateCandidateField(candidate.id, event.target.value)}>{fields.map((option) => <option value={option.id} key={option.id}>{option.section} · {option.name}</option>)}</select></label><small>{field.domain}</small><details className="evidence-indicators" open><summary>{candidate.indicatorIds?.length ? `${candidate.indicatorIds.length} indicador(es) proposto(s)` : "Sem indicador diretamente sustentado"}</summary>{(indicatorLabels[field.id] ?? []).map((label, index) => { const id = indicatorId(field.id, index); const linked = candidate.indicatorIds ?? []; return <label key={id}><input type="checkbox" checked={linked.includes(id)} onChange={() => { setDocumentCandidates((current) => current.map((item) => item.id === candidate.id ? { ...item, indicatorIds: linked.includes(id) ? linked.filter((value) => value !== id) : [...linked, id] } : item)); setChangesPending(true); }} /><span>{label}</span></label>; })}</details><button className="text-button danger-text" onClick={() => discardCandidate(candidate.id)}>Descartar</button></div>
            </article>; })}
          </div></>}
        </section>}

        {view === "estatistica" && <section className="view">
          <div className="page-heading"><div><p className="eyebrow">Agente 3 · Análise estatística</p><h2>Tratamento de dados quantitativos</h2><p>Trabalhe separadamente no InfoEscolas e nos ficheiros estatísticos. Em ambos os espaços, cada tratamento mostra se já está efetivamente na Matriz.</p></div><div className="analysis-actions"><span className="badge">{quantitativeEvidence.length} evidências quantitativas na Matriz</span><button className="button secondary" disabled={!workspaceStatisticalRecords.length} onClick={toggleAllStatisticalRecords}>{allStatisticalSelected ? "Desmarcar esta origem" : "Selecionar esta origem"}</button><button className="text-button danger-text" disabled={!selectedStatisticalIds.length} onClick={deleteSelectedStatisticalSources}>Eliminar origens selecionadas</button><button className="button primary" disabled={!workspaceStatisticalRecords.length} onClick={() => treatStatisticalData(statisticalWorkspace)}>Tratar dados deste espaço</button></div></div>
          <div className="quality-gate"><strong>Dois espaços independentes</strong><span>A separação evita misturar carregamento, seleção e tratamento. A convergência ocorre apenas quando usa «Enviar para a Matriz».</span><div className="action-row"><button className={statisticalWorkspace === "infoescolas" ? "button primary" : "button secondary"} onClick={() => { setStatisticalWorkspace("infoescolas"); setSelectedStatisticalIds([]); setSelectedTreatmentIds([]); setStatisticalStatus(""); }}>InfoEscolas · {statisticalRecords.filter((record) => record.dataset === "infoescolas").length} registos</button><button className={statisticalWorkspace === "general" ? "button primary" : "button secondary"} onClick={() => { setStatisticalWorkspace("general"); setSelectedStatisticalIds([]); setSelectedTreatmentIds([]); setStatisticalStatus(""); }}>Ficheiros estatísticos · {statisticalRecords.filter((record) => (record.dataset || "general") === "general").length} registos</button></div></div>
          <div className="statistics-import">
            {statisticalWorkspace === "general" ? <div className="statistics-upload"><strong>Ficheiros estatísticos</strong><p>Formatos aceites: XLS, XLSX, CSV, PDF e TXT.</p><label className="button primary file-button">Carregar dados<input type="file" multiple accept=".pdf,.xls,.xlsx,.csv,.txt" onChange={handleStatisticalFiles} /></label></div> : <div className="statistics-online"><strong>InfoEscolas ou outro endereço público</strong><p>Cole o endereço da página ou do ficheiro disponibilizado publicamente.</p><div><input type="url" value={statisticalUrl} onChange={(event) => setStatisticalUrl(event.target.value)} placeholder="https://infoescolas.medu.pt/…" /><button className="button secondary" onClick={loadStatisticalUrl}>Ler endereço público</button></div><small>Os ciclos são conservados separadamente e ordenados do 1.º ciclo ao ensino profissional.</small></div>}
          </div>
          {statisticalStatus && <div className="statistics-status" role="status">{statisticalStatus}</div>}
          {workspaceStatisticalRecords.length === 0 ? <div className="empty-analysis"><strong>Ainda não existem dados neste espaço.</strong><p>{statisticalWorkspace === "infoescolas" ? "Indique um endereço do InfoEscolas." : "Carregue um ficheiro estatístico."} Os dados só chegam à triangulação depois de tratados e enviados para a Matriz.</p></div> : <div className="statistics-list">
            {workspaceStatisticalRecords.map((record) => <article className={selectedStatisticalIds.includes(record.id) ? "statistics-card selected" : "statistics-card"} key={record.id}>
              <label className="candidate-check"><input type="checkbox" checked={selectedStatisticalIds.includes(record.id)} onChange={() => toggleStatisticalRecord(record.id)} /><span>Incluir</span></label>
              <div className="statistics-fields"><label>Indicador<input value={record.indicator} onChange={(event) => updateStatisticalRecord(record.id, { indicator: event.target.value })} /></label><label>Valor<input value={record.value} onChange={(event) => updateStatisticalRecord(record.id, { value: event.target.value })} /></label><div className="statistics-context"><strong>Contexto extraído</strong><span>{record.context}</span><small>{record.source} · {record.location}</small>{record.dataset === "infoescolas" && <small><strong>{record.evidenceUse === "academic-comparison" ? "Evidência académica · exige comparação com o nacional" : "Dado contextual · não entra automaticamente nas evidências"}</strong></small>}</div></div>
              <div className="candidate-classification"><label>Campo de análise<select value={record.fieldId} onChange={(event) => updateStatisticalRecord(record.id, { fieldId: event.target.value })}>{fields.map((field) => <option value={field.id} key={field.id}>{field.section} · {field.name}</option>)}</select></label><button className="text-button danger-text" onClick={() => { setStatisticalRecords((current) => current.filter((item) => item.id !== record.id)); setSelectedStatisticalIds((current) => current.filter((id) => id !== record.id)); }}>Descartar</button></div>
            </article>)}
          </div>}
          {workspaceStatisticalTreatments.length > 0 && <section className="treatment-panel">
            <div className="section-heading"><div><p className="eyebrow">Resultado intermédio</p><h3>Apresentação do tratamento por indicador</h3><p>Nos questionários, os dados são agregados por grupo e questões repetidas são deduplicadas. Critérios de sinalização: concordância ≥75% para ponto forte; não concordância ≥15%, “Não sei” ≥10% ou concordância &lt;60% para área de melhoria.</p></div><div className="action-row"><button className="button secondary" onClick={toggleAllTreatments}>{allTreatmentsSelected ? "Desmarcar tratamentos" : "Selecionar tratamentos"}</button><button className="button secondary" onClick={exportStatisticalServer}>Guardar Word (.docx)</button><button className="button primary" disabled={!workspaceSelectedTreatmentCount} onClick={promoteStatisticalTreatments}>Enviar para a Matriz ({workspaceSelectedTreatmentCount || ""})</button></div></div>
            {workspaceStatisticalTreatments.some((treatment) => treatment.evidenceUse === "context-only") && <div className="statistics-status" role="note"><strong>Dados de contexto:</strong> caracterizam a população ou o contexto da escola, mas não constituem, isoladamente, evidência avaliativa. Não são incluídos no envio em lote. Se forem relevantes para a interpretação, envie-os individualmente como enquadramento contextual.</div>}
            {workspaceStatisticalTreatments.some((treatment) => treatment.respondentGroup) && <QuestionnaireOverviewChart treatments={workspaceStatisticalTreatments.filter((treatment) => treatment.respondentGroup)} />}
            <div className="treatment-grid">{workspaceStatisticalTreatments.map((treatment) => { const field = getField(treatment.fieldId); const matrixState = matrixStateForTreatment(treatment); return <article className={selectedTreatmentIds.includes(treatment.id) ? "treatment-card selected" : "treatment-card"} key={treatment.id}>
              <div className="treatment-top">{treatment.evidenceUse === "context-only" ? <span className="badge">Dado de contexto</span> : <label className="check"><input type="checkbox" checked={selectedTreatmentIds.includes(treatment.id)} onChange={() => toggleTreatment(treatment.id)} />Usar tratamento</label>}<span className="badge">{matrixState}</span><span className="badge">{field.section} · {treatment.recordIds.length} registos</span></div>
              <h4>{treatment.indicator}</h4><small className="treatment-field">{field.name}</small>
              <TreatmentChart treatment={treatment} />
              {treatment.respondentGroup ? <div className="treatment-metrics questionnaire-metrics">{treatment.points.map((point) => <span key={point.label}><strong>{point.value.toLocaleString("pt-PT", { maximumFractionDigits: 1 })}%</strong>{point.label}</span>)}</div> : <div className="treatment-metrics"><span><strong>{treatment.points.length}</strong> observações</span><span><strong>{treatment.minimum?.toLocaleString("pt-PT", { maximumFractionDigits: 1 }) ?? "—"}{treatment.unit === "%" ? "%" : ""}</strong> mínimo</span><span><strong>{treatment.maximum?.toLocaleString("pt-PT", { maximumFractionDigits: 1 }) ?? "—"}{treatment.unit === "%" ? "%" : ""}</strong> máximo</span><span><strong>{treatment.average?.toLocaleString("pt-PT", { maximumFractionDigits: 1 }) ?? "—"}{treatment.unit === "%" ? "%" : ""}</strong> média</span></div>}
              {treatment.respondentGroup && <div className="findings-grid"><div><strong>Pontos fortes</strong>{treatment.strengths.length ? <ul>{treatment.strengths.map((item) => <li key={item}>{item}</li>)}</ul> : <p>Sem ponto forte global sinalizado pelo limiar de 75%.</p>}</div><div><strong>Áreas de melhoria</strong>{treatment.improvements.length ? <ul>{treatment.improvements.map((item) => <li key={item}>{item}</li>)}</ul> : <p>Sem área global sinalizada pelos limiares definidos.</p>}</div></div>}
              <label>Análise descritiva para eventual utilização como evidência<textarea value={treatment.summary} onChange={(event) => updateStatisticalTreatment(treatment.id, event.target.value)} /></label>
              <small>Fontes de base: {treatment.sources.join("; ")}</small>
              {treatment.evidenceUse === "context-only" && <div className="action-row"><button className="button secondary" disabled={matrixState === "Na Matriz · contexto"} onClick={() => promoteContextTreatment(treatment)}>{matrixState === "Na Matriz · contexto" ? "Enquadramento já na Matriz" : "Enviar como enquadramento contextual"}</button></div>}
            </article>; })}</div>
            {workspaceStatisticalTreatments.some((treatment) => treatment.respondentGroup) && <section className="questionnaire-report-panel">
              <div className="section-heading"><div><p className="eyebrow">Relatos escritos e interpretação</p><h3>Relatório analítico dos questionários</h3><p>Introduza comentários abertos por público. A classificação temática é automática e editável; só são redigidos temas sustentados pelos relatos inseridos.</p></div></div>
              <div className="comment-entry"><label>Público-alvo<select value={commentGroup} onChange={(event) => setCommentGroup(event.target.value as QuestionnaireComment["group"])}><option>Alunos</option><option>Docentes</option><option>Não docentes</option><option>Encarregados de educação</option></select></label><label>Fonte<input value={commentSource} onChange={(event) => setCommentSource(event.target.value)} placeholder="Q2 · comentários abertos" /></label><label className="comment-text">Relato ou conjunto de relatos<textarea value={commentText} onChange={(event) => setCommentText(event.target.value)} placeholder="Cole aqui o comentário relevante, sem identificação nominal…" /></label><button className="button secondary" onClick={addQuestionnaireComment}>Adicionar relato</button></div>
              {questionnaireComments.length > 0 && <div className="comment-list">{questionnaireComments.map((comment) => <article key={comment.id}><div><span className="badge">{comment.group}</span><small>{themeForComment(comment.text)} · {comment.source}</small></div><p>{comment.text}</p><button className="text-button danger-text" onClick={() => setQuestionnaireComments((current) => current.filter((item) => item.id !== comment.id))}>Remover</button></article>)}</div>}
              <div className="action-row"><button className="button primary" onClick={generateQuestionnaireAnalysis}>Produzir relatório analítico</button><button className="button secondary" disabled={!questionnaireReport} onClick={exportStatisticalServer}>Guardar Word (.docx)</button><button className="button secondary" disabled={!questionnaireReport} onClick={promoteQuestionnaireAnalysis}>Enviar síntese limpa para evidências</button></div>
              {questionnaireReport && <label className="analytic-report-editor">Narrativa analítica — editável<textarea value={questionnaireReport} onChange={(event) => { setQuestionnaireReport(event.target.value); setChangesPending(true); }} /></label>}
            </section>}
          </section>}
          {teamBriefAction}
        </section>}

        {view === "evidencias" && <section className="view">
          <div className="page-heading"><div><p className="eyebrow">Agente 4 · Matriz probatória</p><h2>Matriz de evidências</h2><p>Aqui convergem evidências documentais, quantitativas e testemunhais, mantendo a respetiva fonte e localização.</p></div><span className="badge">{visibleEvidence.length} registos · {validatedCount} validados</span></div>
          <div className="quality-gate"><strong>Confirmação da Análise estatística</strong><span>{quantitativeEvidence.length ? `${quantitativeEvidence.length} tratamento(s) quantitativo(s) encontram-se efetivamente na Matriz e podem seguir para a triangulação. A origem e o número de registos constam em cada evidência.` : "Ainda não existe qualquer tratamento estatístico na Matriz. Volte à Análise estatística, trate os dados, selecione os tratamentos e use «Enviar para a Matriz»."}</span><div className="action-row"><button className="button secondary" onClick={() => setView("estatistica")}>Voltar à Análise estatística</button><button className="button primary" disabled={!quantitativeEvidence.length} onClick={() => setView("triangulacao")}>Seguir para a triangulação</button></div></div>
          <section className="interview-review-panel">
            <div className="section-heading"><div><p className="eyebrow">Associação assistida · validação humana</p><h3>Associar evidências aos indicadores</h3><p>Use uma única chamada para todos os campos. Se precisar de corrigir apenas uma parte, pode repetir a operação para um campo específico. As sugestões só alteram a cobertura depois de confirmadas.</p></div><span className="badge auto-badge">1 chamada global</span></div>
            <div className="filters">
              <label>Âmbito da análise<select value={indicatorFieldId} onChange={(event) => { setIndicatorFieldId(event.target.value); setIndicatorSuggestions([]); setIndicatorDrafts({}); setIndicatorSuggestionStatus(""); }}><option value="all">Todos os campos de análise — recomendado</option>{fields.map((field) => <option value={field.id} key={field.id}>{field.section} · {field.name}</option>)}</select></label>
              <button className="button primary" disabled={aiSuggestingIndicators || !evidence.some((record) => record.validated && (indicatorFieldId === "all" || record.fieldId === indicatorFieldId))} onClick={suggestIndicatorsWithAi}>{aiSuggestingIndicators ? "A analisar todos os campos…" : indicatorFieldId === "all" ? "Propor todas as associações · 1 chamada" : "Reanalisar este campo · 1 chamada"}</button>
            </div>
            {indicatorSuggestionStatus && <div className="statistics-status" role="status">{indicatorSuggestionStatus}</div>}
            {Object.keys(indicatorDrafts).length > 0 && <div className="interview-candidate-list">
              {evidence.filter((record) => record.validated && indicatorDrafts[record.id] && (indicatorFieldId === "all" || record.fieldId === indicatorFieldId)).map((record) => {
                const labels = indicatorLabels[record.fieldId] ?? [];
                const linked = indicatorDrafts[record.id] ?? [];
                const proposals = indicatorSuggestions.filter((item) => item.evidenceId === record.id);
                const recordField = getField(record.fieldId);
                return <article className="interview-candidate selected" key={record.id}>
                  <div className="interview-candidate-main"><span className="badge">{recordField.section} · {recordField.name}</span><strong>{record.claim}</strong><small>{record.source} · {record.location}</small>
                    <details className="evidence-indicators" open><summary>{linked.length} indicador(es) selecionado(s) para confirmação</summary>
                      {labels.map((label, index) => {
                        const id = indicatorId(record.fieldId, index);
                        const suggestion = proposals.find((item) => item.indicatorId === id);
                        const notApplicable = indicatorApplicability[id] === "Não aplicável";
                        return <label key={id}><input type="checkbox" disabled={notApplicable} checked={linked.includes(id)} onChange={() => toggleIndicatorDraft(record.id, id)} /><span>{label}{suggestion ? ` — sugestão IA (${suggestion.confidence.toLowerCase()}): ${suggestion.justification}` : notApplicable ? " — não aplicável" : ""}</span></label>;
                      })}
                    </details>
                  </div>
                </article>;
              })}
              <div className="action-row"><button className="button secondary" onClick={() => { setIndicatorSuggestions([]); setIndicatorDrafts({}); setIndicatorSuggestionStatus("Propostas descartadas; as associações existentes foram preservadas."); }}>Descartar propostas</button><button className="button primary" onClick={confirmIndicatorDrafts}>Confirmar associações revistas</button></div>
            </div>}
          </section>
          <div className="filters">
            <label>Domínio<select value={filterDomain} onChange={(event) => setFilterDomain(event.target.value)}><option>Todos</option>{domainOrder.map((domain) => <option key={domain}>{domain}</option>)}</select></label>
            <label>Estado<select value={filterStatus} onChange={(event) => setFilterStatus(event.target.value)}><option>Todos</option><option>Confirmada</option><option>Por triangular</option><option>Contraditória</option><option>Ausente</option></select></label>
          </div>
          <div className="table-wrap"><table><thead><tr><th>Formulação analítica</th><th>Campo e indicadores</th><th>Fonte / localização</th><th>Estado</th><th>Validação</th></tr></thead><tbody>
            {visibleEvidence.map((record) => { const field = getField(record.fieldId); const linked = record.indicatorIds ?? []; return <tr key={record.id}><td><textarea className="evidence-editor" value={record.claim} onChange={(event) => { const claim = event.target.value; setEvidence((current) => current.map((item) => item.id === record.id ? { ...item, claim } : item)); setChangesPending(true); }} aria-label={`Formulação analítica — ${field.name}`} /><small>{record.sourceType} · robustez {record.strength.toLowerCase()} · edite para interpretar, não transcrever</small></td><td><strong>{field.section}</strong><small>{field.domain}<br />{field.name}</small><details className="evidence-indicators"><summary>{linked.length ? `${linked.length} indicador(es) associado(s)` : "Associar indicadores"}</summary>{(indicatorLabels[field.id] ?? []).map((label, index) => { const id = indicatorId(field.id, index); return <label key={id}><input type="checkbox" checked={linked.includes(id)} onChange={() => { setEvidence((current) => current.map((item) => item.id === record.id ? { ...item, indicatorIds: linked.includes(id) ? linked.filter((value) => value !== id) : [...linked, id] } : item)); setChangesPending(true); }} /><span>{label}</span></label>; })}</details></td><td>{record.source}<small>{record.location}</small></td><td><span className={`status ${record.status.toLowerCase().replaceAll(" ", "-").normalize("NFD").replace(/[\u0300-\u036f]/g, "")}`}>{record.status}</span></td><td><label className="check"><input type="checkbox" checked={record.validated} onChange={() => { setEvidence((current) => current.map((item) => item.id === record.id ? { ...item, validated: !item.validated } : item)); setChangesPending(true); }} />{record.validated ? "Validada" : "Pendente"}</label></td></tr>; })}
          </tbody></table></div>
        </section>}

        {view === "entrevistas" && (() => {
          const selectedAgenda = interviewAgendas.find((agenda) => agenda.id === interviewAgendaId) ?? interviewAgendas[0];
          const normalizedSearch = normalizeText(interviewPanelSearch.trim());
          const filteredPanels = selectedAgenda.panels.map((panel, index) => ({ panel, index })).filter(({ panel }) => !normalizedSearch || normalizeText(panel).includes(normalizedSearch));
          const currentQuestions = interviewQuestionDrafts.filter((item) => item.agendaId === interviewAgendaId && item.panel === interviewPanel);
          return <section className="view">
          <div className="page-heading"><div><p className="eyebrow">Agente 5 · Extração testemunhal por IA</p><h2>Evidências dos painéis</h2><p>Introduza as notas de cada painel. A IA extrai apenas evidências testemunhais para os campos pertinentes, sem formular juízos nem realizar consolidações; a equipa revê e valida antes de as enviar para a Matriz.</p></div></div>
          <div className="interview-workflow-note"><strong>Menos classificação manual</strong><span>Não é necessário dividir antecipadamente o relato pelos campos de análise. Evite apenas nomes e outros dados pessoais desnecessários.</span></div>
          <section className="agenda-browser">
            <div className="section-heading"><div><p className="eyebrow">Agenda de trabalho aplicável</p><h3>Seleção do painel entrevistado</h3><p>Escolha a tipologia da unidade orgânica. Os painéis são apresentados pela ordem prevista na respetiva agenda.</p></div><div className="action-row"><span className="badge">{selectedAgenda.panels.length} painéis</span><button className="button primary" disabled={interviewQuestionsGenerating || interviewAnalyzing} onClick={suggestAllInterviewQuestions}>{interviewQuestionsGenerating ? "A preparar guiões…" : "Gerar guiões de todos os painéis · 1 chamada"}</button></div></div>
            <div className="agenda-filters">
              <label>Grupo<select disabled={interviewAnalyzing} value={selectedAgenda.group} onChange={(event) => { const group = event.target.value as InterviewAgenda["group"]; const firstAgenda = interviewAgendas.find((agenda) => agenda.group === group); if (firstAgenda) changeInterviewContext(firstAgenda.id, firstAgenda.panels[0]); }}><option value="1">Grupo 1 — Escolas não agrupadas e estabelecimentos particulares</option><option value="2">Grupo 2 — Agrupamentos de escolas</option></select></label>
              <label>Agenda e tipologia<select disabled={interviewAnalyzing} value={selectedAgenda.id} onChange={(event) => { const agenda = interviewAgendas.find((item) => item.id === event.target.value); if (agenda) changeInterviewContext(agenda.id, agenda.panels[0]); }}>{interviewAgendas.filter((agenda) => agenda.group === selectedAgenda.group).map((agenda) => <option value={agenda.id} key={agenda.id}>Agenda {agenda.id} — {agenda.title}</option>)}</select></label>
              <label>Pesquisar painel<input type="search" value={interviewPanelSearch} onChange={(event) => setInterviewPanelSearch(event.target.value)} placeholder="Ex.: alunos, docentes, autarquia…" /></label>
            </div>
            <div className="agenda-summary"><div><span className="agenda-code">{selectedAgenda.id}</span><div><strong>Agenda {selectedAgenda.id} — {selectedAgenda.title}</strong>{selectedAgenda.subtitle && <p>{selectedAgenda.subtitle}</p>}<small>Fonte: {selectedAgenda.source}</small></div></div></div>
            {selectedAgenda.note && <div className="agenda-note"><strong>Nota operacional</strong><span>{selectedAgenda.note}</span></div>}
            <div className="panel-list" role="list" aria-label={`Painéis da Agenda ${selectedAgenda.id}`}>
              {filteredPanels.map(({ panel, index }) => { const questionCount = interviewQuestionDrafts.filter((item) => item.agendaId === selectedAgenda.id && item.panel === panel).length; return <button type="button" role="listitem" disabled={interviewAnalyzing || interviewQuestionsGenerating} className={interviewPanel === panel ? "panel-option selected" : "panel-option"} key={`${selectedAgenda.id}-${index}`} onClick={() => { changeInterviewContext(selectedAgenda.id, panel); window.setTimeout(() => document.getElementById("interview-notes")?.focus(), 0); }}><span>{index + 1}</span><strong>{panel}</strong><small>{questionCount ? `${questionCount} questões` : interviewPanel === panel ? "Selecionado" : "Sem guião"}</small></button>; })}
              {!filteredPanels.length && <div className="empty-panel-search">Nenhum painel corresponde à pesquisa nesta agenda.</div>}
            </div>
          </section>
          <div className="interview-import-card">
            <div className="selected-panel-banner"><span>Agenda {selectedAgenda.id}</span><div><small>Painel selecionado</small><strong>{interviewPanel}</strong></div></div>
            <section className="interview-guide">
              <div className="section-heading"><div><p className="eyebrow">Preparação contextualizada</p><h3>Guião de questões do painel</h3><p>As perguntas cruzam documentos analisados, localizações disponíveis, questionários e comentários. Constituem pistas de inquirição, não conclusões probatórias.</p></div><div className="action-row"><button className="button secondary" disabled={interviewQuestionsGenerating || interviewAnalyzing} onClick={addManualInterviewQuestion}>Adicionar questão manual</button><button className="button secondary" disabled={interviewQuestionsGenerating || interviewAnalyzing} onClick={suggestInterviewQuestions}>{interviewQuestionsGenerating ? "A preparar…" : currentQuestions.length ? "Refazer sugestões com IA · 1 chamada" : "Sugerir questões com IA · 1 chamada"}</button></div></div>
              <button type="button" className="button secondary" disabled={!questionnaireComments.length || interviewQuestionsGenerating || interviewAnalyzing} onClick={addQuestionsFromAccounts}>Inserir questões dos relatos · sem API</button>
              {interviewQuestionsStatus && <div className="statistics-status" role="status">{interviewQuestionsStatus}</div>}
              {currentQuestions.length > 0 && <div className="interview-question-list">
                {currentQuestions.map((item, index) => { const field = getField(item.fieldId); return <article className="interview-question" key={item.id}>
                  <div className="interview-question-top"><span>{index + 1}</span><label>Campo<select value={item.fieldId} onChange={(event) => updateInterviewQuestion(item.id, { fieldId: event.target.value })}>{fields.map((option) => <option value={option.id} key={option.id}>{option.section} · {option.name}</option>)}</select></label><button className="text-button danger-text" onClick={() => setInterviewQuestionDrafts((current) => current.filter((question) => question.id !== item.id))}>Remover</button></div>
                  <label>Questão<textarea id={`interview-question-${item.id}`} value={item.question} onChange={(event) => updateInterviewQuestion(item.id, { question: event.target.value })} placeholder="Escreva a questão a colocar ao painel…" /></label>
                  <label>Referências para preparação <small>(uma por linha; opcional)</small><textarea className="question-reference-editor" value={item.references.join("\n")} onChange={(event) => updateInterviewQuestion(item.id, { references: event.target.value.split("\n").map((value) => value.trim()).filter(Boolean) })} placeholder="Documento, página/secção, questionário ou comentário…" /></label>
                  {item.rationale && <small><strong>Finalidade:</strong> {item.rationale}</small>}
                  <label>Resposta / notas do painel<textarea className="question-answer" value={item.answer} onChange={(event) => updateInterviewQuestion(item.id, { answer: event.target.value })} placeholder="Registe a resposta, exemplos concretos, divergências e elementos a confirmar…" /></label>
                </article>; })}
                <div className="interview-guide-actions"><small>{currentQuestions.filter((item) => item.question.trim() && item.answer.trim()).length} de {currentQuestions.length} respostas registadas</small><button className="button primary" onClick={transferInterviewAnswers}>Transferir respostas para as notas completas</button></div>
              </div>}
            </section>
            <label className="interview-full-text">Notas completas ou síntese global da entrevista<textarea id="interview-notes" value={interviewText} onChange={(event) => setInterviewText(event.target.value)} placeholder="Cole aqui as notas da entrevista, sem identificação nominal. A organização por campos será proposta automaticamente…" /></label>
            <div className="interview-import-actions"><small>{interviewText.trim().length.toLocaleString("pt-PT")} caracteres</small><button className="button primary" disabled={interviewAnalyzing || interviewText.trim().length < 40} onClick={analyzeInterviewNotes}>{interviewAnalyzing ? "A analisar…" : "Analisar relato integralmente"}</button></div>
          </div>
          {interviewAnalysisStatus && <div className="statistics-status" role="status">{interviewAnalysisStatus}</div>}
          {interviewCandidates.length > 0 && <section className="interview-review-panel">
            <div className="section-heading"><div><p className="eyebrow">Validação humana obrigatória</p><h3>Evidências testemunhais propostas</h3><p>Reveja a afirmação, o campo, a natureza e a reserva. Uma declaração do painel permanece por triangular, mesmo depois de validada.</p></div><div className="action-row"><button className="button secondary" onClick={toggleAllInterviewCandidates}>{interviewCandidates.every((item) => selectedInterviewCandidates.includes(item.id)) ? "Desmarcar todas" : "Selecionar todas"}</button><button className="button primary" disabled={!selectedInterviewCandidates.length} onClick={promoteInterviewCandidates}>Validar e enviar ({selectedInterviewCandidates.length})</button></div></div>
            <div className="interview-candidate-list">{interviewCandidates.map((candidate) => { const field = getField(candidate.fieldId); return <article className={selectedInterviewCandidates.includes(candidate.id) ? "interview-candidate selected" : "interview-candidate"} key={candidate.id}>
              <label className="candidate-check"><input type="checkbox" checked={selectedInterviewCandidates.includes(candidate.id)} onChange={() => toggleInterviewCandidate(candidate.id)} /><span>Validar</span></label>
              <div className="interview-candidate-main"><div className="interview-source-lock"><strong>{candidate.agendaId ? `Agenda ${candidate.agendaId}` : "Agenda não registada (proposta anterior à v74)"}</strong><span>{candidate.panel}</span></div><label>Afirmação testemunhal<textarea value={candidate.synthesis} onChange={(event) => updateInterviewCandidate(candidate.id, { synthesis: event.target.value })} /></label><small>{candidate.location} · {candidate.nature}</small>{candidate.reservations.length > 0 && <div className="interview-detail warning"><strong>Reserva ou necessidade de triangulação</strong><ul>{candidate.reservations.map((item) => <li key={item}>{item}</li>)}</ul></div>}</div>
              <div className="candidate-classification"><label>Campo proposto<select value={candidate.fieldId} onChange={(event) => updateInterviewCandidate(candidate.id, { fieldId: event.target.value })}>{fields.map((option) => <option value={option.id} key={option.id}>{option.section} · {option.name}</option>)}</select></label><small>{field.domain}</small><button className="text-button danger-text" onClick={() => { setInterviewCandidates((current) => current.filter((item) => item.id !== candidate.id)); setSelectedInterviewCandidates((current) => current.filter((id) => id !== candidate.id)); }}>Descartar</button></div>
            </article>; })}</div>
          </section>}
          {interviews.length > 0 && <section className="validated-interviews"><div className="section-heading"><div><p className="eyebrow">Histórico validado</p><h3>Sínteses já integradas</h3></div></div><div className="interview-list">{interviews.map((item) => { const field = getField(item.fieldId); return <article key={item.id}><div><span className="badge">{item.agendaId ? `Agenda ${item.agendaId} · ` : ""}{item.panel}</span><small>{field.section} · {field.name}</small></div><p>{item.summary}</p></article>; })}</div></section>}
          <style jsx>{`
            .agenda-browser { margin: 1.2rem 0; padding: 1.25rem; border: 1px solid #dce5e1; border-radius: 18px; background: linear-gradient(145deg, #ffffff 0%, #f5faf8 100%); }
            .agenda-filters { display: grid; grid-template-columns: 1.15fr 1.15fr .7fr; gap: .85rem; margin: 1rem 0; }
            .agenda-summary { padding: 1rem; border-radius: 14px; background: #123c33; color: white; }
            .agenda-summary > div { display: flex; gap: .9rem; align-items: center; }
            .agenda-summary p, .agenda-summary small { margin: .2rem 0 0; color: #dcebe6; }
            .agenda-code { display: grid; place-items: center; min-width: 3rem; height: 3rem; border-radius: 12px; background: #dff2e8; color: #123c33; font-weight: 800; }
            .agenda-note { display: flex; gap: .75rem; margin-top: .75rem; padding: .8rem 1rem; border-left: 4px solid #d29a2e; border-radius: 8px; background: #fff8e9; color: #694d15; }
            .panel-list { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: .65rem; margin-top: 1rem; }
            .panel-option { display: grid; grid-template-columns: 2.2rem 1fr auto; gap: .7rem; align-items: center; width: 100%; padding: .8rem; border: 1px solid #dbe3e0; border-radius: 12px; background: white; color: inherit; text-align: left; cursor: pointer; transition: border-color .15s, box-shadow .15s, transform .15s; }
            .panel-option:hover { border-color: #588b79; box-shadow: 0 5px 18px rgba(24, 68, 55, .09); transform: translateY(-1px); }
            .panel-option > span { display: grid; place-items: center; width: 2rem; height: 2rem; border-radius: 50%; background: #edf4f1; color: #315f50; font-weight: 700; }
            .panel-option > small { color: #66736f; white-space: nowrap; }
            .panel-option.selected { border-color: #1e6b56; box-shadow: inset 0 0 0 1px #1e6b56; background: #eff8f4; }
            .panel-option.selected > span { background: #1e6b56; color: white; }
            .empty-panel-search { grid-column: 1 / -1; padding: 1.2rem; border: 1px dashed #bdc9c5; border-radius: 12px; text-align: center; color: #66736f; }
            .selected-panel-banner { display: flex; gap: .8rem; align-items: center; padding: .8rem 1rem; border-radius: 12px; background: #edf6f2; }
            .selected-panel-banner > span { padding: .35rem .55rem; border-radius: 8px; background: #1e6b56; color: white; font-size: .8rem; font-weight: 800; }
            .selected-panel-banner div { display: grid; gap: .15rem; }
            .interview-source-lock { display: grid; gap: .15rem; margin-bottom: .7rem; padding: .65rem .75rem; border-left: 3px solid #1e6b56; border-radius: 7px; background: #edf6f2; }
            .interview-source-lock span { color: #42554f; font-size: .88rem; }
            .interview-guide { margin: 1rem 0 1.25rem; padding: 1rem; border: 1px solid #dce5e1; border-radius: 14px; background: #fbfdfc; }
            .interview-question-list { display: grid; gap: .85rem; margin-top: 1rem; }
            .interview-question { display: grid; gap: .7rem; padding: 1rem; border: 1px solid #dbe4e0; border-radius: 12px; background: white; }
            .interview-question-top { display: grid; grid-template-columns: 2rem minmax(0, 1fr) auto; gap: .75rem; align-items: end; }
            .interview-question-top > span { display: grid; place-items: center; width: 2rem; height: 2rem; border-radius: 50%; background: #1e6b56; color: white; font-weight: 800; }
            .interview-question textarea { min-height: 5rem; }
            .interview-question textarea.question-answer { min-height: 7rem; }
            .interview-question textarea.question-reference-editor { min-height: 4rem; }
            .question-references { padding: .65rem .8rem; border-left: 3px solid #c38b25; border-radius: 7px; background: #fff8e9; }
            .question-references ul { margin: .35rem 0 0; padding-left: 1.2rem; }
            .interview-guide-actions { display: flex; align-items: center; justify-content: space-between; gap: 1rem; }
            @media (max-width: 900px) { .agenda-filters, .panel-list { grid-template-columns: 1fr; } .panel-option { grid-template-columns: 2.2rem 1fr; } .panel-option > small { display: none; } }
          `}</style>
        </section>; })()}

        {view === "triangulacao" && <section className="view">
          <div className="page-heading"><div><p className="eyebrow">Agente 6 · Cruzamento de fontes</p><h2>Triangulação e narrativa avaliativa</h2><p>A opção recomendada cruza todos os campos e divide automaticamente volumes elevados em lotes. A operação por campo fica disponível para correções pontuais.</p></div><div className="action-row"><span className="badge auto-badge">Só evidência validada</span><button className="button secondary" onClick={refreshNarratives}>Atualizar localmente · sem API</button><button className="button primary" disabled={aiTriangulatingAll || Boolean(aiTriangulatingField) || !validatedCount} onClick={triangulateAllWithAi}>{aiTriangulatingAll ? "A triangular todos…" : validatedEvidenceCount > 180 ? `Triangular com IA · ${triangulationBatchCount}+ lotes` : "Triangular todos os campos com IA · 1 chamada"}</button></div></div>
          <div className="statistics-status" role="status"><strong>Volume da operação:</strong> {files.length} documento(s) carregado(s) · {evidence.length} evidência(s) na Matriz · {validatedEvidenceCount} validada(s) e consideradas na triangulação · {pendingEvidenceCount} pendente(s), que não serão consideradas. {validatedEvidenceCount > 180 ? `A triangulação com IA será dividida automaticamente em ${triangulationBatchCount} ou mais lotes de até 180 evidências, respeitando os campos; nenhuma evidência validada será excluída silenciosamente.` : "O volume atual cabe numa chamada global à IA."}</div>
          {aiTriangulationStatus && <div className="statistics-status" role="status">{aiTriangulationStatus}</div>}
          <div className="narrative-guidance"><strong>Do dado ao juízo</strong><span>As narrativas são propostas de trabalho editáveis. Reveja o alcance, confirme as referências e não transforme previsão, atividade ou testemunho isolado em impacto demonstrado.</span></div>
          <div className="triangulation-grid narrative-grid">
            {fields.map((field) => {
              const records = evidence.filter((record) => record.fieldId === field.id && record.validated);
              const waiting = evidence.filter((record) => record.fieldId === field.id && !record.validated).length;
              const strength = strengthFor(records);
              const types = new Set(records.map((record) => record.sourceType));
              const narrative = narratives[field.id] ?? composeFieldNarrative(field, records);
              const triangulationOutdated = Boolean(narrative.trim()) && triangulationRevisions[field.id] !== evidenceRevision(evidence, field.id);
              return <article key={field.id}>
                <div className="tri-top"><span>{field.section}</span><span className={`strength ${strength.toLowerCase()}`}>{strength}</span></div>
                <h3>{field.name}</h3><small>{field.domain}</small>
                {triangulationOutdated && <div className="statistics-status" role="status"><strong>Triangulação desatualizada.</strong> A Matriz mudou depois desta narrativa; repita a triangulação antes de atualizar o Relatório.</div>}
                <div className="tri-stats"><span><strong>{records.length}</strong> validadas</span><span><strong>{types.size}</strong> tipos de fonte</span><span><strong>{waiting}</strong> pendentes</span></div>
                <button className="button secondary" disabled={!records.length || aiTriangulatingAll || Boolean(aiTriangulatingField)} onClick={() => triangulateFieldWithAi(field)}>{aiTriangulatingField === field.id ? "A triangular…" : "Refazer apenas este campo · 1 chamada"}</button>
                <label className="narrative-editor">Síntese avaliativa<textarea value={narrative} onChange={(event) => { setNarratives((current) => ({ ...current, [field.id]: event.target.value })); setChangesPending(true); }} /></label>
                <div className="source-evidence"><strong>Base probatória</strong>{records.length ? <ul>{records.map((record) => <li key={record.id}>{record.source} · {record.location} · {record.status}</li>)}</ul> : <span>Lacuna documental: preparar pedido de evidência e questões para os painéis.</span>}</div>
              </article>;
            })}
          </div>
        </section>}

        {view === "relatorio" && (() => {
          if (homologatedPreview?.schoolCode === overviewSchoolCode) {
            const preview = homologatedPreview.document;
            return <section className="view">
              <div className="page-heading"><div><p className="eyebrow">Importação por confirmar</p><h2>Validar os 12 campos em conjunto</h2>
                <p>{preview.name} · Consulta opcional dos campos. A versão atual só muda depois de aplicares a importação.</p></div></div>
              {exportStatus && <div className="export-status" role="status">{exportStatus}</div>}
              <div className="action-row">
                <button className="button primary" disabled={homologating} onClick={() => void applyHomologatedPreview(true)}>Validar e fechar relatório</button>
                {!homologated && <button className="button secondary" disabled={homologating} onClick={() => void applyHomologatedPreview(false)}>Aplicar sem fechar</button>}
                <button className="button secondary" disabled={homologating} onClick={() => {
                  setHomologatedPreview(null); setExportStatus("Importação descartada. A versão anterior não foi alterada.");
                }}>Descartar importação</button>
              </div>
              {homologated && <p>Já existe uma versão fechada: a nova importação só a pode substituir como relatório homologado.</p>}
              {preview.conclusions.map(item => <details className="narrative-guidance" key={item.domain}><summary>{item.domain} · {item.rating}</summary>
                <p><b>Pontos fortes</b></p><ul>{item.strengths.map((text, index) => <li key={index}>{text}</li>)}</ul>
                <p><b>Áreas de melhoria</b></p>{item.improvements.length ? <ul>{item.improvements.map((text, index) => <li key={index}>{text}</li>)}</ul> : <p>Nenhuma indicada.</p>}
              </details>)}
              {fields.map(field => <details className="narrative-guidance" key={field.id}><summary>{field.section} · {field.name}</summary>
                <div className="report-field-comparison">
                  <div><b>Texto atual</b><p style={{whiteSpace: "pre-wrap"}}>{reportField(report, field.section)?.text || "Sem texto na minuta."}</p></div>
                  <div><b>Texto extraído</b><p style={{whiteSpace: "pre-wrap"}}>{preview.narratives[field.id]}</p></div>
                </div>
              </details>)}
            </section>;
          }
          const uploadDisabled = !storageHydrated || !overviewSchool || overviewBusy || schoolSwitching || homologatedReadFailed;
          const upload = <section className="homologated-upload" aria-labelledby="homologated-upload-title">
            <div>
              <p className="eyebrow">Arquivo do relatório</p>
              <h3 id="homologated-upload-title">{homologated ? "Substituir a versão homologada" : "Relatório final homologado"}</h3>
              <p>Seleciona um Word (.docx) até 20 MB. Os 12 campos abrem em pré-visualização para uma única confirmação.</p>
              {!overviewSchool && <p><strong>Primeiro, associa a escola na Visão Geral.</strong></p>}
            </div>
            <button type="button" className="button primary homologated-upload-button" disabled={uploadDisabled}
              onClick={() => homologatedInput.current?.click()}>
              <svg aria-hidden="true" width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 16V4m-5 5 5-5 5 5M4 16v4h16v-4"/></svg>
              {homologating ? "A ler o Word…" : homologated ? "Carregar novo relatório homologado" : "Carregar relatório final homologado"}
            </button>
            <input ref={homologatedInput} type="file" hidden accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
              onChange={uploadHomologated} disabled={uploadDisabled} />
          </section>;
          if (homologated) return <section className="view">
            <div className="page-heading"><div><p className="eyebrow">Versão final · só de leitura</p><h2>Relatório final homologado</h2>
              <p>{homologated.name} · Carregado em {new Date(homologated.importedAt).toLocaleString("pt-PT")}. O Word original fica guardado neste navegador.</p></div>
              <div className="action-row"><button className="button secondary" onClick={downloadReport}>Descarregar Word homologado</button></div>
            </div>
            {upload}
            {exportStatus && <div className="export-status" role="status">{exportStatus}</div>}
            <p>Para atualizar o relatório, carrega outro Word homologado. Antes de substituir, a plataforma verifica a escola e lê novamente os campos e os quadros.</p>
            {homologated.conclusions.map(item => <details className="narrative-guidance" key={item.domain}><summary>{item.domain} · {item.rating}</summary>
              <p><b>Pontos fortes</b></p><ul>{item.strengths.map((text, index) => <li key={index}>{text}</li>)}</ul>
              <p><b>Áreas de melhoria</b></p>{item.improvements.length ? <ul>{item.improvements.map((text, index) => <li key={index}>{text}</li>)}</ul> : <p>Nenhuma indicada.</p>}
            </details>)}
            {fields.map(field => <details className="narrative-guidance" key={field.id}><summary>{field.section} · {field.name}</summary>
              <p style={{ whiteSpace: "pre-wrap" }}>{homologated.narratives[field.id]}</p>
            </details>)}
          </section>;
          const review = report ? reviewReport(report, fields.map(({ section, domain, id }) => ({ section, domain, fieldId: id })), evidence, conclusions) : null;
          return <section className="view">
          <div className="page-heading"><div><p className="eyebrow">Agente 7 · Redação avaliativa</p><h2>Projeto de relatório AEE</h2><p>Escola da Visão Geral: <strong>{overviewSchool?.name || "por associar"}</strong>. Reveja as menções e os juízos antes de exportar. O aprimoramento por IA é opcional.</p></div><div className="action-row"><button className="button secondary" disabled={aiReportWriting} onClick={generateReport}>Gerar minuta local · sem API</button><button className="button primary" disabled={aiReportWriting} onClick={() => improveReportWithAi()}>{aiReportWriting ? "A processar…" : "Aprimorar com IA · 1 chamada"}</button><button className="button secondary" disabled={!report || aiReportWriting} onClick={downloadReport}>Descarregar Word · modelo IGEC</button><button className="button secondary" disabled={!report} onClick={downloadReportText}>Guardar texto (.txt)</button></div></div>
          <div className="source-note" aria-live="polite">
            <strong>Cobertura probatória do relatório</strong>
            <p>Matriz: {evidence.length} registos disponíveis · {validatedReportRecords.length} validados com campo de análise · {validatedReportRecords.filter(item => hasCurrentTriangulation(item.fieldId)).length} abrangidos pela triangulação atual.</p>
            {staleReportFields.length > 0 && <p>Campos com triangulação por atualizar: {staleReportFields.map(field => field.section).join(", ")}.</p>}
            {!homologated && visibleReportCoverage ? <p>Na geração deste texto: {visibleReportCoverage.viaNarratives} registos abrangidos pelas sínteses dos campos redigidos{visibleReportCoverage.excerpts !== null ? ` e ${visibleReportCoverage.excerpts} extratos únicos enviados diretamente à IA para esses campos (as contagens sobrepõem-se)` : ""}. {visibleReportCoverage.input === reportInputKey(narratives) ? "A base de triangulação continua atual." : "A base de redação mudou depois da geração."} A contagem não equivale a citações no texto.</p>
              : <p>{homologated ? "Relatório homologado importado: não é possível determinar automaticamente os registos usados na sua redação." : "Sem contagem confirmada para esta versão. A contagem é registada nesta sessão quando a minuta é gerada ou aprimorada."}</p>}
          </div>
          {exportStatus && <div className="export-status" role="status">{exportStatus}</div>}
          {upload}
          <fieldset disabled={!storageHydrated || reportLocked} style={{ border: 0, padding: 0, minWidth: 0 }}>
          {report.trim() && <section className="narrative-guidance" aria-label="Coerência com as conclusões">
            <h3>Coerência entre o relatório e as conclusões</h3>
            <p>{pendingAlignment.length ? "A plataforma detetou domínios por confirmar. Revê apenas os que mudaram e confirma em conjunto antes de exportar." : "O relatório e as conclusões correspondem à versão confirmada pela equipa."}</p>
            <ul>{domainChecks.map(item => <li key={item.key}>
              <strong>{item.domain}</strong> — {item.status}{item.conclusionsChanged && item.narrativeChanged ? " e relatório alterado" : ""}{" "}
              <button type="button" className="button secondary" onClick={() => setAlignmentDomain(alignmentDomain === item.key ? "" : item.key)}>Conferir domínio</button>
              {alignmentDomain === item.key && <>
                <p>Menção: <strong>{item.conclusion?.rating || "Por definir"}</strong>. {item.conclusion?.rationale}</p>
                <ul>{item.items.map((entry, index) => <li key={index}>{entry.label}: {entry.text}</li>)}</ul>
                {item.sections.map(field => <details key={field.section}><summary>{field.section} · Ver narrativa</summary><p style={{whiteSpace: "pre-wrap"}}>{field.text}</p></details>)}
              </>}
            </li>)}</ul>
            {pendingAlignment.length > 0 && <div className="action-row">
              <button type="button" className="button secondary" disabled={aiReportWriting || aiConclusionsWriting || !conclusions.length} onClick={() => improveReportWithAi(true)}>Alinhar domínios pendentes com as conclusões · 1 chamada</button>
              <button type="button" className="button secondary" onClick={() => setView("conclusoes")}>Rever conclusões a partir do relatório</button>
              <button type="button" className="button primary" disabled={aiReportWriting || aiConclusionsWriting || !domainChecks.every(item => item.complete)} onClick={() => {
                if (!window.confirm("Confirma que as narrativas sustentam os pontos fortes, as áreas de melhoria e as menções dos domínios pendentes?")) return;
                setAlignment(Object.fromEntries(domainChecks.map(item => [item.key, { conclusions: item.conclusions, narrative: item.narrative }])));
                setChangesPending(true);
                setExportStatus("");
              }}>Confirmar coerência dos domínios pendentes</button>
            </div>}
          </section>}
          {report.trim() && Object.keys(fieldRevisions).length > 0 && <div className="narrative-guidance">
            <label><input type="checkbox" checked={includeAcceptedAiFields} disabled={aiReportWriting}
              onChange={event => setIncludeAcceptedAiFields(event.target.checked)} /> Incluir os campos com revisão aceite no próximo aprimoramento com IA</label>
            <p>Por defeito, «Aprimorar com IA» mantém o texto atual desses campos: {Object.keys(fieldRevisions).sort().join(", ")}.</p>
          </div>}
          <details className="narrative-guidance"><summary>Dados para o Word: introdução, constituição e Anexo 1</summary>
            <p>Preencha apenas dados confirmados. Estes campos de exportação são temporários e não entram na cópia de segurança.</p>
            <div className="analysis-grid">
              {([["schools", "Constituição · uma linha por estabelecimento: Nome | níveis/ciclos"],
                ["visited", "Estabelecimentos visitados"], ["observed", "Estabelecimentos onde houve observação"],
                ["methods", "Metodologia da visita · dados, datas e grupos inquiridos"],
                ["characterization", "Anexo 1 · Caracterização: uma linha por registo, até quatro colunas separadas por |"]] as const).map(([key, label]) =>
                <label key={key}>{label}<textarea rows={2} value={reportMetadata[key] || ""} onChange={event => updateReportMetadata(key, event.target.value)}/></label>)}
            </div>
            <p>O nome e o concelho são preenchidos a partir da escola ativa. Para completar a tabela, use, por exemplo, «Data da constituição | ano», «Oferta formativa | Nível/Ciclo | Crianças/alunos (N.º) | Grupos/turmas (N.º)», «Ação social escolar | Escalão | Número | %» e «Recursos humanos | Categoria | Número». Os questionários e o InfoEscolas podem fundamentar os juízos, mas não são exportados como anexos.</p>
            <label>Avaliação intercalar · decisão da equipa<select value={reportMetadata.intercalaryReason || ""} onChange={event => updateReportMetadata("intercalaryReason", event.target.value)}>
              <option value="">Não incluir proposta</option><option value="deterioração">Deterioração do serviço educativo</option><option value="resultados insuficientes">Resultados insuficientes</option>
            </select></label>
            {reportMetadata.intercalaryReason && <label>Proposta · indique os domínios em causa, sem data para a avaliação<textarea rows={2} value={reportMetadata.intercalary || ""} onChange={event => updateReportMetadata("intercalary", event.target.value)}/></label>}
          </details>
          {report.trim() && <ReportFieldEditor key={`${overviewSchoolCode || schoolName}:${alignmentDomain}`} report={report} fields={activeAlignment?.domainFields ?? fields} history={fieldRevisions}
            disabled={aiReportWriting || schoolSwitching}
            onChange={(nextReport, section, revision) => {
              setReport(nextReport);
              setFieldRevisions(current => {
                const next = { ...current };
                if (revision) next[section] = revision; else delete next[section];
                return next;
              });
              setChangesPending(true);
              setExportStatus("");
            }} />}
          <div className="report-layout">
            <aside><strong>Controlo de qualidade</strong>{review && <>
              {(review.structure.length + review.checks.length) > 0
                ? <ul>{[...review.structure, ...review.checks].map(issue => <li key={issue}>{issue}</li>)}</ul>
                : <p>A verificação automática não encontrou alertas.</p>}
              </>}<p>A equipa confirma a correspondência entre evidências, juízos e classificações.</p></aside>
            <textarea value={report} onChange={(event) => { setReport(event.target.value); setChangesPending(true); }} placeholder="Selecione “Gerar minuta” para produzir um texto organizado a partir das evidências atuais." aria-label="Minuta do relatório" />
          </div>
          </fieldset>
        </section>; })()}

        {view === "revisao" && <DraftAuditPanel extract={extractFile} />}

        {view === "simplificados" && (() => {
          const content = simplifiedReports[simplifiedAudience];
          const simplifiedDomains = ["Autoavaliação", "Liderança e Gestão", "Prestação do Serviço Educativo", "Resultados"];
          return <section className="view simplified-reports-view">
            <div className="page-heading"><div><p className="eyebrow">Agente 9 · Comunicação dos resultados</p><h2>Relatórios simplificados</h2><p>Produza, valide e exporte as versões destinadas aos alunos e às famílias. A exportação exige redação validada pelo motor institucional atual.</p></div><span className="badge">Motor {SIMPLIFIED_MOTOR_RELEASE}</span></div>
            <div className="narrative-guidance"><strong>Condição de utilização</strong><span>O documento carregado deve ser a versão final validada pela equipa. A IA simplifica a linguagem; não reabre a avaliação nem pode alterar o sentido dos juízos.</span></div>
            <SchoolPicker area="simplified" label="Escola dos relatórios simplificados" school={simplifiedSchool} catalog={schoolCatalog} disabled={!storageHydrated || schoolSwitching || simplifiedWorking} onOpen={openSimplifiedSchool} onLink={(school) => openSimplifiedSchool(school, true)} onSave={saveSimplifiedSchool} />
            {simplifiedStatus && <p role="status">{simplifiedStatus}</p>}
            <section className="simplified-source-card">
              <div className="section-heading"><div><p className="eyebrow">1 · Fonte obrigatória</p><h3>Relatório técnico validado</h3><p>Formatos aceites: Word, PDF e texto. O conteúdo substitui qualquer minuta ainda existente na plataforma.</p></div><label className="button secondary file-button">Carregar relatório<input type="file" accept=".docx,.pdf,.txt,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain" onChange={loadValidatedReport} hidden /></label></div>
              {validatedReportName ? <><div className="uploaded-source"><div><strong>{validatedReportName}</strong><small>{validatedReportText.length.toLocaleString("pt-PT")} caracteres extraídos</small></div><label className="checkbox-line"><input type="checkbox" disabled={!validatedReportStructure?.complete} checked={validatedReportConfirmed} onChange={(event) => setValidatedReportConfirmed(event.target.checked)} /> Confirmo que corresponde ao relatório final validado</label></div>
                {validatedReportStructure && <div className={`validated-structure ${validatedReportStructure.complete ? "complete" : "incomplete"}`}><strong>{validatedReportStructure.complete ? "Estrutura probatória confirmada" : "Estrutura incompleta — geração bloqueada"}</strong>{validatedReportCoverPreview && <div className="cover-check"><img src={validatedReportCoverPreview} alt="Fotografia extraída da primeira página" /><span>Fotografia que será usada na capa. Confirme visualmente antes de gerar.</span><label className="button secondary file-button">Corrigir fotografia<input type="file" accept="image/png,image/jpeg" onChange={loadSimplifiedCover} hidden /></label></div>}{validatedReportStructure.complete ? <div className="structure-grid">{validatedReportStructure.classificacoes.map((item) => <article key={item.dominio}><span>{item.dominio}</span><b>{item.classificacao}</b><small>{validatedReportStructure.pontosFortes[item.dominio]?.length || 0} pontos fortes · {validatedReportStructure.areasMelhoria[item.dominio]?.length || 0} áreas de melhoria</small></article>)}</div> : <ul>{validatedReportStructure.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>}</div>}
              </> : <div className="empty-analysis"><strong>Nenhum relatório validado carregado.</strong><p>A geração das versões simplificadas permanece bloqueada.</p></div>}
            </section>
            <section className="simplified-source-card">
              <div className="section-heading"><div><p className="eyebrow">2 · Questionários e elementos gráficos</p><h3>Resultados a integrar nas duas versões</h3><p>Carregue apenas os questionários aplicáveis: Q1 ou Q2 para alunos e Q5 ou Q6 para famílias. A plataforma lê as tabelas, valida as percentagens e atualiza diretamente os gráficos dos templates, sem usar IA nos cálculos.</p></div><div className="action-row"><label className="button secondary file-button">Inserir gráficos manualmente<input type="file" multiple accept="image/png,image/jpeg" onChange={loadSimplifiedGraphs} hidden /></label><label className="button secondary file-button">Inserir PDF dos questionários<input type="file" multiple accept=".pdf,application/pdf" onChange={loadSimplifiedQuestionnaires} hidden /></label><button className="button secondary" disabled={!simplifiedQuestionnaireText || simplifiedWorking} onClick={analyzeSimplifiedQuestionnaires}>Validar questionários · sem IA</button></div></div>
              {simplifiedQuestionnaireFiles.length > 0 && <div className="file-chips">{simplifiedQuestionnaireFiles.map((name) => <span className="badge" key={name}>{name}</span>)}</div>}
              {Array.isArray(simplifiedQuestionnaireAnalysis?.grupos) && simplifiedQuestionnaireAnalysis.grupos.length > 0 && <div className="questionnaire-analysis-preview">{simplifiedQuestionnaireAnalysis.grupos.map((group: any) => <article key={group.grupo}><strong>{group.grupo}</strong><span>{group.maiorConcordancia?.length ?? 0} itens de maior concordância · {group.menorConcordancia?.length ?? 0} itens de menor concordância</span><details><summary>Confirmar afirmações e valores</summary><b>Maior concordância</b><ul>{(group.maiorConcordancia || []).map((item: any) => <li key={`pos-${item.numero}`}>{item.numero} · {item.total}% — {item.item}</li>)}</ul><b>Maior discordância</b><ul>{(group.menorConcordancia || []).map((item: any) => <li key={`neg-${item.numero}`}>{item.numero} · {item.total}% — {item.item}</li>)}</ul></details></article>)}</div>}
              {simplifiedGraphs.length > 0 && <div className="simplified-graph-grid">{simplifiedGraphs.map((graph) => <article key={graph.id}><img src={graph.preview} alt={graph.name} /><label>Legenda<input value={graph.name} onChange={(event) => setSimplifiedGraphs((current) => current.map((item) => item.id === graph.id ? { ...item, name: event.target.value } : item))} /></label><button className="text-button danger-text" onClick={() => { URL.revokeObjectURL(graph.preview); setSimplifiedGraphs((current) => current.filter((item) => item.id !== graph.id)); }}>Remover</button></article>)}</div>}
            </section>
            <section className="simplified-one-click">
              <div><p className="eyebrow">Percurso recomendado</p><h3>Gerar tudo com um clique</h3><p>Analisa todos os questionários, constrói automaticamente os gráficos com cores próprias para cada público, redige os dois relatórios, aplica os templates e descarrega os dois ficheiros Word.</p></div>
              <button className="button primary" disabled={!validatedReportConfirmed || !validatedReportStructure?.complete || !simplifiedQuestionnaireText || simplifiedWorking} onClick={buildCompleteSimplifiedPackage}>{simplifiedWorking ? "A produzir o pacote completo…" : "Gerar os 2 relatórios e gráficos · 1 clique · 1 chamada"}</button>
            </section>
            <section className="simplified-editor-card">
              <div className="simplified-tabs"><button className={simplifiedAudience === "alunos" ? "selected" : ""} onClick={() => setSimplifiedAudience("alunos")}>Relatório — Alunos</button><button className={simplifiedAudience === "familias" ? "selected family" : "family"} onClick={() => setSimplifiedAudience("familias")}>Relatório — Famílias</button></div>
              <div className="section-heading"><div><p className="eyebrow">3 · Redação e validação</p><h3>{simplifiedAudience === "alunos" ? "Versão para alunos" : "Versão para pais e encarregados de educação"}</h3><p>{simplifiedAudience === "alunos" ? "Linguagem clara, não infantilizada, com o que está a correr bem, o que pode melhorar e projetos interessantes." : "Linguagem acessível, com pontos fortes, áreas de melhoria, projetos e valorização do papel das famílias."}</p></div><div className="action-row"><button className="button primary" disabled={!validatedReportConfirmed || !validatedReportStructure?.complete || simplifiedWorking} onClick={() => generateSimplifiedReport(simplifiedAudience)}>{simplifiedWorking ? "A processar…" : content ? "Rever novamente com IA · 1 chamada" : "Gerar com validação institucional · 1 chamada"}</button><button className="button secondary" disabled={!content || content.generation?.version !== SIMPLIFIED_REPORT_VERSION || simplifiedWorking} onClick={() => exportSimplifiedReport(simplifiedAudience)}>Guardar Word com template</button></div></div>
              {content && content.generation?.version !== SIMPLIFIED_REPORT_VERSION && <div className="statistics-status"><strong>Exportação bloqueada:</strong> este conteúdo foi criado por um motor anterior ou pelo antigo rascunho local. Gere novamente com a versão atual.</div>}
              {!content ? <div className="empty-analysis"><strong>Esta versão ainda não foi produzida.</strong><p>O relatório para alunos e o relatório para famílias são gerados e validados separadamente.</p></div> : <div className="simplified-content-editor">
                <label>Introdução<textarea value={content.introducao} onChange={(event) => setSimplifiedReports((current) => ({ ...current, [simplifiedAudience]: { ...content, introducao: event.target.value } }))} /></label>
                <h3>{simplifiedAudience === "alunos" ? "O que está a correr bem?" : "Pontos fortes"}</h3>
                <div className="simplified-domain-grid">{simplifiedDomains.map((domain) => <label key={`strong-${domain}`}>{domain}<textarea value={(content.pontosFortes?.[domain] || []).join("\n")} onChange={(event) => updateSimplifiedList(simplifiedAudience, "pontosFortes", domain, event.target.value)} /><small>Um ponto por linha</small></label>)}</div>
                <h3>{simplifiedAudience === "alunos" ? "O que pode melhorar?" : "Áreas de melhoria"}</h3>
                <div className="simplified-domain-grid">{simplifiedDomains.map((domain) => <label key={`improve-${domain}`}>{domain}<textarea value={(content.areasMelhoria?.[domain] || []).join("\n")} onChange={(event) => updateSimplifiedList(simplifiedAudience, "areasMelhoria", domain, event.target.value)} /><small>Um ponto por linha</small></label>)}</div>
                <label>Projetos interessantes<textarea value={(content.projetosInteressantes || []).join("\n")} onChange={(event) => setSimplifiedReports((current) => ({ ...current, [simplifiedAudience]: { ...content, projetosInteressantes: event.target.value.split("\n").map((item) => item.trim()).filter(Boolean) } }))} /><small>Um projeto ou iniciativa por linha</small></label>
                {simplifiedAudience === "familias" && <label>Valorização do papel dos pais na vida escolar<textarea value={(content.papelFamilias || []).join("\n")} onChange={(event) => setSimplifiedReports((current) => ({ ...current, familias: { ...content, papelFamilias: event.target.value.split("\n").map((item) => item.trim()).filter(Boolean) } }))} /><small>Apenas referências explicitamente presentes no relatório técnico</small></label>}
              </div>}
            </section>
            <style jsx>{`
              .simplified-source-card, .simplified-editor-card { margin-top: 1rem; padding: 1.2rem; border: 1px solid #dce5e1; border-radius: 18px; background: white; }
              .simplified-one-click { display: flex; align-items: center; justify-content: space-between; gap: 1.2rem; margin-top: 1rem; padding: 1.2rem; border: 2px solid #27836a; border-radius: 18px; background: linear-gradient(135deg, #eff9f5, #ffffff); }
              .simplified-one-click h3, .simplified-one-click p { margin: .15rem 0; }
              .uploaded-source { display: flex; justify-content: space-between; align-items: center; gap: 1rem; padding: .9rem; border-radius: 12px; background: #f1f8f5; }
              .uploaded-source > div { display: grid; gap: .2rem; }
              .validated-structure { margin-top: .75rem; padding: .85rem; border: 1px solid #d8e4df; border-radius: 12px; }
              .validated-structure.complete { background: #f1f8f5; border-color: #77a996; }
              .validated-structure.incomplete { background: #fff5f3; border-color: #cf7c6c; }
              .cover-check { display: flex; align-items: center; gap: .75rem; margin-top: .65rem; padding: .55rem; background: white; border-radius: 9px; }
              .cover-check span { flex: 1; }
              .cover-check img { width: 120px; height: 82px; object-fit: contain; border: 1px solid #d8e4df; }
              .structure-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: .55rem; margin-top: .65rem; }
              .structure-grid article { display: grid; gap: .2rem; padding: .65rem; background: white; border-radius: 9px; }
              .structure-grid span, .structure-grid small { color: #52645e; }
              .file-button { cursor: pointer; }
              .file-chips { display: flex; flex-wrap: wrap; gap: .5rem; margin: .8rem 0; }
              .questionnaire-analysis-preview { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: .6rem; margin: .8rem 0; }
              .questionnaire-analysis-preview article { display: grid; gap: .2rem; padding: .75rem; border: 1px solid #e1e8e5; border-radius: 10px; }
              .simplified-graph-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: .8rem; margin-top: 1rem; }
              .simplified-graph-grid article { display: grid; gap: .6rem; padding: .7rem; border: 1px solid #dce4e1; border-radius: 12px; }
              .simplified-graph-grid img { width: 100%; height: 170px; object-fit: contain; background: #fafafa; }
              .simplified-tabs { display: flex; gap: .5rem; margin-bottom: 1rem; }
              .simplified-tabs button { padding: .7rem 1rem; border: 1px solid #77a996; border-radius: 10px; background: white; color: #285d4c; font-weight: 800; cursor: pointer; }
              .simplified-tabs button.selected { background: #80c342; border-color: #80c342; color: #173819; }
              .simplified-tabs button.selected.family { background: #d41445; border-color: #d41445; color: white; }
              .simplified-content-editor { display: grid; gap: 1rem; }
              .simplified-content-editor > label { font-weight: 750; }
              .simplified-content-editor textarea { min-height: 8rem; }
              .simplified-domain-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: .8rem; }
              .simplified-domain-grid label { font-weight: 750; }
              .simplified-domain-grid textarea { min-height: 9rem; }
              @media (max-width: 900px) { .simplified-graph-grid, .questionnaire-analysis-preview, .simplified-domain-grid, .structure-grid { grid-template-columns: 1fr; } .uploaded-source, .simplified-one-click { align-items: flex-start; flex-direction: column; } }
            `}</style>
          </section>;
        })()}

        {view === "conclusoes" && <section className="view">
          <div className="page-heading"><div><p className="eyebrow">Agente 8 · Síntese conclusiva</p><h2>Classificações, Pontos Fortes e Áreas de Melhoria</h2><p>As propostas partem das narrativas trianguladas e devem ser consistentes com o relatório. A decisão final pertence à equipa de avaliação.</p></div><div className="action-row"><button className="button secondary" onClick={generateConclusions}>Gerar proposta local · sem API</button><button className="button primary" disabled={aiConclusionsWriting} onClick={() => improveConclusionsWithAi()}>{aiConclusionsWriting ? "A rever…" : "Melhorar e propor menções com IA · 1 chamada"}</button><button className="button secondary" disabled={!conclusions.length} onClick={exportConclusionsWord}>Guardar Word (.docx)</button></div></div>
          {report.trim() && pendingAlignment.length > 0 && !reportLocked && <section className="narrative-guidance" aria-label="Atualização a partir do relatório">
            <p>{domainChecks.some(item => item.narrativeChanged)
              ? `O relatório mudou em: ${domainChecks.filter(item => item.narrativeChanged).map(item => item.domain).join("; ")}.`
              : "A coerência com o relatório ainda não foi confirmada nos domínios pendentes."}</p>
            <button type="button" className="button secondary" disabled={aiReportWriting || aiConclusionsWriting} onClick={() => improveConclusionsWithAi(true)}>Rever pontos fortes e áreas de melhoria a partir do relatório · 1 chamada</button>
            <button type="button" className="button secondary" onClick={() => setView("relatorio")}>Abrir relatório e conferir coerência</button>
          </section>}
          {conclusionsStatus && <div className="export-status" role="status">{conclusionsStatus}</div>}
          <div className="narrative-guidance"><strong>Critério de decisão</strong><span>A proposta considera o predomínio relativo de pontos fortes e áreas de melhoria, a cobertura dos campos, a generalização das práticas, a robustez das fontes e a demonstração de resultados ou impacto. Não constitui uma média matemática.</span></div>
          {!conclusions.length ? <div className="empty-analysis"><strong>Ainda não existe uma proposta conclusiva.</strong><p>Conclua e reveja as triangulações; depois gere a proposta local ou peça a revisão opcional por IA.</p></div> : <div className="triangulation-grid narrative-grid">
            {conclusions.map((item) => <article key={item.domain}>
              <div className="tri-top"><span>{reportHeading(item.domain).split(" — ")[0]}</span><span className="strength moderada">{item.rating}</span></div>
              <h3>{item.domain}</h3>
              <label>Menção proposta<select value={item.rating} onChange={(event) => updateConclusion(item.domain, { rating: event.target.value as Rating, ratingLocked: true, evidenceSupport: "Por validar", supportWarning: "Repita a revisão por IA para verificar a sustentação probatória da menção fixada pela equipa." })}><option>Por definir</option><option>Excelente</option><option>Muito bom</option><option>Bom</option><option>Suficiente</option><option>Insuficiente</option></select></label>
              <label className="checkbox-line"><input type="checkbox" checked={Boolean(item.ratingLocked)} onChange={(event) => updateConclusion(item.domain, { ratingLocked: event.target.checked })} /> Fixar como decisão da equipa</label>
              {item.evidenceSupport && <div className="statistics-status"><strong>Validação probatória:</strong> {item.evidenceSupport}.{item.supportWarning ? ` ${item.supportWarning}` : ""}</div>}
              <label className="narrative-editor">Fundamentação da menção<textarea value={item.rationale} onChange={(event) => updateConclusion(item.domain, { rationale: event.target.value })} /></label>
              <label className="narrative-editor">Pontos fortes — um por linha<textarea value={item.strengths.join("\n")} onChange={(event) => updateConclusion(item.domain, { strengths: event.target.value.split("\n").map((value) => value.trim()).filter(Boolean) })} /></label>
              <label className="narrative-editor">Áreas de melhoria — uma por linha<textarea value={item.improvements.join("\n")} onChange={(event) => updateConclusion(item.domain, { improvements: event.target.value.split("\n").map((value) => value.trim()).filter(Boolean) })} /></label>
            </article>)}
          </div>}
        </section>}
      </section>
      <style>{`
        .clean-metrics {
          gap: 14px;
        }
        .clean-metrics article {
          position: relative;
          min-height: 116px;
          padding: 20px 22px;
          border: 1px solid #e7ece9;
          border-radius: 18px;
          background: linear-gradient(145deg, #ffffff 0%, #f8faf9 100%);
          box-shadow: 0 8px 24px rgba(26, 49, 42, .055);
        }
        .clean-metrics article::before {
          content: "";
          position: absolute;
          inset: 0 auto 0 0;
          width: 4px;
          border-radius: 18px 0 0 18px;
          background: #4d8b72;
        }
        .clean-metrics article.warning::before { background: #d29a49; }
        .clean-metrics article span {
          color: #65736e;
          font-size: .72rem;
          font-weight: 750;
          letter-spacing: .08em;
          text-transform: uppercase;
        }
        .clean-metrics article strong {
          margin: 7px 0 2px;
          color: #173f34;
          font-size: 2rem;
          line-height: 1;
        }
        .field-coverage-grid {
          gap: 14px;
        }
        .field-coverage-card {
          border: 1px solid #e5ebe8;
          border-radius: 18px;
          background: #fff;
          box-shadow: 0 6px 20px rgba(20, 52, 42, .045);
        }
        .field-coverage-top strong {
          color: #245d4c;
          font-size: 1.45rem;
        }
        .field-coverage-meta {
          padding-top: 10px;
          border-top: 1px solid #eef2f0;
        }
        .domain-card details { margin-top: 14px; }
        .domain-card summary {
          color: #53635d;
          cursor: pointer;
          font-size: .8rem;
          font-weight: 700;
        }
        @media (max-width: 760px) {
          .clean-metrics { grid-template-columns: repeat(2, minmax(0, 1fr)); }
        }
      `}</style>
    </main>
  );
}
