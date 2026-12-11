import { dirname, join } from "node:path";
import { parse as parseYaml } from "yaml";
import { MAC_CONFIG_KEYS } from "../config/config.js";
import type { InitGithubResult } from "../init/github.js";
import type { PlannedFile } from "../init/files.js";
import { initMessages } from "../init/messages.js";
import { hasInvalidTokens } from "../github/token-expiry.js";
import { INIT_SCOPES, READ_SCOPES, missingScopes, refreshCommand } from "../github/scopes.js";
import { doctorMessages as msg } from "./messages.js";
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

const initFix = (repo: string) => msg().initFix(repo);

// --- GitHub (reutiliza la simulación de init) ---

export function githubChecks(result: InitGithubResult): Check[] {
  const m = msg();
  const section = m.sections.github;
  if (result.outcome === "refused") {
    return [
      { section, name: m.github.privateRepo, status: "fail", detail: m.github.isPublic, fix: m.github.makePrivate },
    ];
  }
  return [
    { section, name: m.github.privateRepo, status: "ok", detail: m.github.private },
    ...result.steps.map((step): Check => ({
      section,
      name: initMessages().github.steps[step.kind],
      status: step.action === "none" ? "ok" : "fail",
      detail: step.action === "none" ? step.detail : m.github.missing(step.detail),
      ...(step.action === "none" ? {} : { fix: initFix(result.repo) }),
    })),
  ];
}

// --- Token de gh y la Mac ---

/** Scopes del token de gh: los de lectura son obligatorios; los de escritura, los usa init. */
export function tokenScopesCheck(scopes: readonly string[] | undefined, section = msg().sections.github): Check {
  const m = msg();
  const name = m.token.name;
  if (scopes === undefined) return { section, name, status: "warn", detail: m.token.noScopes };
  const missingRead = missingScopes(scopes, READ_SCOPES);
  if (missingRead.length > 0) {
    return {
      section,
      name,
      status: "fail",
      detail: m.token.missing(missingRead.join(", "), scopes.join(", ")),
      fix: refreshCommand(missingRead),
    };
  }
  const missingInit = missingScopes(scopes, INIT_SCOPES);
  if (missingInit.length > 0) {
    return {
      section,
      name,
      status: "warn",
      detail: m.token.initNeeds(missingInit.join(", ")),
      fix: refreshCommand(missingInit),
    };
  }
  return { section, name, status: "ok", detail: m.token.scopes(scopes.join(", ")) };
}

export function systemCheck(platform: string): Check {
  const m = msg();
  const base = { section: m.sections.mac, name: m.mac.system };
  return platform === "darwin"
    ? { ...base, status: "ok", detail: "macOS" }
    : { ...base, status: "fail", detail: m.mac.onlyMac(platform) };
}

export const MIN_NODE_MAJOR = 24;

export function nodeCheck(version: string): Check {
  const m = msg();
  const base = { section: m.sections.mac, name: "Node.js" };
  const major = Number(version.split(".")[0]);
  return major >= MIN_NODE_MAJOR
    ? { ...base, status: "ok", detail: version }
    : { ...base, status: "fail", detail: m.mac.nodeTooOld(version, MIN_NODE_MAJOR), fix: m.mac.nodeFix(MIN_NODE_MAJOR) };
}

export function ghAccountCheck(login: string | undefined): Check {
  const m = msg();
  const base = { section: m.sections.github, name: m.token.session };
  return login
    ? { ...base, status: "ok", detail: m.token.sessionOf(login) }
    : { ...base, status: "fail", detail: m.token.noSession, fix: "gh auth login" };
}

/** `docker info`; undefined si el comando no existe. */
export function dockerCheck(
  result: { exitCode: number | null; stdout: string; stderr: string; timedOut?: boolean } | undefined,
): Check {
  const m = msg();
  const base = { section: m.sections.sandbox, name: "Docker" };
  if (result === undefined) return { ...base, status: "fail", detail: m.mac.dockerMissing, fix: m.mac.installDocker };
  if (result.exitCode !== 0) {
    return {
      ...base,
      status: "fail",
      detail: result.timedOut ? m.mac.dockerTimeout : result.stderr.trim().split("\n")[0] || m.mac.dockerDown,
      fix: m.mac.openDocker,
    };
  }
  return { ...base, status: "ok", detail: `Docker ${result.stdout.trim()}` };
}

/** `sbx secret ls`: la credencial de Claude es el secret global `anthropic`. */
export function claudeCheck(secrets: string): Check {
  const m = msg();
  const base = { section: m.sections.sandbox, name: m.mac.claude };
  return /\banthropic\b/.test(secrets)
    ? { ...base, status: "ok", detail: m.mac.claudeOk }
    : { ...base, status: "fail", detail: m.mac.claudeMissing, fix: m.mac.claudeFix };
}

/** Repos con runner en `~/.agent-runner`. */
export function reposCheck(repos: readonly string[]): Check {
  const m = msg();
  const base = { section: m.sections.repos, name: m.mac.repos };
  return { ...base, status: "ok", detail: repos.length > 0 ? m.mac.reposList(repos.join(", ")) : m.mac.noRepos };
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
  const m = msg();
  const section = m.sections.files;
  const where = defaultBranch ? m.files.onBranch(defaultBranch) : m.files.emptyRepo;
  const pending = initPr ? m.files.reviewInitPr(initPr) : initFix(repo);
  if (!config.found) {
    return [{ section, name: "Config", status: "fail", detail: m.files.noConfig(where), fix: pending }];
  }
  if ("error" in config) {
    return [{ section, name: "Config", status: "fail", detail: config.error, fix: m.files.fixConfig }];
  }

  const checks: Check[] = [
    { section, name: "Config", status: "ok", detail: m.files.configAt(where) },
    config.baseExists
      ? { section, name: m.files.base, status: "ok", detail: config.base }
      : {
          section,
          name: m.files.base,
          status: "fail",
          detail: m.files.baseMissing(config.base),
          fix: m.files.baseFix(config.base),
        },
  ];

  const missing = planned.filter((file) => file.action === "create").map((file) => file.path);
  const outdated = planned.filter((file) => file.action === "update").map((file) => file.path);
  const problems = [
    missing.length > 0 ? m.files.missing(missing.join(", ")) : "",
    outdated.length > 0 ? m.files.outdated(outdated.join(", ")) : "",
  ].filter(Boolean);
  checks.push(
    problems.length === 0
      ? { section, name: m.files.flow, status: "ok", detail: m.files.upToDate(planned.length) }
      : {
          section,
          name: m.files.flow,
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
  const m = msg();
  const section = m.sections.secrets;
  return SECRETS.map((name) =>
    existing.includes(name)
      ? { section, name, status: "ok", detail: m.secrets.set }
      : {
          section,
          name,
          status: "fail",
          detail: m.secrets.missing,
          fix: `gh secret set ${name} --repo ${repo}`,
        },
  );
}

/**
 * Issue "Rotar tokens del agente" abierto por el mantenimiento. doctor no puede leer los secrets
 * (solo el runner los recibe), así que el issue es la señal de que un token falla o está por vencer.
 */
export function tokenIssueCheck(issue: { number: number; url: string; body: string } | undefined): Check {
  const m = msg();
  const base = { section: m.sections.secrets, name: m.secrets.issue };
  if (!issue) return { ...base, status: "ok", detail: m.secrets.noIssue };
  const invalid = hasInvalidTokens(issue.body);
  return {
    ...base,
    status: invalid ? "fail" : "warn",
    detail: invalid ? m.secrets.invalid(issue.number) : m.secrets.expiring(issue.number),
    fix: m.secrets.followIssue(issue.url),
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
  const m = msg();
  const name = m.access.name;
  const section = m.sections.package;
  if (access.visibility === undefined) return { section, name, status: "warn", detail: m.access.unreadable(workflowsRepo) };
  // Los workflows de un repo público se pueden llamar desde cualquier repo.
  if (access.visibility === "public") return { section, name, status: "ok", detail: m.access.public(workflowsRepo) };
  // Los de un repo privado, solo desde repos del mismo dueño y con el acceso abierto.
  const workflowsOwner = workflowsRepo.split("/")[0]!;
  const owner = repo.split("/")[0]!;
  if (owner.toLowerCase() !== workflowsOwner.toLowerCase()) {
    return {
      section,
      name,
      status: "fail",
      detail: m.access.otherOwner(repo, owner, workflowsRepo, workflowsOwner),
      fix: m.access.otherOwnerFix(owner),
    };
  }
  if (access.level === undefined) return { section, name, status: "warn", detail: m.access.levelUnreadable(workflowsRepo) };
  if (ALLOWED_LEVELS.includes(access.level)) {
    return { section, name, status: "ok", detail: m.access.privateLevel(workflowsRepo, access.level) };
  }
  return {
    section,
    name,
    status: "fail",
    detail: m.access.blocked(workflowsRepo, access.level),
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
  const m = msg();
  const name = m.policy.name;
  const section = m.sections.package;
  const settings = `https://github.com/${repo}/settings/actions`;
  const pattern = `${workflowsRepo}/.github/workflows/*@*`;
  if (policy === undefined) {
    return { section, name, status: "warn", detail: m.policy.unreadable(repo) };
  }
  if (!policy.enabled) {
    return { section, name, status: "fail", detail: m.policy.disabled(repo), fix: m.policy.enable(settings) };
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
          ? m.policy.localOnly(repo, workflowsRepo)
          : m.policy.noPattern(repo, workflowsRepo),
      fix: m.policy.allowPattern(settings, pattern),
    };
  }
  if (policy.shaPinningRequired) {
    return {
      section,
      name,
      status: "warn",
      detail: m.policy.shaPinning(repo, `${workflowsRepo}@${ref}`),
    };
  }
  return {
    section,
    name,
    status: "ok",
    detail:
      policy.allowedActions === "all" || policy.allowedActions === undefined
        ? m.policy.allowsAll
        : m.policy.allowsWorkflows(workflowsRepo),
  };
}

export function cliVersionCheck(installed: string, workflows: Record<string, string>, ref = WORKFLOWS_REF): Check {
  const m = msg();
  const required = requiredCliVersion(workflows);
  const base = { section: m.sections.package, name: m.cli.name };
  if (required === undefined) return { ...base, status: "warn", detail: m.cli.noRequirement(installed) };
  if (compareVersions(installed, required) >= 0) {
    return { ...base, status: "ok", detail: m.cli.ok(installed, ref, required) };
  }
  return {
    ...base,
    status: "fail",
    detail: m.cli.tooOld(installed, ref, required),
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
  /** `node` y `agent-runner` que encuentra el PATH de `.path`; undefined si no encuentra node. */
  runtime?: RunnerRuntime | undefined;
  /** El `node` y el CLI de esta terminal. */
  current?: CurrentRuntime;
}

/** Lo que el runner ejecuta: el primer `node` y el primer `agent-runner` de su `.path`. */
export interface RunnerRuntime {
  /** Ruta donde lo encontró el PATH, y su ruta real (sin enlaces). */
  node: string;
  nodeReal: string;
  nodeVersion: string;
  /** El `agent-runner` del PATH y su `--version` ejecutado con ese node; undefined si no lo encuentra. */
  cli: { path: string; version: string } | undefined;
}

/** El `node` (ruta real) y el CLI de la terminal que ejecuta `doctor`. */
export interface CurrentRuntime {
  node: string;
  nodeVersion: string;
  version: string;
}

/** Node del runner contra el de la terminal (D6, Fase 12). */
export function runnerNodeCheck(runtime: RunnerRuntime, current: CurrentRuntime, name = msg().runner.node): Check {
  const m = msg();
  const base = { section: m.sections.runnerMac, name, fix: m.runner.nodeFix(installCommand(current.version)) };
  if (Number(runtime.nodeVersion.split(".")[0]) < MIN_NODE_MAJOR) {
    return { ...base, status: "fail", detail: m.runner.nodeTooOld(runtime.nodeVersion, runtime.node, MIN_NODE_MAJOR) };
  }
  const { cli } = runtime;
  if (cli && dirname(cli.path) !== dirname(runtime.node)) {
    return { ...base, status: "warn", detail: m.runner.nodeCliElsewhere(cli.path, runtime.node) };
  }
  if (cli && cli.version !== current.version) {
    return { ...base, status: "warn", detail: m.runner.nodeCliVersion(cli.version, current.version) };
  }
  if (runtime.nodeReal !== current.node) {
    return { ...base, status: "warn", detail: m.runner.nodeOther(runtime.nodeVersion, runtime.node, current.nodeVersion, current.node) };
  }
  return { section: base.section, name, status: "ok", detail: m.runner.nodeOk(runtime.nodeVersion, cli?.version ?? "?") };
}

/** `doctor` de la Mac: Node de todos los runners. Un solo ok si todos están bien; si no, uno por runner con problemas. */
export function runnersNodeChecks(
  runners: readonly { repo: string; runtime: RunnerRuntime | undefined }[],
  current: CurrentRuntime,
): Check[] {
  const m = msg();
  const section = m.sections.repos;
  const problems = runners.flatMap(({ repo, runtime }): Check[] => {
    const name = m.runner.nodeOf(repo);
    if (!runtime) {
      return [{ section, name, status: "fail", detail: m.runner.nodeMissing, fix: m.runner.nodeFix(installCommand(current.version)) }];
    }
    const check = runnerNodeCheck(runtime, current, name);
    return check.status === "ok" ? [] : [{ ...check, section }];
  });
  if (problems.length > 0 || runners.length === 0) return problems;
  return [{ section, name: m.runner.nodes, status: "ok", detail: m.runner.nodesOk(runners.length, current.nodeVersion) }];
}

export function runnerLocalChecks(input: RunnerLocalInput): Check[] {
  const m = msg();
  const section = m.sections.runnerMac;
  const { repo, dir } = input;
  if (input.runnerFile === undefined) {
    const script = `~/.agent-runner/${repo}/${input.legacy ? "migrate-runner.sh" : "install-runner.sh"}`;
    return [
      {
        section,
        name: m.runner.install,
        status: "fail",
        detail: input.legacy ? m.runner.legacy : m.runner.none(dir),
        fix: m.runner.runScript(initFix(repo), script),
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
        name: m.runner.install,
        status: "fail",
        detail: m.runner.otherRepo(dir, url?.replace("https://github.com/", "") ?? m.runner.unknownRepo),
        fix: m.runner.removeOther(initFix(repo)),
      },
    ];
  }

  const checks: Check[] = [{ section, name: m.runner.install, status: "ok", detail: dir }];
  if (input.servicePath === undefined || input.plist === undefined) {
    checks.push({
      section,
      name: m.runner.service,
      status: "fail",
      detail: m.runner.noService,
      fix: `cd ${dir} && GITHUB_ACTIONS_RUNNER_SERVICE_TEMPLATE="$PWD/.agent-runner.plist.template" ./svc.sh install && ./svc.sh start`,
    });
    return checks;
  }
  checks.push(
    input.loaded
      ? { section, name: m.runner.service, status: "ok", detail: m.runner.loaded }
      : { section, name: m.runner.service, status: "fail", detail: m.runner.notLoaded, fix: `cd ${dir} && ./svc.sh start` },
  );
  const session = /<key>SessionCreate<\/key>\s*<(true|false)\s*\/>/.exec(input.plist)?.[1];
  checks.push(
    session === "false"
      ? { section, name: "SessionCreate", status: "ok", detail: m.runner.sessionOk }
      : {
          section,
          name: "SessionCreate",
          status: "fail",
          detail: m.runner.sessionBad(session),
          fix: `plutil -replace SessionCreate -bool false ${input.servicePath} && cd ${dir} && ./svc.sh stop && ./svc.sh start`,
        },
  );
  checks.push(
    input.missingBins.length === 0
      ? { section, name: m.runner.path, status: "ok", detail: m.runner.pathOk }
      : {
          section,
          name: m.runner.path,
          status: "fail",
          detail: m.runner.pathMissing(input.missingBins.join(", ")),
          fix: m.runner.pathFix(dir),
        },
  );
  if (input.runtime && input.current) checks.push(runnerNodeCheck(input.runtime, input.current));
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
  const m = msg();
  const section = m.sections.runnerMac;
  const entries = Object.entries(values ?? {});
  const checks: Check[] = [
    {
      section,
      name: m.runner.globalConfig,
      status: "ok",
      detail:
        values === undefined
          ? m.runner.noGlobalConfig(path)
          : `${path}: ${entries.length ? entries.map(([key, value]) => `${key}=${value}`).join(", ") : m.runner.empty}`,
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
      detail: m.runner.envOverrides(envFile, overridden.join(", ")),
      fix: m.runner.envFix(envFile, path, runnerDir),
    });
  }
  return checks;
}

export function runnerRemoteCheck(runners: readonly RemoteRunner[]): Check {
  const m = msg();
  const base = { section: m.sections.runnerGithub, name: RUNNER_NAME };
  const runner = runners.find((r) => r.name === RUNNER_NAME);
  if (!runner) return { ...base, status: "fail", detail: m.runner.notRegistered, fix: m.runner.runInitScript };
  if (!runner.labels.includes("agent")) {
    return { ...base, status: "fail", detail: m.runner.noLabel, fix: m.runner.addLabel };
  }
  if (runner.status !== "online") {
    return { ...base, status: "fail", detail: runner.status, fix: m.runner.startService };
  }
  return { ...base, status: "ok", detail: runner.busy ? m.runner.busy : m.runner.online };
}

// --- sbx en la Mac ---

/** `sbx diagnose`: cada `✗` es un fallo; sin sesión de Docker (vence), ninguna tarea crea su sandbox. */
export function sbxCheck(diagnose: string): Check {
  const m = msg();
  const base = { section: m.sections.sandbox, name: "sbx" };
  const results = diagnose.split("\n").filter((line) => /^\s*[✓!✗⊘]\s/.test(line));
  if (results.length === 0) return { ...base, status: "warn", detail: m.sbx.noResults, fix: m.sbx.runDiagnose };
  const failed = results.filter((line) => line.trim().startsWith("✗")).map((line) => line.trim().slice(1).trim());
  if (failed.length === 0) return { ...base, status: "ok", detail: m.sbx.ok };
  return {
    ...base,
    status: "fail",
    detail: failed.join("; "),
    fix: failed.some((line) => line.startsWith("Authentication")) ? m.sbx.login : m.sbx.reviewDiagnose,
  };
}

// --- Rutas protegidas ---

/** `agent.protectedPaths` debe incluir `.claude/`: skills y configuración del agente en el repo (D5, Fase 12). */
export function protectedPathsCheck(paths: readonly string[]): Check {
  const m = msg();
  const base = { section: m.sections.files, name: m.sbx.protectedPaths };
  const covered = paths.some((path) => path.replace(/^\.\//, "").replace(/\/+$/, "") === ".claude");
  if (covered) return { ...base, status: "ok", detail: paths.join(", ") };
  const line = `protectedPaths: [${[...paths, ".claude/"].map((path) => JSON.stringify(path)).join(", ")}]`;
  return { ...base, status: "warn", detail: m.sbx.protectedPathsNoClaude(paths.join(", ")), fix: m.sbx.protectedPathsFix(line) };
}

// --- Skills ---

/** Carpeta de skills de sbx: se monta en `~/.claude/skills` de todos los sandboxes, en solo lectura. */
export const SBX_SKILLS_DIR = "~/Library/Application Support/com.docker.sandboxes/sandboxes/agent-skills";

/** Una carpeta de `.claude/skills/` del repo y su SKILL.md (undefined si no tiene). */
export interface RepoSkill {
  dir: string;
  skillMd: string | undefined;
}

/** Problema del SKILL.md, o undefined si tiene frontmatter con `name` y `description`. */
function skillProblem(skillMd: string | undefined): string | undefined {
  const m = msg().sbx;
  if (skillMd === undefined) return m.skillNoFile;
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(skillMd)?.[1];
  let data: unknown;
  try {
    data = frontmatter === undefined ? {} : parseYaml(frontmatter);
  } catch {
    return m.skillBadYaml;
  }
  const record = (data ?? {}) as Record<string, unknown>;
  const missing = ["name", "description"].filter((key) => typeof record[key] !== "string" || !(record[key] as string).trim());
  return missing.length > 0 ? m.skillMissing(missing.join(", ")) : undefined;
}

/** Skills de `.claude/skills/` del repo (rama por defecto). Sin la carpeta, no se muestra. */
export function repoSkillsCheck(skills: readonly RepoSkill[] | undefined): Check | undefined {
  if (!skills?.length) return undefined;
  const m = msg();
  const base = { section: m.sections.files, name: m.sbx.repoSkills };
  const problems = skills.flatMap(({ dir, skillMd }) => {
    const problem = skillProblem(skillMd);
    return problem ? [`${dir}: ${problem}`] : [];
  });
  if (problems.length > 0) return { ...base, status: "warn", detail: problems.join("; "), fix: m.sbx.repoSkillsFix };
  return { ...base, status: "ok", detail: m.sbx.repoSkillsOk(skills.map(({ dir }) => dir).join(", ")) };
}

/** Carpeta de skills de sbx: por D4 (Fase 12) no hay skills globales, así que debe estar vacía. */
export function sbxSkillsCheck(entries: readonly string[] | undefined): Check {
  const m = msg();
  const base = { section: m.sections.sandbox, name: m.sbx.sbxSkills };
  const visible = (entries ?? []).filter((entry) => !entry.startsWith("."));
  if (visible.length === 0) return { ...base, status: "ok", detail: m.sbx.sbxSkillsEmpty };
  return { ...base, status: "warn", detail: m.sbx.sbxSkillsFound(visible.join(", "), SBX_SKILLS_DIR), fix: m.sbx.sbxSkillsFix };
}

// --- MCP (`sandbox.mcp`) ---

export interface McpRegistryEntry {
  name: string;
  type: string;
  status: string;
}

/** Modo de MCP del sandbox del repo y servidores cargados; `exists: false` si todavía no se creó. */
export interface SandboxMcpState {
  exists: boolean;
  mode: string;
  servers: string[];
}

/**
 * Un chequeo por servidor de `sandbox.mcp` contra el registro de la Mac (`sbx mcp ls`) y uno del
 * sandbox: avisa de MCP dinámico aunque el repo no declare servidores (el agente podría agregarlos).
 */
export function mcpChecks(
  declared: string[] | undefined,
  registry: readonly McpRegistryEntry[],
  sandbox: SandboxMcpState,
): Check[] {
  const m = msg();
  const section = m.sections.sandbox;
  const checks: Check[] = (declared ?? []).map((server): Check => {
    const base = { section, name: m.sbx.mcp(server) };
    const info = registry.find((entry) => entry.name === server);
    if (!info) return { ...base, status: "fail", detail: m.sbx.mcpMissing, fix: m.sbx.mcpAdd(server) };
    if (info.type === "local") return { ...base, status: "fail", detail: m.sbx.mcpLocal, fix: m.sbx.mcpUseRemote };
    if (info.status === "needs-auth") {
      return { ...base, status: "warn", detail: m.sbx.mcpNeedsAuth, fix: m.sbx.mcpAuth(server) };
    }
    return { ...base, status: "ok", detail: m.sbx.mcpReady };
  });

  const base = { section, name: m.sbx.mcpSandbox };
  if (sandbox.exists && sandbox.mode !== "static") {
    checks.push({ ...base, status: "warn", detail: m.sbx.mcpDynamic, fix: m.sbx.mcpReset });
  } else if (declared?.length) {
    const loaded = declared.filter((server) => sandbox.servers.includes(server));
    const pending = declared.filter((server) => !sandbox.servers.includes(server));
    checks.push({ ...base, status: "ok", detail: m.sbx.mcpLoaded(loaded.join(", "), pending.join(", ")) });
  }
  return checks;
}

// --- Red del sandbox (`sandbox.network`) ---

/** Reglas de red propias del sandbox del repo; `exists: false` si todavía no se creó. */
export interface SandboxNetworkState {
  exists: boolean;
  applied: string[];
}

/**
 * Compara `sandbox.network` con las reglas del sandbox. Las diferencias no fallan: el orquestador
 * las sincroniza al empezar cada tarea. Sin la clave, solo avisa de las reglas agregadas a mano.
 */
export function networkCheck(declared: string[] | undefined, state: SandboxNetworkState): Check | undefined {
  const m = msg();
  const base = { section: m.sections.sandbox, name: m.sbx.network };
  const list = (rules: readonly string[]) => rules.join(", ");
  if (declared === undefined) {
    if (state.applied.length === 0) return undefined;
    return { ...base, status: "warn", detail: m.sbx.networkManual(list(state.applied)), fix: m.sbx.networkDeclare };
  }
  if (!state.exists) {
    return { ...base, status: "ok", detail: declared.length ? m.sbx.networkPending(list(declared)) : m.sbx.networkNone };
  }
  const missing = declared.filter((rule) => !state.applied.includes(rule));
  const extra = state.applied.filter((rule) => !declared.includes(rule));
  if (missing.length + extra.length > 0) {
    return { ...base, status: "ok", detail: m.sbx.networkDrift(list(missing), list(extra)) };
  }
  return { ...base, status: "ok", detail: declared.length ? m.sbx.networkApplied(list(declared)) : m.sbx.networkNone };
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
  const m = msg();
  const base = { section: m.sections.sandbox, name: m.sbx.template(template) };
  const wanted = shortRef(template.includes(":") ? template : `${template}:latest`);
  const image = images.find((candidate) => shortRef(imageRef(candidate)) === wanted);
  if (!image) {
    return { ...base, status: "fail", detail: m.sbx.templateMissing, fix: m.sbx.templateLoad };
  }
  const official = images.find((candidate) => imageRef(candidate) === BASE_TEMPLATE);
  if (official && Date.parse(official.created_at) > Date.parse(image.created_at)) {
    return {
      ...base,
      status: "warn",
      detail: m.sbx.templateStale(official.created_at.slice(0, 10), image.created_at.slice(0, 10)),
      fix: m.sbx.templateRebuild,
    };
  }
  return { ...base, status: "ok", detail: m.sbx.templateLoaded(image.created_at.slice(0, 10)) };
}

// --- Prueba del token del agente en un sandbox (en el runner) ---

export type TokenTest =
  | { kind: "skipped"; reason: string }
  | { kind: "timeout"; url: string }
  | { kind: "run"; conclusion: string; url: string; failedSteps: string[] };

export function tokenTestCheck(test: TokenTest): Check {
  const m = msg();
  const base = { section: m.sections.sandbox, name: m.tokenTest.name };
  if (test.kind === "skipped") return { ...base, status: "skip", detail: m.tokenTest.skipped(test.reason) };
  if (test.kind === "timeout") {
    return { ...base, status: "warn", detail: m.tokenTest.timeout, fix: m.tokenTest.review(test.url) };
  }
  if (test.conclusion === "success") return { ...base, status: "ok", detail: m.tokenTest.ok(test.url) };
  return {
    ...base,
    status: "fail",
    detail: `${test.conclusion}${test.failedSteps.length > 0 ? m.tokenTest.failedIn(test.failedSteps.join(", ")) : ""}`,
    fix: m.tokenTest.reviewLog(test.url),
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
  const m = msg();
  lines.push("", failed === 0 ? m.summary.ready(warned) : m.summary.problems(failed, warned));
  return lines.join("\n");
}

export const doctorExitCode = (checks: readonly Check[]): 0 | 1 => (checks.some((check) => check.status === "fail") ? 1 : 0);
