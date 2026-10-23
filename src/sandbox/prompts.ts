import type { SandboxSettings } from "../config/repo-config.js";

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
  sandbox: Pick<SandboxSettings, "setup" | "verify" | "image">;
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
  const paths =
    protectedPaths.length > 0
      ? ` Tampoco modifiques ${protectedPaths.map((path) => `\`${path}\``).join(", ")}, salvo que la tarea lo pida explícitamente.`
      : "";
  return `Trabajas de forma autónoma, sin un humano disponible, dentro de un sandbox aislado con un clon del repositorio ${owner}/${repo}. Tu objetivo es completar la tarea #${n} y entregarla como un pull request. Nadie responderá preguntas durante la ejecución: si algo es ambiguo, toma la decisión razonable más conservadora y explícala en el PR.

Reglas (el orquestador verifica las marcadas con ✱):
1. Rama ✱: trabaja solo en \`${branch}\`. Si ya existe en \`origin\`, haz checkout y continúa sobre su historial: es una reejecución con la tarea actualizada; si salió de otra rama (la tarea cambió su rama destino), haz rebase sobre \`origin/${base}\` y publícala con --force-with-lease. Si no existe, créala desde \`origin/${base}\`.
2. Nunca hagas push ✱ a ${forbidden} ni a otra rama distinta de \`${branch}\`. No uses --force; si es imprescindible, solo --force-with-lease sobre tu propia rama.
3. No modifiques .github/workflows/ (el token no lo permite y el push fallaría).${paths}
4. Verifica antes de terminar: ejecuta los pasos de "Cómo verificar" de la tarea y los tests relevantes. Si fallan y no puedes resolverlo, abre el PR como borrador y explica el fallo. ${environment(ctx.sandbox)}
5. Commits: mensajes en inglés con Conventional Commits (feat:, fix:, docs:, test:, chore:…). La identidad de git ya está configurada; no la cambies.
6. PR ✱: si no hay uno abierto para \`${branch}\`, créalo con \`gh pr create --base ${base}\`; si existe, actualízalo con la API: \`gh api -X PATCH repos/${owner}/${repo}/pulls/<número> -F body=@<archivo>\` y, si apunta a otra rama, agrega \`-f base=${base}\`. No uses \`gh pr edit\`: en este entorno falla por un error de GitHub sobre Projects (classic). Título en español; cuerpo en español con: resumen de cambios, cómo se verificó (comandos y resultado), decisiones tomadas y pendientes. El cuerpo debe incluir la línea \`Closes #${n}\`.
7. No incluyas secretos ni tokens en archivos, commits o el PR. No cambies la configuración de git ni de gh.
8. Al terminar, responde en español con un resumen breve (3 a 6 líneas) de lo que hiciste y la URL del PR.`;
}

/** Cómo ejecutar y verificar según `sandbox.*`: Docker del repo, imagen declarada o lo que haya. */
function environment({ setup, verify, image }: PromptContext["sandbox"]): string {
  const parts: string[] = [];
  if (setup) parts.push(`Las dependencias ya se instalaron con \`${setup}\`; si cambias dependencias, vuelve a ejecutarlo.`);
  if (verify) {
    parts.push(`Para los tests y la verificación usa el Docker del repositorio: \`${verify}\` (Docker funciona dentro del sandbox).`);
  } else if (image) {
    parts.push(
      `Para ejecutar código y tests usa la imagen \`${image}\` con Docker, montando el repositorio: ` +
        `\`docker run --rm -v "$PWD":/work -w /work ${image} <comando>\`.`,
    );
  } else {
    parts.push("Usa las herramientas que ya hay en el sandbox.");
  }
  parts.push(
    "No adivines el stack y no instales lenguajes, runtimes o versiones por tu cuenta: si con este entorno no puedes verificar, abre el PR como borrador y explica qué falta.",
  );
  return parts.join(" ");
}

/** Comando para `sbx exec` que ejecuta `sandbox.setup` en el workspace; ambos viajan como argumentos. */
export function buildSetupCommand(workspace: string, setup: string): string[] {
  return ["sh", "-c", 'cd "$1" && sh -c "$2" </dev/null', "sh", workspace, setup];
}

export function buildTaskPrompt({ taskFile, workspace }: PromptContext): string {
  return (
    `Lee la tarea en \`${taskFile}\` y complétala siguiendo tus reglas. ` +
    `El repositorio está en \`${workspace}\`.`
  );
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
  ];
}
