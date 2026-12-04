import type { Mirror } from "../sandbox/mirror.js";
import type { GitIdentity } from "../sandbox/prompts.js";
import type { SbxClient } from "../sandbox/sbx.js";
import { doctorMessages as msg } from "./messages.js";

/**
 * `sandbox check-token`: prueba el token del agente como lo usa el agente, en un sandbox temporal
 * con el token inyectado por el proxy de sbx (equivalente a `agent-sandbox-test -f mode=github`).
 * No escribe nada en GitHub: el push es `--dry-run`. Lo ejecuta el workflow de diagnóstico, que
 * tiene el secret; `doctor` lo lanza y espera el resultado.
 */

export interface TokenCheckDeps {
  syncMirror(): Promise<Mirror>;
  sbx: Pick<SbxClient, "create" | "setGitHubToken" | "exec" | "remove">;
  /** Vencimiento del token (undefined si no vence). */
  expiresAt(): Promise<number | undefined>;
  /** Identidad de los commits del agente (lee la cuenta dueña del token, como en cada tarea). */
  identity(): Promise<GitIdentity>;
  now(): number;
}

export interface TokenCheckOptions {
  sandboxName: string;
  token: string;
  /** Rama inexistente para el push en seco. */
  branch: string;
  template: string | undefined;
}

export interface TokenCheckStep {
  name: string;
  ok: boolean;
  detail: string;
}

export interface TokenCheckResult {
  ok: boolean;
  steps: TokenCheckStep[];
}

const EXEC_TIMEOUT_MS = 60_000;
const DAY_MS = 86_400_000;
const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
const tail = (text: string) => text.trim().split("\n").slice(-3).join(" | ").slice(0, 300);

export async function checkAgentToken(deps: TokenCheckDeps, options: TokenCheckOptions): Promise<TokenCheckResult> {
  const m = msg().check;
  const steps: TokenCheckStep[] = [];
  const expiresAt = await deps.expiresAt();
  const daysLeft = expiresAt === undefined ? undefined : Math.floor((expiresAt - deps.now()) / DAY_MS);
  steps.push(
    daysLeft === undefined
      ? { name: m.expiry, ok: true, detail: m.noExpiry }
      : daysLeft < 0
        ? { name: m.expiry, ok: false, detail: m.expired(new Date(expiresAt!).toISOString().slice(0, 10)) }
        : { name: m.expiry, ok: true, detail: m.expiresIn(daysLeft) },
  );

  steps.push(
    await deps.identity().then(
      ({ name, email }) => ({ name: m.identity, ok: true, detail: `${name} <${email}>` }),
      (error: unknown) => ({ name: m.identity, ok: false, detail: m.identityError((error as Error).message) }),
    ),
  );

  const name = options.sandboxName;
  try {
    const mirror = await deps.syncMirror();
    await deps.sbx.create(name, mirror.path, options.template);
    // Por stdin, como en el agente: el token no aparece en argumentos.
    await deps.sbx.setGitHubToken(name, options.token);
    const inRepo = (command: string) => ["sh", "-c", `cd ${quote(mirror.path)} && ${command}`];
    const probes: [string, string[], string][] = [
      [m.gh, ["gh", "auth", "status"], m.ghOk],
      [m.read, inRepo("git ls-remote --exit-code origin HEAD"), m.readOk],
      [m.write, inRepo(`git push --dry-run origin ${quote(`HEAD:refs/heads/${options.branch}`)}`), m.writeOk],
    ];
    for (const [stepName, args, success] of probes) {
      const result = await deps.sbx.exec(name, args, { timeoutMs: EXEC_TIMEOUT_MS });
      steps.push(
        result.exitCode === 0
          ? { name: stepName, ok: true, detail: success }
          : { name: stepName, ok: false, detail: m.exited(result.exitCode, tail(result.stderr || result.stdout)) },
      );
    }
  } catch (error) {
    steps.push({ name: "Sandbox", ok: false, detail: (error as Error).message });
  } finally {
    // remove también borra el secret del sandbox.
    await deps.sbx.remove(name).catch(() => undefined);
  }
  return { ok: steps.every((step) => step.ok), steps };
}

export function formatTokenCheck(result: TokenCheckResult): string {
  return result.steps.map((step) => `${step.ok ? "✓" : "✗"} ${step.name}: ${step.detail}`).join("\n");
}
