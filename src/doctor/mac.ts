import {
  claudeCheck,
  dockerCheck,
  ghAccountCheck,
  macConfigChecks,
  nodeCheck,
  reposCheck,
  sbxCheck,
  sbxSkillsCheck,
  runnersNodeChecks,
  type CurrentRuntime,
  type RunnerRuntime,
  systemCheck,
  tokenScopesCheck,
  type Check,
  type MacConfigInput,
} from "./checks.js";
import { doctorMessages as msg } from "./messages.js";

/** `agent-runner doctor` sin repo: lo que la Mac necesita antes de activar cualquier repo. */
export interface MacDoctorDeps {
  platform: string;
  nodeVersion: string;
  /** Versión del CLI instalado. */
  version: string;
  /** Cuenta y scopes del token de gh (sesión o GH_TOKEN); undefined sin token. */
  githubAccount(): Promise<{ login: string; scopes: string[] | undefined } | undefined>;
  /** `docker info`; undefined si docker no existe. */
  docker(): Promise<{ exitCode: number | null; stdout: string; stderr: string; timedOut?: boolean } | undefined>;
  sbxDiagnose(): Promise<string>;
  /** Salida de `sbx secret ls` (nombres de servicio, sin valores). */
  sbxSecrets(): Promise<string>;
  macConfig(): Promise<MacConfigInput>;
  /** Repos con runner en `~/.agent-runner`. */
  repos(): Promise<string[]>;
  /** Entradas de la carpeta de skills de sbx; undefined si no existe. */
  sbxSkills(): Promise<string[] | undefined>;
  /** El node (ruta real) y el CLI de esta terminal. */
  current: CurrentRuntime;
  /** Node y agent-runner que encuentra el `.path` de cada runner. */
  runnersNode(): Promise<{ repo: string; runtime: RunnerRuntime | undefined }[]>;
}

export async function runMacDoctor(deps: MacDoctorDeps): Promise<Check[]> {
  const checks: Check[] = [];
  const section = async <T>(name: string, read: () => Promise<T>, toChecks: (value: T) => Check[]) => {
    try {
      checks.push(...toChecks(await read()));
    } catch (error) {
      checks.push({ section: name, name: msg().readError, status: "fail", detail: (error as Error).message });
    }
  };

  const m = msg();
  checks.push(systemCheck(deps.platform), nodeCheck(deps.nodeVersion), {
    section: m.sections.mac,
    name: "agent-runner",
    status: "ok",
    detail: deps.version,
  });
  await section(m.sections.github, deps.githubAccount, (account) =>
    account ? [ghAccountCheck(account.login), tokenScopesCheck(account.scopes)] : [ghAccountCheck(undefined)],
  );
  await section(m.sections.sandbox, deps.docker, (result) => [dockerCheck(result)]);
  await section(m.sections.sandbox, deps.sbxDiagnose, (output) => [sbxCheck(output)]);
  await section(m.sections.sandbox, deps.sbxSecrets, (output) => [claudeCheck(output)]);
  await section(m.sections.sandbox, deps.sbxSkills, (entries) => [sbxSkillsCheck(entries)]);
  await section(m.sections.config, deps.macConfig, (input) =>
    macConfigChecks(input).map((check) => ({ ...check, section: m.sections.config })),
  );
  await section(m.sections.repos, deps.repos, (repos) => [reposCheck(repos)]);
  await section(m.sections.repos, deps.runnersNode, (runners) => runnersNodeChecks(runners, deps.current));
  return checks;
}
