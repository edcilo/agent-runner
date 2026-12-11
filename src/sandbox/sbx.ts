import { dirname } from "node:path";
import { runChecked, type CommandResult, type CommandRunner } from "../system/command.js";
import { cliMessages } from "../messages.js";

/** Adaptador del CLI `sbx` (Docker Sandboxes) para el ciclo de vida de un sandbox. */
export interface SbxClient {
  /** Verifica que sbx vea la credencial de Claude (requiere acceso al llavero). */
  checkReady(): Promise<void>;
  /** Con `template`, usa esa plantilla propia de sbx (ya cargada) en lugar de la estándar. */
  create(name: string, workspacePath: string, template?: string): Promise<void>;
  setGitHubToken(name: string, token: string): Promise<void>;
  copyIn(name: string, localPath: string, remotePath: string): Promise<void>;
  /** No lanza si el comando falla: devuelve el resultado para que lo interprete quien llama. */
  exec(
    name: string,
    args: string[],
    options: { timeoutMs: number; onStdout?: (chunk: string) => void },
  ): Promise<CommandResult>;
  remove(name: string): Promise<void>;
  /** Detiene el sandbox conservando su estado (archivos e imágenes); no falla si ya está detenido. */
  stop(name: string): Promise<void>;
  /** Borra el token de GitHub del sandbox; no falla si no existe. */
  removeSecret(name: string): Promise<void>;
  list(): Promise<string[]>;
  listDetailed(): Promise<{ name: string; status: string }[]>;
  /** Hosts de las reglas `allow` agregadas a este sandbox (sin las del kit de sbx ni las globales). */
  networkRules(name: string): Promise<string[]>;
  /** Permite estos hosts solo en este sandbox (idempotente en sbx). */
  allowNetwork(name: string, patterns: string[]): Promise<void>;
  /** Quita la regla de este host del sandbox. */
  removeNetwork(name: string, pattern: string): Promise<void>;
  /** Servidores MCP registrados en la Mac (`sbx mcp ls`): `type` local o remote, `status` ready o needs-auth. */
  mcpRegistry(): Promise<McpServerInfo[]>;
  /** Modo de MCP del sandbox (`static` o `dynamic`) y servidores cargados en su gateway. */
  mcpServers(name: string): Promise<{ mode: string; servers: string[] }>;
  /** Conecta un servidor registrado en la Mac (`sbx mcp add`) al gateway del sandbox. */
  loadMcp(name: string, server: string): Promise<void>;
  unloadMcp(name: string, server: string): Promise<void>;
}

export interface McpServerInfo {
  name: string;
  type: string;
  status: string;
}

interface PolicyRule {
  scope?: string;
  decision?: string;
  editable?: boolean;
  resources?: string[];
  provenance?: { created_via?: string };
}

const TIMEOUTS = { create: 300_000, short: 60_000, remove: 120_000 };

/** Reglas de nombre de `sbx create --name`. */
export function isValidSandboxName(name: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9.-]+$/.test(name) && name !== "default";
}

export function createSbxClient(runner: CommandRunner): SbxClient {
  const sbx = (args: string[], timeoutMs = TIMEOUTS.short, input?: string) =>
    runChecked(runner, "sbx", args, input === undefined ? { timeoutMs } : { timeoutMs, input });

  // Funciones sueltas (no `this`): el cliente se pasa por partes a otras dependencias.
  const removeSecret = async (name: string) => {
    // La salida de `secret rm` revela los últimos caracteres del token: se descarta siempre.
    // Puede fallar si el secret no existe.
    await runner
      .run("sbx", ["secret", "rm", "github", "--sandbox", name, "-f"], { timeoutMs: TIMEOUTS.short })
      .catch(() => undefined);
  };
  const listDetailed = async () => {
    const { stdout } = await sbx(["ls"]);
    return stdout
      .split("\n")
      .slice(1)
      .map((line) => line.trim().split(/\s+/))
      .filter(([name]) => Boolean(name))
      .map(([name, , status]) => ({ name: name!, status: status ?? "" }));
  };

  return {
    async checkReady() {
      const { stdout } = await sbx(["secret", "ls"]);
      if (!/\banthropic\b/.test(stdout)) {
        throw new Error(cliMessages().sandbox.noClaudeCredential);
      }
    },

    async create(name, workspacePath, template) {
      if (!isValidSandboxName(name)) throw new Error(cliMessages().sandbox.invalidName(name));
      const image = template ? ["-t", template, "--pull", "never"] : ["--pull", "missing"];
      // MCP estático y vacío: sin `mcp-add`, el agente solo ve los servidores que se cargan con `loadMcp`.
      await sbx(
        ["create", "--clone", "--name", name, ...image, "--static-mcp", "none", "claude", workspacePath],
        TIMEOUTS.create,
      );
    },

    async setGitHubToken(name, token) {
      // Por stdin: el token no aparece en los argumentos ni en los mensajes de error.
      await sbx(["secret", "set", "github", "--sandbox", name], TIMEOUTS.short, token);
    },

    async copyIn(name, localPath, remotePath) {
      await sbx(["exec", name, "mkdir", "-p", dirname(remotePath)]);
      await sbx(["cp", localPath, `${name}:${remotePath}`]);
    },

    exec(name, args, { timeoutMs, onStdout }) {
      return runner.run("sbx", ["exec", name, ...args], onStdout ? { timeoutMs, onStdout } : { timeoutMs });
    },

    async remove(name) {
      await removeSecret(name);
      await sbx(["rm", "--force", name], TIMEOUTS.remove);
    },

    async stop(name) {
      await sbx(["stop", name], TIMEOUTS.remove);
    },

    removeSecret,

    async list() {
      return (await listDetailed()).map(({ name }) => name);
    },

    listDetailed,

    async networkRules(name) {
      const { stdout } = await sbx(["policy", "ls", name, "--json"]);
      let rules: PolicyRule[];
      try {
        rules = (JSON.parse(stdout) as { rules?: PolicyRule[] }).rules ?? [];
      } catch {
        throw new Error(cliMessages().sandbox.policyNotJson(name));
      }
      return rules
        .filter(
          (rule) =>
            rule.scope === `sandbox:${name}` &&
            rule.decision === "allow" &&
            rule.editable === true &&
            rule.provenance?.created_via === "added",
        )
        .flatMap((rule) => rule.resources ?? [])
        .map((resource) => resource.toLowerCase());
    },

    async allowNetwork(name, patterns) {
      await sbx(["policy", "allow", "network", patterns.join(","), "--sandbox", name]);
    },

    async removeNetwork(name, pattern) {
      await sbx(["policy", "rm", "network", "--sandbox", name, "--resource", pattern, "-f"]);
    },

    async mcpRegistry() {
      const { stdout } = await sbx(["mcp", "ls", "--json"]);
      // Sin servidores, sbx responde con texto ("No MCP servers registered") en lugar de JSON.
      if (!stdout.trim().startsWith("[")) return [];
      return (JSON.parse(stdout) as McpServerInfo[]).map(({ name, type, status }) => ({
        name: name.toLowerCase(),
        type,
        status,
      }));
    },

    async mcpServers(name) {
      const { stdout } = await sbx(["inspect", name, "--json"]);
      let data: { mcp_mode?: string; mcp_servers?: string[] };
      try {
        data = JSON.parse(stdout) as typeof data;
      } catch {
        throw new Error(cliMessages().sandbox.inspectNotJson(name));
      }
      return { mode: data.mcp_mode ?? "", servers: (data.mcp_servers ?? []).map((server) => server.toLowerCase()) };
    },

    async loadMcp(name, server) {
      await sbx(["mcp", "load", server, "--sandbox", name]);
    },

    async unloadMcp(name, server) {
      await sbx(["mcp", "unload", server, "--sandbox", name]);
    },
  };
}
