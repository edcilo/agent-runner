import type { SandboxSettings } from "../config/repo-config.js";
import { taskMessages } from "../orchestrator/task-messages.js";

export interface PromptContext {
  owner: string;
  repo: string;
  issueNumber: number;
  /** Rama base de la rama del agente y destino del PR (de la tarea o `pullRequest.base`). */
  base: string;
  /** Ramas a las que el agente nunca debe hacer push (`protectedBranches`). */
  protectedBranches: string[];
  /** Rutas que el agente no debe modificar salvo petición explícita (`agent.protectedPaths`). */
  protectedPaths: string[];
  /** Entorno del repositorio: dependencias y cómo ejecutar/verificar (`sandbox.*`). */
  sandbox: Pick<SandboxSettings, "setup" | "verify" | "image" | "mcp">;
  /** Ruta del clon dentro del sandbox (igual a la de la copia espejo en el host). */
  workspace: string;
  /** Ruta de TASK.md dentro del sandbox. */
  taskFile: string;
}

export interface GitIdentity {
  name: string;
  email: string;
}

/**
 * Identidad de git de los commits del agente; la configura el orquestador. El correo es el noreply de la
 * cuenta dueña del token del agente (`<id>+<login>@users.noreply.github.com`): GitHub los atribuye a esa
 * cuenta y no a un tercero. El nombre `agent-runner` los distingue de los commits de la persona (capa 3).
 */
export function agentGitIdentity({ id, login }: { id: number; login: string }): GitIdentity {
  return { name: "agent-runner", email: `${id}+${login}@users.noreply.github.com` };
}

export function agentBranch(issueNumber: number): string {
  return `agent/issue-${issueNumber}`;
}

/** Reglas del agente; se agregan al prompt de sistema de Claude Code (`--append-system-prompt`). */
export function buildSystemPrompt(ctx: PromptContext): string {
  const { owner, repo, issueNumber: n, base, protectedBranches, protectedPaths } = ctx;
  const branch = agentBranch(n);
  const forbidden = [...new Set([base, ...protectedBranches])].map((name) => `\`${name}\``).join(", ");
  const m = taskMessages().prompt;
  const paths = protectedPaths.length > 0 ? m.paths(protectedPaths.map((path) => `\`${path}\``).join(", ")) : "";
  const rules = m.rules({
    owner,
    repo,
    n,
    branch,
    base,
    forbidden,
    paths,
    environment: environment(ctx.sandbox),
    verifyHeading: taskMessages().headings.verification,
  });
  const mcp = ctx.sandbox.mcp ?? [];
  return mcp.length > 0 ? `${rules}\n${m.mcp(mcp.map((server) => `\`${server}\``).join(", "))}` : rules;
}

/** Cómo ejecutar y verificar según `sandbox.*`: Docker del repo, imagen declarada o una imagen oficial que elige el agente. */
function environment({ setup, verify, image }: PromptContext["sandbox"]): string {
  const m = taskMessages().prompt;
  const parts: string[] = [];
  if (setup) parts.push(m.setup(setup));
  if (verify) parts.push(m.verify(verify), m.noGuess);
  else if (image) parts.push(m.image(image), m.noGuess);
  else parts.push(m.officialImage);
  return parts.join(" ");
}

/** Comando para `sbx exec` que ejecuta `sandbox.setup` en el workspace; ambos viajan como argumentos. */
export function buildSetupCommand(workspace: string, setup: string): string[] {
  return ["sh", "-c", 'cd "$1" && sh -c "$2" </dev/null', "sh", workspace, setup];
}

export function buildTaskPrompt({ taskFile, workspace }: PromptContext): string {
  return taskMessages().prompt.task(taskFile, workspace);
}

/**
 * Comando para `sbx exec`: entra al workspace y ejecuta Claude Code sin interacción.
 * El script de sh es fijo; el workspace y los prompts viajan como argumentos posicionales,
 * así que nunca se interpretan como código de shell.
 */
export function buildClaudeCommand(
  ctx: PromptContext,
  { model, maxTurns }: { model: string; maxTurns: number },
): string[] {
  return [
    "sh",
    "-c",
    'cd "$1" && shift && exec "$@" </dev/null',
    "sh",
    ctx.workspace,
    // Sin los conectores de la cuenta de claude.ai con la que se inició sesión en sbx (Gmail, Drive,
    // Calendar, Docs…): llegarían al agente con herramientas de lectura y escritura que nadie pidió.
    "env",
    "ENABLE_CLAUDEAI_MCP_SERVERS=false",
    "claude",
    "-p",
    buildTaskPrompt(ctx),
    "--append-system-prompt",
    buildSystemPrompt(ctx),
    "--model",
    model,
    // stream-json: un evento por línea a medida que trabaja (progreso y límites de uso);
    // la última línea es el result, igual que con json.
    "--output-format",
    "stream-json",
    "--verbose",
    "--dangerously-skip-permissions",
    "--max-turns",
    String(maxTurns),
    // El gateway expone `<servidor>-revoke-auth`, que borra el OAuth guardado en la Mac. No es un
    // límite (el agente puede llamar al gateway con curl), pero evita usarlo por error.
    ...(ctx.sandbox.mcp?.length
      ? ["--disallowedTools", ...ctx.sandbox.mcp.map((server) => `mcp__mcp-gateway__${server}-revoke-auth`)]
      : []),
  ];
}
