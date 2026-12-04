import { join } from "node:path";
import { MAC_CONFIG_KEYS } from "../config/config.js";
import type { InitGithubResult } from "../init/github.js";
import type { PlannedFile } from "../init/files.js";
import { hasInvalidTokens } from "../github/token-expiry.js";
import { INIT_SCOPES, READ_SCOPES, missingScopes, refreshCommand } from "../github/scopes.js";
import { compareVersions, DEFAULT_WORKFLOWS_REPO, installCommand, WORKFLOWS_REF } from "../version.js";

/**
 * `doctor`: cada comprobación es una función pura sobre datos ya leídos; dice qué está mal y cómo
 * arreglarlo. `fail` hace que doctor salga con 1; `warn` no.
 */

export type CheckStatus = "ok" | "warn" | "fail" | "skip";

export interface Check {
  section: string;
  name: string;
  status: CheckStatus;
  detail: string;
  /** Comando o paso para arreglarlo. */
  fix?: string;
}

const initFix = (repo: string) => `agent-runner init ${repo}`;

// --- GitHub (reutiliza la simulación de init) ---

const STEP_NAMES = { labels: "Etiquetas", project: "Project", link: "Vínculo", columns: "Columnas", settings: "Ajustes" };

export function githubChecks(result: InitGithubResult): Check[] {
  const section = "GitHub";
  if (result.outcome === "refused") {
    return [
      {
        section,
        name: "Repo privado",
        status: "fail",
        detail: "el repo es público; el agente solo trabaja en repos privados",
        fix: "Hazlo privado (Settings → General → Danger Zone)",
      },
    ];
  }
  return [
    { section, name: "Repo privado", status: "ok", detail: "privado" },
    ...result.steps.map((step): Check => ({
      section,
      name: STEP_NAMES[step.kind],
      status: step.action === "none" ? "ok" : "fail",
      detail: step.action === "none" ? step.detail : `falta: ${step.detail}`,
      ...(step.action === "none" ? {} : { fix: initFix(result.repo) }),
    })),
  ];
}

// --- Token de gh y la Mac ---

/** Scopes del token de gh: los de lectura son obligatorios; los de escritura, los usa init. */
export function tokenScopesCheck(scopes: readonly string[] | undefined, section = "GitHub"): Check {
  const name = "Token de gh";
  if (scopes === undefined) {
    return {
      section,
      name,
      status: "warn",
      detail: "el token no informa scopes (fine-grained o de app): no se pueden revisar",
    };
  }
  const missingRead = missingScopes(scopes, READ_SCOPES);
  if (missingRead.length > 0) {
    return {
      section,
      name,
      status: "fail",
      detail: `faltan ${missingRead.join(", ")} (tiene: ${scopes.join(", ") || "ninguno"})`,
      fix: refreshCommand(missingRead),
    };
  }
  const missingInit = missingScopes(scopes, INIT_SCOPES);
  if (missingInit.length > 0) {
    return {
      section,
      name,
      status: "warn",
      detail: `init necesitará ${missingInit.join(", ")}`,
      fix: refreshCommand(missingInit),
    };
  }
  return { section, name, status: "ok", detail: `scopes: ${scopes.join(", ")}` };
}

export function systemCheck(platform: string): Check {
  return platform === "darwin"
    ? { section: "Mac", name: "Sistema", status: "ok", detail: "macOS" }
    : { section: "Mac", name: "Sistema", status: "fail", detail: `${platform}: agent-runner solo funciona en macOS` };
}

export const MIN_NODE_MAJOR = 24;

export function nodeCheck(version: string): Check {
  const major = Number(version.split(".")[0]);
  return major >= MIN_NODE_MAJOR
    ? { section: "Mac", name: "Node.js", status: "ok", detail: version }
    : {
        section: "Mac",
        name: "Node.js",
        status: "fail",
        detail: `${version}; hace falta ${MIN_NODE_MAJOR} o superior`,
        fix: `nvm install ${MIN_NODE_MAJOR} y reinstala agent-runner`,
      };
}

export function ghAccountCheck(login: string | undefined): Check {
  return login
    ? { section: "GitHub", name: "Sesión de gh", status: "ok", detail: `sesión de ${login}` }
    : { section: "GitHub", name: "Sesión de gh", status: "fail", detail: "sin sesión de gh ni GH_TOKEN", fix: "gh auth login" };
}

/** `docker info`; undefined si el comando no existe. */
export function dockerCheck(
  result: { exitCode: number | null; stdout: string; stderr: string; timedOut?: boolean } | undefined,
): Check {
  const base = { section: "Sandbox", name: "Docker" };
  if (result === undefined) {
    return { ...base, status: "fail", detail: "docker no está instalado o no está en el PATH", fix: "Instala Docker Desktop" };
  }
  if (result.exitCode !== 0) {
    return {
      ...base,
      status: "fail",
      detail: result.timedOut
        ? "docker info no respondió a tiempo (Docker Desktop cerrado o arrancando)"
        : result.stderr.trim().split("\n")[0] || "Docker no responde",
      fix: "Abre Docker Desktop (el runner y sbx lo necesitan)",
    };
  }
  return { ...base, status: "ok", detail: `Docker ${result.stdout.trim()}` };
}

/** `sbx secret ls`: la credencial de Claude es el secret global `anthropic`. */
export function claudeCheck(secrets: string): Check {
  const base = { section: "Sandbox", name: "Credencial de Claude" };
  return /\banthropic\b/.test(secrets)
    ? { ...base, status: "ok", detail: "secret global anthropic en sbx" }
    : {
        ...base,
        status: "fail",
        detail: "sbx no tiene el secret anthropic",
        fix: "mkdir -p /tmp/claude-login && sbx run claude /tmp/claude-login, y dentro /login",
      };
}

/** Repos con runner en `~/.agent-runner`. */
export function reposCheck(repos: readonly string[]): Check {
  const base = { section: "Repos", name: "Repos activos" };
  return repos.length > 0
    ? { ...base, status: "ok", detail: `${repos.join(", ")} (revisa cada uno con agent-runner doctor owner/name)` }
    : { ...base, status: "ok", detail: "ninguno todavía (activa uno con agent-runner init owner/name)" };
}

// --- Archivos del flujo en la rama por defecto ---

export interface FileChecksInput {
  repo: string;
  defaultBranch: string | undefined;
  config:
    | { found: false }
    | { found: true; error: string }
    | { found: true; base: string; baseExists: boolean };
  /** planFiles sobre los archivos actuales (vacío si no hay config). */
  planned: PlannedFile[];
  /** URL del PR de init abierto, si hay. */
  initPr: string | undefined;
}

export function fileChecks({ repo, defaultBranch, config, planned, initPr }: FileChecksInput): Check[] {
  const section = "Archivos";
  const where = defaultBranch ? `en ${defaultBranch}` : "(repo vacío)";
  const pending = initPr ? `Revisa y mergea el PR de init: ${initPr}` : initFix(repo);
  if (!config.found) {
    return [{ section, name: "Config", status: "fail", detail: `no hay .github/agent-runner.yml ${where}`, fix: pending }];
  }
  if ("error" in config) {
    return [{ section, name: "Config", status: "fail", detail: config.error, fix: "Corrige .github/agent-runner.yml" }];
  }

  const checks: Check[] = [
    { section, name: "Config", status: "ok", detail: `.github/agent-runner.yml ${where}` },
    config.baseExists
      ? { section, name: "Rama destino", status: "ok", detail: config.base }
      : {
          section,
          name: "Rama destino",
          status: "fail",
          detail: `${config.base} no existe; las tareas quedarían en Blocked`,
          fix: `Crea la rama ${config.base} o cambia pullRequest.base`,
        },
  ];

  const missing = planned.filter((file) => file.action === "create").map((file) => file.path);
  const outdated = planned.filter((file) => file.action === "update").map((file) => file.path);
  const problems = [
    missing.length > 0 ? `faltan: ${missing.join(", ")}` : "",
    outdated.length > 0 ? `desactualizados: ${outdated.join(", ")}` : "",
  ].filter(Boolean);
  checks.push(
    problems.length === 0
      ? { section, name: "Archivos del flujo", status: "ok", detail: `${planned.length} al día` }
      : {
          section,
          name: "Archivos del flujo",
          status: missing.length > 0 ? "fail" : "warn",
          detail: problems.join("; "),
          fix: pending,
        },
  );
  return checks;
}

// --- Secrets ---

const SECRETS = ["AGENT_GH_TOKEN", "AGENT_SANDBOX_GH_TOKEN"];

export function secretChecks(repo: string, existing: readonly string[]): Check[] {
  return SECRETS.map((name) =>
    existing.includes(name)
      ? { section: "Secrets", name, status: "ok", detail: "configurado" }
      : {
          section: "Secrets",
          name,
          status: "fail",
          detail: "falta (init explica qué token crear)",
          fix: `gh secret set ${name} --repo ${repo}`,
        },
  );
}

/**
 * Issue "Rotar tokens del agente" abierto por el mantenimiento. doctor no puede leer los secrets
 * (solo el runner los recibe), así que el issue es la señal de que un token falla o está por vencer.
 */
export function tokenIssueCheck(issue: { number: number; url: string; body: string } | undefined): Check {
  const base = { section: "Secrets", name: "Issue de tokens" };
  if (!issue) return { ...base, status: "ok", detail: "el mantenimiento no reporta tokens inválidos ni por vencer" };
  const invalid = hasInvalidTokens(issue.body);
  return {
    ...base,
    status: invalid ? "fail" : "warn",
    detail: invalid ? `#${issue.number}: GitHub rechaza un token del agente` : `#${issue.number}: hay tokens por vencer`,
    fix: `Sigue los pasos de ${issue.url}`,
  };
}

// --- Paquete: acceso a los workflows reutilizables y versión del CLI ---

/** Visibilidad del repo de los workflows y, si es privado, su `access_level`. Vacío si no se pudo leer. */
export interface WorkflowsAccess {
  visibility?: string | undefined;
  level?: string | undefined;
}

const ALLOWED_LEVELS = ["user", "organization", "enterprise"];

export function accessCheck(access: WorkflowsAccess, repo: string, workflowsRepo = DEFAULT_WORKFLOWS_REPO): Check {
  const name = "Acceso a los workflows";
  const section = "Paquete";
  if (access.visibility === undefined) {
    return { section, name, status: "warn", detail: `no se pudo leer ${workflowsRepo}` };
  }
  // Los workflows de un repo público se pueden llamar desde cualquier repo.
  if (access.visibility === "public") return { section, name, status: "ok", detail: `${workflowsRepo}: público` };
  // Los de un repo privado, solo desde repos del mismo dueño y con el acceso abierto.
  const workflowsOwner = workflowsRepo.split("/")[0]!;
  const owner = repo.split("/")[0]!;
  if (owner.toLowerCase() !== workflowsOwner.toLowerCase()) {
    return {
      section,
      name,
      status: "fail",
      detail: `${repo} es de ${owner}: los workflows de ${workflowsRepo} (privado) solo se pueden usar desde repos de ${workflowsOwner}`,
      fix: `Usa los workflows públicos (quita workflows.repo) o un fork en ${owner} con init --workflows ${owner}/<repo>`,
    };
  }
  if (access.level === undefined) {
    return {
      section,
      name,
      status: "warn",
      detail: `no se pudo leer el acceso de ${workflowsRepo} (hace falta admin en ese repo)`,
    };
  }
  if (ALLOWED_LEVELS.includes(access.level)) {
    return { section, name, status: "ok", detail: `${workflowsRepo}: privado, acceso a nivel ${access.level}` };
  }
  return {
    section,
    name,
    status: "fail",
    detail: `${workflowsRepo} tiene access_level=${access.level}; los repos no pueden usar sus workflows`,
    fix: `gh api -X PUT repos/${workflowsRepo}/actions/permissions/access -f access_level=user`,
  };
}

/** Mayor `AGENT_RUNNER_REQUIRES` de los workflows reutilizables. */
export function requiredCliVersion(workflows: Record<string, string>): string | undefined {
  const versions = Object.values(workflows).flatMap((text) =>
    [...text.matchAll(/AGENT_RUNNER_REQUIRES:\s*"?(\d+\.\d+\.\d+)"?/g)].map((match) => match[1]!),
  );
  return versions.sort(compareVersions).at(-1);
}

/** Política de Actions del repo (`GET /repos/{owner}/{repo}/actions/permissions`). */
export interface ActionsPolicy {
  enabled: boolean;
  allowedActions?: string | undefined;
  shaPinningRequired?: boolean | undefined;
  /** `patterns_allowed`, solo con `allowedActions: "selected"`. */
  patterns?: string[] | undefined;
}

/** Patrón de GitHub (`*` es comodín) contra una referencia `owner/repo/ruta@ref`. */
function patternAllows(pattern: string, reference: string): boolean {
  const regex = new RegExp(`^${pattern.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`, "i");
  return regex.test(reference);
}

/**
 * En una organización es común que la política de Actions no deje usar workflows de otras cuentas
 * (`local_only`) o solo algunos (`selected`). Entonces GitHub no crea el run y la tarea "no hace nada".
 */
export function actionsPolicyCheck(
  policy: ActionsPolicy | undefined,
  repo: string,
  workflowsRepo = DEFAULT_WORKFLOWS_REPO,
  ref = WORKFLOWS_REF,
): Check {
  const name = "Política de Actions";
  const section = "Paquete";
  const settings = `https://github.com/${repo}/settings/actions`;
  const pattern = `${workflowsRepo}/.github/workflows/*@*`;
  if (policy === undefined) {
    return { section, name, status: "warn", detail: `no se pudo leer la política de Actions de ${repo} (hace falta admin)` };
  }
  if (!policy.enabled) {
    return { section, name, status: "fail", detail: `Actions está desactivado en ${repo}`, fix: `Actívalo en ${settings}` };
  }
  const sameOwner = repo.split("/")[0]!.toLowerCase() === workflowsRepo.split("/")[0]!.toLowerCase();
  const reference = `${workflowsRepo}/.github/workflows/run.yml@${ref}`;
  const allowed =
    policy.allowedActions === "all" ||
    policy.allowedActions === undefined ||
    sameOwner ||
    (policy.allowedActions === "selected" && (policy.patterns ?? []).some((p) => patternAllows(p, reference)));
  if (!allowed) {
    return {
      section,
      name,
      status: "fail",
      detail:
        policy.allowedActions === "local_only"
          ? `${repo} solo permite acciones y workflows de su cuenta; los de ${workflowsRepo} no se ejecutarán`
          : `ningún patrón permitido en ${repo} cubre los workflows de ${workflowsRepo}`,
      fix: `En ${settings} (o en la política de la organización) permite el patrón ${pattern}`,
    };
  }
  if (policy.shaPinningRequired) {
    return {
      section,
      name,
      status: "warn",
      detail: `${repo} exige fijar las acciones por SHA, y los callers usan ${workflowsRepo}@${ref}; si GitHub lo aplica a los workflows reutilizables, no se ejecutarán`,
    };
  }
  return {
    section,
    name,
    status: "ok",
    detail: policy.allowedActions === "all" || policy.allowedActions === undefined ? "permite todas las acciones" : `permite los workflows de ${workflowsRepo}`,
  };
}

export function cliVersionCheck(installed: string, workflows: Record<string, string>, ref = WORKFLOWS_REF): Check {
  const required = requiredCliVersion(workflows);
  const base = { section: "Paquete", name: "Versión del CLI" };
  if (required === undefined) return { ...base, status: "warn", detail: `${installed}; los workflows no piden versión` };
  if (compareVersions(installed, required) >= 0) {
    return { ...base, status: "ok", detail: `${installed} (los workflows @${ref} piden ${required})` };
  }
  return {
    ...base,
    status: "fail",
    detail: `la Mac tiene ${installed} y los workflows @${ref} piden ${required}`,
    fix: installCommand(required),
  };
}

// --- Runner en la Mac ---

export interface RunnerLocalInput {
  repo: string;
  /** `~/.agent-runner/<owner>/<repo>/runner`. */
  dir: string;
  /** Contenido de `.runner`, si existe. */
  runnerFile: string | undefined;
  /** El runner de antes de la Fase 6 (`~/actions-runner`) es de este repo. */
  legacy: boolean;
  /** Ruta del plist (`.service`), si el servicio está instalado. */
  servicePath: string | undefined;
  plist: string | undefined;
  /** launchd tiene cargado el servicio. */
  loaded: boolean;
  /** Herramientas del flujo que no se encuentran con el PATH de `.path`. */
  missingBins: string[];
}

export function runnerLocalChecks(input: RunnerLocalInput): Check[] {
  const section = "Runner (Mac)";
  const { repo, dir } = input;
  if (input.runnerFile === undefined) {
    const script = `~/.agent-runner/${repo}/${input.legacy ? "migrate-runner.sh" : "install-runner.sh"}`;
    return [
      {
        section,
        name: "Instalación",
        status: "fail",
        detail: input.legacy ? `el runner sigue en ~/actions-runner (ruta anterior)` : `no hay runner en ${dir}`,
        fix: `${initFix(repo)} y ejecuta: sh ${script}`,
      },
    ];
  }
  let url: string | undefined;
  try {
    url = (JSON.parse(input.runnerFile.replace(/^﻿/, "")) as { gitHubUrl?: string }).gitHubUrl;
  } catch {
    url = undefined;
  }
  const expected = `https://github.com/${repo}`;
  if (url !== expected) {
    return [
      {
        section,
        name: "Instalación",
        status: "fail",
        detail: `${dir} está registrado en ${url?.replace("https://github.com/", "") ?? "un repo desconocido"}`,
        fix: `Quita ese runner (./config.sh remove) y vuelve a ejecutar ${initFix(repo)}`,
      },
    ];
  }

  const checks: Check[] = [{ section, name: "Instalación", status: "ok", detail: dir }];
  if (input.servicePath === undefined || input.plist === undefined) {
    checks.push({
      section,
      name: "Servicio",
      status: "fail",
      detail: "el servicio de launchd no está instalado",
      fix: `cd ${dir} && GITHUB_ACTIONS_RUNNER_SERVICE_TEMPLATE="$PWD/.agent-runner.plist.template" ./svc.sh install && ./svc.sh start`,
    });
    return checks;
  }
  checks.push(
    input.loaded
      ? { section, name: "Servicio", status: "ok", detail: "cargado en launchd" }
      : { section, name: "Servicio", status: "fail", detail: "no está cargado en launchd", fix: `cd ${dir} && ./svc.sh start` },
  );
  const session = /<key>SessionCreate<\/key>\s*<(true|false)\s*\/>/.exec(input.plist)?.[1];
  checks.push(
    session === "false"
      ? { section, name: "SessionCreate", status: "ok", detail: "false (acceso al llavero para sbx)" }
      : {
          section,
          name: "SessionCreate",
          status: "fail",
          detail: `${session ?? "sin definir"}: sin acceso al llavero, sbx no encuentra la credencial de Claude`,
          fix: `plutil -replace SessionCreate -bool false ${input.servicePath} && cd ${dir} && ./svc.sh stop && ./svc.sh start`,
        },
  );
  checks.push(
    input.missingBins.length === 0
      ? { section, name: "PATH del runner", status: "ok", detail: "encuentra las herramientas del flujo" }
      : {
          section,
          name: "PATH del runner",
          status: "fail",
          detail: `no encuentra: ${input.missingBins.join(", ")}`,
          fix: `Agrega sus directorios a ${dir}/.path y reinicia el servicio (./svc.sh stop && ./svc.sh start)`,
        },
  );
  return checks;
}

// --- Runner en GitHub ---

export interface RemoteRunner {
  name: string;
  status: string;
  busy: boolean;
  labels: string[];
}

export const RUNNER_NAME = "mac-agent";

export interface MacConfigInput {
  /** `<AGENT_HOME>/config.env`. */
  path: string;
  /** Sus valores; undefined si no existe. */
  values: Record<string, string> | undefined;
  runnerDir: string;
  /** Contenido del `.env` del runner, si existe. */
  runnerEnv: string | undefined;
}

/** El archivo global de la Mac y los ajustes que el `.env` de este runner pisa (ganan sobre config.env). */
export function macConfigChecks({ path, values, runnerDir, runnerEnv }: MacConfigInput): Check[] {
  const section = "Runner (Mac)";
  const entries = Object.entries(values ?? {});
  const checks: Check[] = [
    {
      section,
      name: "Configuración global",
      status: "ok",
      detail:
        values === undefined
          ? `sin ${path}: valores por defecto`
          : `${path}: ${entries.length ? entries.map(([key, value]) => `${key}=${value}`).join(", ") : "vacío"}`,
    },
  ];
  const overridden = (runnerEnv ?? "")
    .split("\n")
    .map((line) => line.split("=")[0]?.trim() ?? "")
    .filter((key) => (MAC_CONFIG_KEYS as readonly string[]).includes(key));
  if (overridden.length) {
    const envFile = join(runnerDir, ".env");
    checks.push({
      section,
      name: "Runner .env",
      status: "warn",
      detail: `${envFile} define ${overridden.join(", ")}: en este runner gana sobre config.env`,
      fix: `Quítalo de ${envFile}, ponlo en ${path} y reinicia el runner (cd ${runnerDir} && ./svc.sh stop && ./svc.sh start)`,
    });
  }
  return checks;
}

export function runnerRemoteCheck(runners: readonly RemoteRunner[]): Check {
  const base = { section: "Runner (GitHub)", name: RUNNER_NAME };
  const runner = runners.find((r) => r.name === RUNNER_NAME);
  if (!runner) return { ...base, status: "fail", detail: "no está registrado en el repo", fix: "Ejecuta el script de init" };
  if (!runner.labels.includes("agent")) {
    return { ...base, status: "fail", detail: "no tiene la etiqueta agent", fix: "Agrégala en Settings → Actions → Runners" };
  }
  if (runner.status !== "online") {
    return { ...base, status: "fail", detail: runner.status, fix: "Arranca el servicio del runner (./svc.sh start)" };
  }
  return { ...base, status: "ok", detail: runner.busy ? "online (ocupado con un job)" : "online" };
}

// --- sbx en la Mac ---

/** `sbx diagnose`: cada `✗` es un fallo; sin sesión de Docker (vence), ninguna tarea crea su sandbox. */
export function sbxCheck(diagnose: string): Check {
  const base = { section: "Sandbox", name: "sbx" };
  const results = diagnose.split("\n").filter((line) => /^\s*[✓!✗⊘]\s/.test(line));
  if (results.length === 0) {
    return { ...base, status: "warn", detail: "sbx diagnose no devolvió resultados", fix: "Ejecuta sbx diagnose" };
  }
  const failed = results.filter((line) => line.trim().startsWith("✗")).map((line) => line.trim().slice(1).trim());
  if (failed.length === 0) return { ...base, status: "ok", detail: "sbx diagnose sin errores" };
  return {
    ...base,
    status: "fail",
    detail: failed.join("; "),
    fix: failed.some((line) => line.startsWith("Authentication"))
      ? "sbx login (la sesión de Docker vence; ejecútalo desde tu terminal)"
      : "Revisa sbx diagnose",
  };
}

// --- Plantilla propia de sbx ---

export interface TemplateImage {
  repository: string;
  tag: string;
  created_at: string;
}

const BASE_TEMPLATE = "docker.io/docker/sandbox-templates:claude-code-docker";

const imageRef = (image: TemplateImage) => `${image.repository}:${image.tag}`;
const shortRef = (ref: string) => ref.replace(/^docker\.io\/(library\/)?/, "");

export function templateCheck(template: string | undefined, images: readonly TemplateImage[]): Check | undefined {
  if (template === undefined) return undefined;
  const base = { section: "Sandbox", name: `Plantilla ${template}` };
  const wanted = shortRef(template.includes(":") ? template : `${template}:latest`);
  const image = images.find((candidate) => shortRef(imageRef(candidate)) === wanted);
  if (!image) {
    return { ...base, status: "fail", detail: "no está cargada en sbx (sbx template ls)", fix: "Constrúyela y cárgala con sbx template load" };
  }
  const official = images.find((candidate) => imageRef(candidate) === BASE_TEMPLATE);
  if (official && Date.parse(official.created_at) > Date.parse(image.created_at)) {
    return {
      ...base,
      status: "warn",
      detail: `la base claude-code-docker (${official.created_at.slice(0, 10)}) es más nueva que la plantilla (${image.created_at.slice(0, 10)})`,
      fix: "Reconstruye la plantilla sobre la base actual y vuelve a cargarla",
    };
  }
  return { ...base, status: "ok", detail: `cargada (${image.created_at.slice(0, 10)})` };
}

// --- Prueba del token del agente en un sandbox (en el runner) ---

export type TokenTest =
  | { kind: "skipped"; reason: string }
  | { kind: "timeout"; url: string }
  | { kind: "run"; conclusion: string; url: string; failedSteps: string[] };

export function tokenTestCheck(test: TokenTest): Check {
  const base = { section: "Sandbox", name: "Token del agente" };
  if (test.kind === "skipped") return { ...base, status: "skip", detail: `no se probó: ${test.reason}` };
  if (test.kind === "timeout") {
    return { ...base, status: "warn", detail: "el run no terminó a tiempo (¿runner ocupado?)", fix: `Revisa: ${test.url}` };
  }
  if (test.conclusion === "success") {
    return { ...base, status: "ok", detail: `en un sandbox del runner: gh, lectura y push (${test.url})` };
  }
  return {
    ...base,
    status: "fail",
    detail: `${test.conclusion}${test.failedSteps.length > 0 ? ` en: ${test.failedSteps.join(", ")}` : ""}`,
    fix: `Revisa el log: ${test.url}`,
  };
}

// --- Salida ---

const MARKS: Record<CheckStatus, string> = { ok: "✓", warn: "!", fail: "✗", skip: "-" };

export function formatDoctor(repo: string, checks: readonly Check[]): string {
  const lines = [`doctor ${repo}`];
  let section: string | undefined;
  for (const check of checks) {
    if (check.section !== section) {
      section = check.section;
      lines.push("", section);
    }
    lines.push(`  ${MARKS[check.status]} ${check.name}: ${check.detail}`);
    if (check.fix && check.status !== "ok") lines.push(`      → ${check.fix}`);
  }
  const failed = checks.filter((check) => check.status === "fail").length;
  const warned = checks.filter((check) => check.status === "warn").length;
  lines.push(
    "",
    failed === 0
      ? `Todo listo${warned > 0 ? ` (${warned} aviso${warned === 1 ? "" : "s"})` : ""}.`
      : `${failed} problema${failed === 1 ? "" : "s"}${warned > 0 ? ` y ${warned} aviso${warned === 1 ? "" : "s"}` : ""}.`,
  );
  return lines.join("\n");
}

export const doctorExitCode = (checks: readonly Check[]): 0 | 1 => (checks.some((check) => check.status === "fail") ? 1 : 0);
