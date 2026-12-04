import {
  claudeCheck,
  dockerCheck,
  ghAccountCheck,
  macConfigChecks,
  nodeCheck,
  reposCheck,
  sbxCheck,
  systemCheck,
  tokenScopesCheck,
  type Check,
  type MacConfigInput,
} from "./checks.js";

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
}

export async function runMacDoctor(deps: MacDoctorDeps): Promise<Check[]> {
  const checks: Check[] = [];
  const section = async <T>(name: string, read: () => Promise<T>, toChecks: (value: T) => Check[]) => {
    try {
      checks.push(...toChecks(await read()));
    } catch (error) {
      checks.push({ section: name, name: "Lectura", status: "fail", detail: (error as Error).message });
    }
  };

  checks.push(systemCheck(deps.platform), nodeCheck(deps.nodeVersion), {
    section: "Mac",
    name: "agent-runner",
    status: "ok",
    detail: deps.version,
  });
  await section("GitHub", deps.githubAccount, (account) =>
    account ? [ghAccountCheck(account.login), tokenScopesCheck(account.scopes)] : [ghAccountCheck(undefined)],
  );
  await section("Sandbox", deps.docker, (result) => [dockerCheck(result)]);
  await section("Sandbox", deps.sbxDiagnose, (output) => [sbxCheck(output)]);
  await section("Sandbox", deps.sbxSecrets, (output) => [claudeCheck(output)]);
  await section("Configuración", deps.macConfig, (input) =>
    macConfigChecks(input).map((check) => ({ ...check, section: "Configuración" })),
  );
  await section("Repos", deps.repos, (repos) => [reposCheck(repos)]);
  return checks;
}
