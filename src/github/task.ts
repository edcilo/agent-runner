/** Marca invisible que llevan los comentarios del orquestador, para distinguirlos de los humanos. */
export const AGENT_COMMENT_MARKER = "<!-- agent-runner -->";

export interface TaskSections {
  objective?: string;
  context?: string;
  acceptanceCriteria?: string;
  files?: string;
  constraints?: string;
  verification?: string;
  /** Rama destino del PR para esta tarea; sin ella, `pullRequest.base`. */
  targetBranch?: string;
}

export interface TaskComment {
  author: string;
  body: string;
  createdAt: string;
}

export interface Task {
  number: number;
  title: string;
  url: string;
  state: "open" | "closed";
  author: string;
  labels: string[];
  body: string;
  sections: TaskSections;
  /** Encabezados de secciones obligatorias que faltan o están vacías. */
  missingSections: string[];
  /** Comentarios humanos (sin los del orquestador), en orden cronológico. */
  comments: TaskComment[];
}

/** Encabezados del Issue Form (`.github/ISSUE_TEMPLATE/agent-task.yml`). */
const SECTION_HEADINGS: Record<string, keyof TaskSections> = {
  Objetivo: "objective",
  Contexto: "context",
  "Criterios de aceptación": "acceptanceCriteria",
  "Archivos o módulos implicados": "files",
  Restricciones: "constraints",
  "Cómo verificar": "verification",
  "Rama destino": "targetBranch",
};

const REQUIRED_HEADINGS = ["Objetivo", "Contexto", "Criterios de aceptación", "Cómo verificar"];

const NO_RESPONSE = "_No response_";
const EMPTY_CHECKBOX = /^\s*-\s*\[\s?\]\s*$/;
const FENCE = /^\s*(```|~~~)/;

export function parseIssueBody(body: string | null | undefined): {
  sections: TaskSections;
  missing: string[];
} {
  const raw: Partial<Record<keyof TaskSections, string[]>> = {};
  let current: string[] | undefined;
  let inFence = false;

  for (const line of (body ?? "").replace(/\r\n/g, "\n").split("\n")) {
    if (FENCE.test(line)) inFence = !inFence;

    const heading = inFence ? undefined : /^###\s+(.+?)\s*$/.exec(line)?.[1];
    const key = heading ? SECTION_HEADINGS[heading] : undefined;
    if (key) {
      current = raw[key] = [];
    } else {
      current?.push(line);
    }
  }

  const sections: TaskSections = {};
  for (const [key, lines] of Object.entries(raw) as [keyof TaskSections, string[]][]) {
    const content = lines.join("\n").trim();
    if (isBlank(content)) continue;
    // Un nombre de rama se escribe a veces entre comillas invertidas: `develop`.
    sections[key] = key === "targetBranch" ? content.replace(/^`+|`+$/g, "").trim() : content;
  }

  const missing = REQUIRED_HEADINGS.filter((heading) => {
    const key = SECTION_HEADINGS[heading];
    return key === undefined || sections[key] === undefined;
  });

  return { sections, missing };
}

/** Vacío, `_No response_` o solo casillas sin texto (la plantilla de criterios sin llenar). */
function isBlank(content: string): boolean {
  if (content === NO_RESPONSE) return true;
  return content.split("\n").every((line) => line.trim() === "" || EMPTY_CHECKBOX.test(line));
}

/**
 * Nombre de rama aceptado como rama destino: un subconjunto conservador de las reglas de git
 * (`git check-ref-format`), sin espacios ni caracteres de shell.
 */
export function isValidBranchName(name: string): boolean {
  if (name.length === 0 || name.length > 255) return false;
  if (!/^[A-Za-z0-9._/-]+$/.test(name)) return false;
  if (name.startsWith("-") || name.endsWith(".lock") || name.endsWith(".")) return false;
  return name.split("/").every((part) => part.length > 0 && !part.startsWith(".")) && !name.includes("..");
}
