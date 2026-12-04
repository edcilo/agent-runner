import { readFileSync } from "node:fs";
import type { Octokit } from "octokit";
import { MODEL_LABELS } from "../config/models.js";
import { REPO_CONFIG_PATH } from "../config/repo-config.js";
import { LANGUAGES, parseLang, type Lang } from "../i18n/index.js";
import { DEFAULT_WORKFLOWS_REPO, WORKFLOWS_REF } from "../version.js";

/** `init`, archivos: `agent-runner.yml`, workflows, Issue Form, MANUAL y `CLAUDE.md`, por PR o commit directo. */

// --- Detección del stack ---

export interface StackInfo {
  setup?: string;
  verify?: string;
  image?: string;
  /** Lo detectado que no se puede sugerir solo (p. ej. Docker Compose). */
  notes: string[];
}

export interface RootFiles {
  names: string[];
  read(name: string): Promise<string | undefined>;
}

const NODE_DEFAULT_MAJOR = 24;
const dockerRun = (image: string, command: string) => `docker run --rm -v "$PWD":/work -w /work ${image} ${command}`;

async function nodeMajor(root: RootFiles): Promise<number> {
  const nvmrc = root.names.includes(".nvmrc") ? await root.read(".nvmrc") : undefined;
  const fromNvmrc = /(\d+)/.exec(nvmrc ?? "")?.[1];
  if (fromNvmrc) return Number(fromNvmrc);
  try {
    const engines = (JSON.parse((await root.read("package.json")) ?? "{}") as { engines?: { node?: string } }).engines;
    const fromEngines = /(\d+)/.exec(engines?.node ?? "")?.[1];
    if (fromEngines) return Number(fromEngines);
  } catch {
    // package.json inválido: se usa la versión por defecto.
  }
  return NODE_DEFAULT_MAJOR;
}

/** Sugerencias de `sandbox.*` según los archivos de la raíz. `setup` reutiliza lo instalado (nunca `npm ci`). */
export async function detectStack(root: RootFiles): Promise<StackInfo> {
  const has = (name: string) => root.names.includes(name);
  const stack: StackInfo = { notes: [] };

  if (has("package.json")) {
    if (has("bun.lock") || has("bun.lockb")) {
      stack.image = "oven/bun:1-alpine";
      stack.setup = dockerRun(stack.image, "bun install");
    } else {
      stack.image = `node:${await nodeMajor(root)}-alpine`;
      const install = has("pnpm-lock.yaml")
        ? // El store va en node_modules: sin --store-dir, pnpm lo crea en la raíz del volumen (el repo).
          'sh -c "corepack enable && pnpm install --frozen-lockfile --store-dir node_modules/.pnpm-store"'
        : has("yarn.lock")
          ? 'sh -c "corepack enable && yarn install"'
          : // --no-save no escribe package-lock.json: con un lockfile desfasado, npm install lo reescribiría.
            "npm install --no-audit --no-fund --no-save";
      stack.setup = dockerRun(stack.image, install);
    }
  } else if (has("go.mod")) {
    stack.image = "golang:1-alpine";
  } else if (has("Cargo.toml")) {
    stack.image = "rust:1";
  }

  const compose = ["compose.yml", "compose.yaml", "docker-compose.yml", "docker-compose.yaml"].find(has);
  if (compose) {
    stack.notes.push(
      `Detecté ${compose}: si los tests corren con Docker Compose, define sandbox.verify ` +
        "(p. ej. `docker compose run --rm test`).",
    );
  } else if (has("Dockerfile")) {
    stack.notes.push(
      "Detecté Dockerfile: si la verificación usa esa imagen, define sandbox.verify " +
        "(p. ej. `docker build -t app . && docker run --rm app <tests>`).",
    );
  }
  const prettierNote = await prettierIgnoreNote(root);
  if (prettierNote) stack.notes.push(prettierNote);
  return stack;
}

/** Archivos de `init` que deben coincidir con su plantilla: Prettier no debe reformatearlos. */
export const PRETTIER_IGNORE = [
  ".github/agent-runner.yml",
  ".github/ISSUE_TEMPLATE/agent-task.yml",
  ".github/workflows/agent-*.yml",
  "MANUAL.md",
];

const PRETTIER_CONFIG = /^(\.prettierrc(\.(json5?|ya?ml|toml|[cm]?js|ts))?|prettier\.config\.[cm]?[jt]s)$/;

async function usesPrettier(root: RootFiles): Promise<boolean> {
  if (root.names.some((name) => PRETTIER_CONFIG.test(name))) return true;
  try {
    const pkg = JSON.parse((await root.read("package.json")) ?? "{}") as {
      prettier?: unknown;
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    return pkg.prettier !== undefined || "prettier" in { ...pkg.dependencies, ...pkg.devDependencies };
  } catch {
    return false;
  }
}

/** Con Prettier, `prettier --check` fallaría con los archivos generados: avisa las líneas que faltan en `.prettierignore`. */
async function prettierIgnoreNote(root: RootFiles): Promise<string | undefined> {
  if (!(await usesPrettier(root))) return undefined;
  const ignored = root.names.includes(".prettierignore") ? await root.read(".prettierignore") : undefined;
  const lines = new Set((ignored ?? "").split("\n").map((line) => line.trim()));
  const missing = PRETTIER_IGNORE.filter((path) => !lines.has(path));
  if (missing.length === 0) return undefined;
  return (
    "Detecté Prettier: los archivos que genera init no siguen tu formato y `prettier --check` fallaría " +
    "(no los formatees: deben coincidir con su plantilla). Agrega a .prettierignore:\n" +
    missing.map((path) => `  ${path}`).join("\n")
  );
}

// --- Respuestas ---

export interface InitAnswers {
  allowlist: string[];
  base: string;
  protectedBranches: string[];
  model: string;
  setup?: string | undefined;
  verify?: string | undefined;
  image?: string | undefined;
  /** Repo de los workflows reutilizables (`--workflows`); sin valor, el de siempre. No se pregunta. */
  workflowsRepo?: string | undefined;
  /** Idioma de lo que ve el repo. */
  language?: Lang | undefined;
}

/**
 * `init` no modifica un `agent-runner.yml` existente: si una opción pide otro valor que el del
 * config, se explica dónde cambiarlo. Devuelve el mensaje, o undefined si no hay conflicto.
 */
function configConflict(option: string, key: string, configured: string, flag: string | undefined): string | undefined {
  if (flag === undefined || flag.toLowerCase() === configured.toLowerCase()) return undefined;
  return (
    `${option} ${flag} no coincide con ${key} (${configured}) de ${REPO_CONFIG_PATH}, que init no ` +
    `modifica. Cámbialo en ese archivo (${key}) y vuelve a correr init.`
  );
}

export const workflowsRepoConflict = (configured: string, flag: string | undefined) =>
  configConflict("--workflows", "workflows.repo", configured, flag);

export const languageConflict = (configured: Lang, flag: Lang | undefined) =>
  configConflict("--language", "language", configured, flag);

/** Pregunta con un valor sugerido; devuelve lo escrito (vacío = aceptar la sugerencia). */
export type Ask = (question: string, suggestion: string) => Promise<string>;

const list = (value: string) =>
  value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

/**
 * Combina los valores sugeridos, las opciones de la línea de comandos y, si hay `ask`, las
 * respuestas. En los campos opcionales del sandbox, `-` quita la sugerencia.
 */
export async function resolveAnswers(defaults: InitAnswers, flags: Partial<InitAnswers>, ask?: Ask): Promise<InitAnswers> {
  const pick = async (key: keyof InitAnswers, question: string, kind: "text" | "list" | "optional") => {
    if (flags[key] !== undefined) return flags[key];
    const suggestion = defaults[key];
    if (!ask) return suggestion;
    const shown = Array.isArray(suggestion) ? suggestion.join(", ") : (suggestion ?? "");
    const reply = (await ask(question, shown)).trim();
    if (reply === "") return suggestion;
    if (kind === "optional" && reply === "-") return undefined;
    return kind === "list" ? list(reply) : reply;
  };

  const answers: InitAnswers = {
    allowlist: (await pick("allowlist", "Usuarios permitidos", "list")) as string[],
    base: (await pick("base", "Rama destino de los PR", "text")) as string,
    protectedBranches: (await pick("protectedBranches", "Ramas protegidas", "list")) as string[],
    model: (await pick("model", "Modelo por defecto", "text")) as string,
  };
  for (const [key, question] of [
    ["setup", "setup"],
    ["verify", "verify"],
    ["image", "Imagen"],
  ] as const) {
    const value = (await pick(key, question, "optional")) as string | undefined;
    if (value !== undefined) answers[key] = value;
  }
  const language = (await pick("language", "Idioma del repo (en/es)", "text")) as string | undefined;
  if (language !== undefined) {
    const lang = parseLang(language);
    if (!lang) throw new Error(`Idioma desconocido "${language}". Opciones: ${LANGUAGES.join(", ")}`);
    answers.language = lang;
  }
  const workflowsRepo = flags.workflowsRepo ?? defaults.workflowsRepo;
  if (workflowsRepo !== undefined) answers.workflowsRepo = workflowsRepo;

  const models = Object.values(MODEL_LABELS);
  if (!models.includes(answers.model)) {
    throw new Error(`Modelo desconocido "${answers.model}". Opciones: ${models.join(", ")}`);
  }
  return answers;
}

// --- Archivos ---

const TIMEOUT_MINUTES = 45;

export function renderRepoConfig(answers: InitAnswers, project: number): string {
  const flow = (items: string[]) => `[${items.map((item) => JSON.stringify(item)).join(", ")}]`;
  const sandbox = (["setup", "verify", "image"] as const).filter((key) => answers[key] !== undefined);
  return [
    "# Configuración de agent-runner para este repositorio (la generó `agent-runner init`).",
    "# El orquestador la lee siempre desde la rama por defecto, nunca desde la rama del agente.",
    "",
    ...(answers.language
      ? [`language: ${answers.language} # idioma de lo que ve el repo: issues, comentarios, MANUAL.md (en o es)`, ""]
      : []),
    "# Usuarios que pueden crear tareas y poner agent:ready.",
    `allowlist: ${flow(answers.allowlist)}`,
    "# Número del Project (tablero) del dueño del repositorio.",
    `project: ${project}`,
    "",
    "pullRequest:",
    `  base: ${JSON.stringify(answers.base)} # rama destino de los PR y base de la rama del agente`,
    `protectedBranches: ${flow(answers.protectedBranches)} # el agente nunca debe hacer push a estas ramas`,
    "",
    "agent:",
    `  model: ${answers.model} # modelo por defecto; la etiqueta model:* lo cambia por tarea`,
    `  timeoutMinutes: ${TIMEOUT_MINUTES}`,
    '  protectedPaths: [".github/"] # el agente no debe modificarlas',
    "",
    "# Entorno del sandbox (opcional):",
    "#   setup: se ejecuta antes que Claude (dependencias); el sandbox se reutiliza entre tareas",
    "#   verify: tests con el Docker del repo (p. ej. `docker compose run --rm test`)",
    "#   image: imagen para `docker run` si el repo no tiene Docker propio",
    sandbox.length === 0 ? "sandbox: {}" : "sandbox:",
    ...sandbox.map((key) => `  ${key}: ${JSON.stringify(answers[key])}`),
    ...(answers.workflowsRepo !== undefined && answers.workflowsRepo !== DEFAULT_WORKFLOWS_REPO
      ? [
          "",
          `# Repo de los workflows reutilizables que llaman los agent-*.yml (por defecto, ${DEFAULT_WORKFLOWS_REPO}).`,
          "workflows:",
          `  repo: ${JSON.stringify(answers.workflowsRepo)}`,
        ]
      : []),
    "",
  ].join("\n");
}

const TEMPLATES = new URL("../../templates/", import.meta.url);
const template = (name: string) => readFileSync(new URL(name, TEMPLATES), "utf8");

/** Archivos que genera init a partir de las plantillas del paquete (además del config). */
const TEMPLATE_FILES: Record<string, string> = {
  ".github/workflows/agent-run.yml": "workflows/agent-run.yml",
  ".github/workflows/agent-close.yml": "workflows/agent-close.yml",
  ".github/workflows/agent-merged.yml": "workflows/agent-merged.yml",
  ".github/workflows/agent-review.yml": "workflows/agent-review.yml",
  ".github/workflows/agent-maintenance.yml": "workflows/agent-maintenance.yml",
  ".github/workflows/agent-diagnose.yml": "workflows/agent-diagnose.yml",
  ".github/ISSUE_TEMPLATE/agent-task.yml": "agent-task.yml",
  "MANUAL.md": "MANUAL.md",
};

export const FLOW_FILES = Object.keys(TEMPLATE_FILES);

/** Marca del MANUAL generado: sin ella, un MANUAL.md existente es del repo y no se reemplaza. */
const MANUAL_MARK = "Este archivo lo genera `agent-runner init`";

// Párrafos separados por una línea en blanco: así lo deja Prettier (no falla `prettier --check`).
const CLAUDE_MD = "# CLAUDE.md\n\n<!-- Generado por agent-runner init: las convenciones del repo están en AGENTS.md. -->\n\n@AGENTS.md\n";

export interface PlanInput {
  repo: string;
  /** Con --dry-run y sin Project todavía, `number` es 0. */
  project: { number: number; url: string; title: string };
  answers: InitAnswers;
  /** Contenido actual de cada ruta en la rama por defecto (undefined o ausente: no existe). */
  existing: Record<string, string | undefined>;
  hasAgentsMd: boolean;
}

export interface PlannedFile {
  path: string;
  content: string;
  action: "create" | "update" | "keep";
  note?: string;
}

function render(text: string, vars: Record<string, string>): string {
  return text.replace(/\{\{(\w+)\}\}/g, (match, name: string) => vars[name] ?? match);
}

export function planFiles({ repo, project, answers, existing, hasAgentsMd }: PlanInput): PlannedFile[] {
  const vars = {
    repo,
    owner: repo.split("/")[0] ?? repo,
    project: String(project.number),
    projectTitle: project.title,
    projectUrl: project.url,
    // Placeholder de "Rama destino" en el Issue Form: la base real, entre comillas (válida en YAML).
    baseYaml: JSON.stringify(answers.base),
    allowlist: answers.allowlist.map((login) => `\`${login}\``).join(", "),
    timeoutMinutes: String(TIMEOUT_MINUTES),
    workflowsRepo: answers.workflowsRepo ?? DEFAULT_WORKFLOWS_REPO,
    workflowsRef: WORKFLOWS_REF,
  };
  const plan = (path: string, content: string): PlannedFile => {
    const current = existing[path];
    return { path, content, action: current === undefined ? "create" : current === content ? "keep" : "update" };
  };

  const files: PlannedFile[] = [];
  const config = existing[REPO_CONFIG_PATH];
  files.push(
    config === undefined
      ? plan(REPO_CONFIG_PATH, renderRepoConfig(answers, project.number))
      : { path: REPO_CONFIG_PATH, content: config, action: "keep", note: "ya existe; no se modifica" },
  );

  for (const [path, name] of Object.entries(TEMPLATE_FILES)) {
    const content = render(template(name), vars);
    const current = existing[path];
    if (path === "MANUAL.md" && current !== undefined && !current.includes(MANUAL_MARK)) {
      files.push({ path, content: current, action: "keep", note: "MANUAL.md propio del repo; no se reemplaza" });
    } else {
      files.push(plan(path, content));
    }
  }

  if (hasAgentsMd && existing["CLAUDE.md"] === undefined) files.push(plan("CLAUDE.md", CLAUDE_MD));
  return files;
}

// --- Escritura ---

export interface InitFilesGateway {
  /** Repo vacío: crea el primer commit en la rama por defecto. Devuelve la URL del commit. */
  commitDirect(files: PlannedFile[], message: string): Promise<string>;
  /** Crea o actualiza la rama `branch` desde `base` y abre (o reutiliza) su PR. Devuelve la URL del PR. */
  openPullRequest(input: { base: string; branch: string; files: PlannedFile[]; title: string; body: string }): Promise<string>;
}

export const INIT_BRANCH = "agent-runner/init";
const COMMIT_MESSAGE = "chore: set up agent-runner";

export interface InitFilesResult {
  /** `none`: no había nada que escribir. */
  mode: "direct" | "pr" | "none";
  dryRun: boolean;
  files: PlannedFile[];
  url: string | undefined;
}

function prBody(files: PlannedFile[]): string {
  return [
    "Configura el flujo de `agent-runner` en este repositorio (generado por `agent-runner init`).",
    "",
    ...files.map((file) => `- \`${file.path}\` (${file.action === "create" ? "nuevo" : "actualizado"})`),
    "",
    "Al mergear, los workflows quedan activos. Antes de la primera tarea, revisa los pasos que imprimió `init` " +
      "(secrets y runner) y ejecuta `agent-runner doctor`.",
  ].join("\n");
}

export async function initFiles(
  gateway: InitFilesGateway,
  input: PlanInput,
  { empty, defaultBranch, dryRun }: { empty: boolean; defaultBranch: string | undefined; dryRun: boolean },
): Promise<InitFilesResult> {
  const files = planFiles(input);
  const changes = files.filter((file) => file.action !== "keep");
  if (changes.length === 0) return { mode: "none", dryRun, files, url: undefined };

  const mode = empty || !defaultBranch ? "direct" : "pr";
  if (dryRun) return { mode, dryRun, files, url: undefined };

  const url =
    mode === "direct"
      ? await gateway.commitDirect(changes, COMMIT_MESSAGE)
      : await gateway.openPullRequest({
          base: defaultBranch!,
          branch: INIT_BRANCH,
          files: changes,
          title: COMMIT_MESSAGE,
          body: prBody(changes),
        });
  return { mode, dryRun, files, url };
}

const ACTIONS: Record<PlannedFile["action"], string> = { create: "crear", update: "actualizar", keep: "sin cambios" };

export function formatInitFiles(result: InitFilesResult): string {
  const how = { direct: "commit directo (repo vacío)", pr: `PR desde ${INIT_BRANCH}`, none: "nada que escribir" }[result.mode];
  const lines = [`Archivos: ${how}${result.dryRun ? " (simulación)" : ""}`];
  for (const file of result.files) {
    const mark = file.action === "keep" ? "✓" : result.dryRun ? "·" : "✔";
    lines.push(`  ${mark} ${file.path}: ${ACTIONS[file.action]}${file.note ? ` (${file.note})` : ""}`);
  }
  // En la simulación se muestra el config que se generaría (en el PR ya se ve).
  const config = result.files.find((file) => file.path === REPO_CONFIG_PATH && file.action === "create");
  if (result.dryRun && config) {
    lines.push("", `${REPO_CONFIG_PATH}:`, ...config.content.trimEnd().split("\n").map((line) => `  | ${line}`));
  }
  if (result.url) lines.push(result.mode === "pr" ? `PR: ${result.url}` : `Commit: ${result.url}`);
  return lines.join("\n");
}

// --- Gateway real ---

/** El token necesita el scope `workflow` para crear archivos en `.github/workflows/`. */
function explainWorkflowScope(error: unknown): never {
  const message = String((error as Error).message ?? error);
  if (/workflow/i.test(message) && /scope|permission/i.test(message)) {
    throw new Error(
      `${message}\nEl token no puede escribir en .github/workflows/: init necesita un token con el scope ` +
        "`workflow` (p. ej. GH_TOKEN=$(gh auth token), si `gh auth status` lo muestra).",
    );
  }
  throw error;
}

export function createInitFilesGateway(octokit: Octokit, { owner, repo }: { owner: string; repo: string }): InitFilesGateway {
  /** Árbol de `parent` con `files` aplicados; Git da el mismo sha al mismo contenido. */
  async function treeOnTop(parent: string, files: PlannedFile[]): Promise<string> {
    const { data: parentCommit } = await octokit.rest.git.getCommit({ owner, repo, commit_sha: parent });
    const { data: tree } = await octokit.rest.git.createTree({
      owner,
      repo,
      base_tree: parentCommit.tree.sha,
      tree: files.map((file) => ({ path: file.path, mode: "100644", type: "blob", content: file.content })),
    });
    return tree.sha;
  }

  /** Un commit con `files` sobre `parent` (árbol base incluido); devuelve su sha. */
  async function commitOnTop(parent: string, files: PlannedFile[], message: string): Promise<string> {
    const tree = await treeOnTop(parent, files);
    const { data: commit } = await octokit.rest.git.createCommit({ owner, repo, message, tree, parents: [parent] });
    return commit.sha;
  }

  /** Árbol del último commit de `branch`, o undefined si la rama no existe. */
  async function branchTree(branch: string): Promise<string | undefined> {
    try {
      const { data: ref } = await octokit.rest.git.getRef({ owner, repo, ref: `heads/${branch}` });
      const { data: commit } = await octokit.rest.git.getCommit({ owner, repo, commit_sha: ref.object.sha });
      return commit.tree.sha;
    } catch (error) {
      if ((error as { status?: number }).status === 404) return undefined;
      throw error;
    }
  }

  return {
    async commitDirect(files, message) {
      try {
        // La API de Git no funciona en un repo vacío: el primer archivo va con la API de contenidos,
        // que crea la rama por defecto, y el resto en un segundo commit.
        const [first, ...rest] = files;
        if (!first) throw new Error("No hay archivos que escribir");
        const { data: created } = await octokit.rest.repos.createOrUpdateFileContents({
          owner,
          repo,
          path: first.path,
          message,
          content: Buffer.from(first.content).toString("base64"),
        });
        let sha = created.commit.sha!;
        if (rest.length > 0) {
          const { data: info } = await octokit.rest.repos.get({ owner, repo });
          sha = await commitOnTop(sha, rest, message);
          await octokit.rest.git.updateRef({ owner, repo, ref: `heads/${info.default_branch}`, sha });
        }
        return `https://github.com/${owner}/${repo}/commit/${sha}`;
      } catch (error) {
        explainWorkflowScope(error);
      }
    },

    async openPullRequest({ base, branch, files, title, body }) {
      try {
        const { data: baseRef } = await octokit.rest.git.getRef({ owner, repo, ref: `heads/${base}` });
        const tree = await treeOnTop(baseRef.object.sha, files);
        const current = await branchTree(branch);
        // Idempotente: con el mismo contenido no hay commit nuevo; si cambió (un init anterior sin
        // mergear), la rama se reemplaza.
        if (current !== tree) {
          const { data: commit } = await octokit.rest.git.createCommit({
            owner,
            repo,
            message: title,
            tree,
            parents: [baseRef.object.sha],
          });
          if (current === undefined) {
            await octokit.rest.git.createRef({ owner, repo, ref: `refs/heads/${branch}`, sha: commit.sha });
          } else {
            await octokit.rest.git.updateRef({ owner, repo, ref: `heads/${branch}`, sha: commit.sha, force: true });
          }
        }
        const { data: open } = await octokit.rest.pulls.list({ owner, repo, head: `${owner}:${branch}`, state: "open" });
        if (open[0]) return open[0].html_url;
        const { data: pr } = await octokit.rest.pulls.create({ owner, repo, base, head: branch, title, body });
        return pr.html_url;
      } catch (error) {
        explainWorkflowScope(error);
      }
    },
  };
}
