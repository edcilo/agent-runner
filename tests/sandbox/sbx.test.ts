import { describe, expect, it } from "vitest";
import { setLang } from "../../src/i18n/index.js";
import { createSbxClient, isValidSandboxName } from "../../src/sandbox/sbx.js";
import { commandLine, fakeRunner, when } from "../helpers/fake-runner.js";

const SECRETS_OK = "SCOPE      TYPE      NAME        SECRET\n(global)   service   anthropic   (oauth configured)\n";

describe("isValidSandboxName", () => {
  it.each(["agent-issue-7", "ab", "a.b-1"])("acepta %s", (name) => {
    expect(isValidSandboxName(name)).toBe(true);
  });

  it.each(["a", "-abc", "con espacio", "default", "agent/issue"])("rechaza %s", (name) => {
    expect(isValidSandboxName(name)).toBe(false);
  });
});

describe("createSbxClient", () => {
  describe("checkReady", () => {
    it("pasa si existe la credencial anthropic", async () => {
      const runner = fakeRunner(when(["secret", "ls"], { stdout: SECRETS_OK }));

      await expect(createSbxClient(runner).checkReady()).resolves.toBeUndefined();
      expect(runner.calls.map(commandLine)).toEqual(["sbx secret ls"]);
    });

    it("falla apuntando a SessionCreate si no hay credencial", async () => {
      const runner = fakeRunner(when(["secret", "ls"], { stdout: "No secrets found." }));

      await expect(createSbxClient(runner).checkReady()).rejects.toThrow(/anthropic.*SessionCreate.*agent-runner doctor/s);
    });

    it("explica la falta de credencial en inglés y sin remitir a documentación interna", async () => {
      const runner = fakeRunner(when(["secret", "ls"], { stdout: "No secrets found." }));
      setLang("en");
      try {
        const error = await createSbxClient(runner)
          .checkReady()
          .then(
            () => new Error("checkReady no falló"),
            (e: unknown) => e as Error,
          );
        expect(error.message).toBe(
          "sbx can't find the Claude credential (secret 'anthropic'). If the runner runs as a service, check " +
            "SessionCreate=false in its LaunchAgent plist: agent-runner doctor <owner/repo> checks it.",
        );
        expect(error.message).not.toContain("docs/agent-workflow");
      } finally {
        setLang(undefined);
      }
    });
  });

  describe("servidores MCP del sandbox", () => {
    it("mcpServers lee los servidores cargados con sbx inspect", async () => {
      const runner = fakeRunner(
        when(["inspect"], { stdout: JSON.stringify({ name: "agent-x", mcp_mode: "static", mcp_servers: ["context7", "Notion"] }) }),
      );

      await expect(createSbxClient(runner).mcpServers("agent-x")).resolves.toEqual({ mode: "static", servers: ["context7", "notion"] });
      expect(runner.calls.map(commandLine)).toEqual(["sbx inspect agent-x --json"]);
    });

    it("mcpServers sin servidores devuelve una lista vacía", async () => {
      const runner = fakeRunner(when(["inspect"], { stdout: JSON.stringify({ name: "agent-x", mcp_mode: "dynamic" }) }));

      await expect(createSbxClient(runner).mcpServers("agent-x")).resolves.toEqual({ mode: "dynamic", servers: [] });
    });

    it("mcpServers falla con un mensaje claro si la salida no es JSON", async () => {
      const runner = fakeRunner(when(["inspect"], { stdout: "nope" }));

      await expect(createSbxClient(runner).mcpServers("agent-x")).rejects.toThrow(/sbx inspect/);
    });

    it("mcpRegistry lee los servidores registrados en la Mac con su tipo y estado", async () => {
      const runner = fakeRunner(
        when(["mcp", "ls"], {
          stdout: JSON.stringify([
            { name: "local-x", transport: "local stdio", status: "ready", type: "local" },
            { name: "Context7", transport: "remote http", status: "needs-auth", type: "remote", next_step: "sbx mcp auth context7" },
          ]),
        }),
      );

      await expect(createSbxClient(runner).mcpRegistry()).resolves.toEqual([
        { name: "local-x", type: "local", status: "ready" },
        { name: "context7", type: "remote", status: "needs-auth" },
      ]);
      expect(runner.calls.map(commandLine)).toEqual(["sbx mcp ls --json"]);
    });

    it("mcpRegistry sin servidores registrados devuelve una lista vacía", async () => {
      const runner = fakeRunner(when(["mcp", "ls"], { stdout: "No MCP servers registered\n" }));

      await expect(createSbxClient(runner).mcpRegistry()).resolves.toEqual([]);
    });

    it("loadMcp y unloadMcp conectan y desconectan un servidor del gateway del sandbox", async () => {
      const runner = fakeRunner();
      const client = createSbxClient(runner);

      await client.loadMcp("agent-x", "context7");
      await client.unloadMcp("agent-x", "notion");

      expect(runner.calls.map(commandLine)).toEqual([
        "sbx mcp load context7 --sandbox agent-x",
        "sbx mcp unload notion --sandbox agent-x",
      ]);
    });
  });

  describe("reglas de red del sandbox", () => {
    const rule = (over: Record<string, unknown>) => ({
      id: "r",
      scope: "sandbox:agent-x",
      decision: "allow",
      resources: ["jestjs.io"],
      editable: true,
      provenance: { created_via: "added" },
      ...over,
    });
    const policy = JSON.stringify({
      rules: [
        rule({ id: "global", scope: "global", resources: ["registry.npmjs.org:443"] }),
        rule({ id: "kit", resources: ["api.anthropic.com:443"], editable: false, provenance: { created_via: "provisioned" } }),
        rule({ id: "a", resources: ["www.i18next.com"] }),
        rule({ id: "b", resources: ["React.i18next.com:443"] }),
        rule({ id: "deny", decision: "deny", resources: ["evil.example.com"] }),
        rule({ id: "otro", scope: "sandbox:agent-y", resources: ["otro.example.com"] }),
      ],
    });

    it("networkRules lee solo las reglas allow agregadas al sandbox, en minúsculas", async () => {
      const runner = fakeRunner(when(["policy", "ls"], { stdout: policy }));

      await expect(createSbxClient(runner).networkRules("agent-x")).resolves.toEqual([
        "www.i18next.com",
        "react.i18next.com:443",
      ]);
      expect(runner.calls.map(commandLine)).toEqual(["sbx policy ls agent-x --json"]);
    });

    it("networkRules sin reglas devuelve una lista vacía", async () => {
      const runner = fakeRunner(when(["policy", "ls"], { stdout: '{"rules":[]}' }));

      await expect(createSbxClient(runner).networkRules("agent-x")).resolves.toEqual([]);
    });

    it("networkRules falla con un mensaje claro si la salida no es JSON", async () => {
      const runner = fakeRunner(when(["policy", "ls"], { stdout: "no json" }));

      await expect(createSbxClient(runner).networkRules("agent-x")).rejects.toThrow(/sbx policy ls/);
    });

    it("allowNetwork agrega todas las reglas en una sola llamada, limitada al sandbox", async () => {
      const runner = fakeRunner();

      await createSbxClient(runner).allowNetwork("agent-x", ["jestjs.io", "*.callstack.com"]);

      expect(runner.calls.map(commandLine)).toEqual([
        "sbx policy allow network jestjs.io,*.callstack.com --sandbox agent-x",
      ]);
    });

    it("removeNetwork quita una regla del sandbox sin pedir confirmación", async () => {
      const runner = fakeRunner();

      await createSbxClient(runner).removeNetwork("agent-x", "jestjs.io");

      expect(runner.calls.map(commandLine)).toEqual([
        "sbx policy rm network --sandbox agent-x --resource jestjs.io -f",
      ]);
    });

    it("allowNetwork propaga el error de sbx", async () => {
      const runner = fakeRunner(when(["policy", "allow"], { exitCode: 1, stderr: "invalid network pattern" }));

      await expect(createSbxClient(runner).allowNetwork("agent-x", ["x"])).rejects.toThrow(/invalid network pattern/);
    });
  });

  it("create usa clone mode, pull missing y el agente claude", async () => {
    const runner = fakeRunner();

    await createSbxClient(runner).create("agent-issue-7", "/repos/docker-sandbox-test");

    expect(runner.calls.map(commandLine)).toEqual([
      "sbx create --clone --name agent-issue-7 --pull missing --static-mcp none claude /repos/docker-sandbox-test",
    ]);
    expect(runner.calls[0]?.options?.timeoutMs).toBeGreaterThan(0);
  });

  it("create con una plantilla propia la usa sin descargarla (pull never)", async () => {
    const runner = fakeRunner();

    await createSbxClient(runner).create("agent-x", "/repos/x", "agent-node");

    expect(runner.calls.map(commandLine)).toEqual([
      "sbx create --clone --name agent-x -t agent-node --pull never --static-mcp none claude /repos/x",
    ]);
  });

  it("create rechaza nombres inválidos sin llamar a sbx", async () => {
    const runner = fakeRunner();

    await expect(createSbxClient(runner).create("agent/issue 7", "/repos/x")).rejects.toThrow(/nombre/);
    expect(runner.calls).toEqual([]);
  });

  it("setGitHubToken pasa el token solo por stdin", async () => {
    const runner = fakeRunner();

    await createSbxClient(runner).setGitHubToken("agent-issue-7", "github_pat_secreto");

    expect(runner.calls.map(commandLine)).toEqual(["sbx secret set github --sandbox agent-issue-7"]);
    expect(runner.calls[0]?.options?.input).toBe("github_pat_secreto");
    expect(runner.calls[0]?.args.join(" ")).not.toContain("github_pat_secreto");
  });

  it("setGitHubToken falla sin mostrar el token si sbx devuelve error", async () => {
    const runner = fakeRunner(when(["secret", "set"], { exitCode: 1, stderr: "error: sandbox not found" }));

    const error = await createSbxClient(runner)
      .setGitHubToken("agent-issue-7", "github_pat_secreto")
      .catch((e: unknown) => e);

    expect(String(error)).toMatch(/sandbox not found/);
    expect(String(error)).not.toContain("github_pat_secreto");
  });

  it("copyIn crea el directorio destino y copia el archivo", async () => {
    const runner = fakeRunner();

    await createSbxClient(runner).copyIn("agent-issue-7", "/tmp/TASK.md", "/home/agent/task/TASK.md");

    expect(runner.calls.map(commandLine)).toEqual([
      "sbx exec agent-issue-7 mkdir -p /home/agent/task",
      "sbx cp /tmp/TASK.md agent-issue-7:/home/agent/task/TASK.md",
    ]);
  });

  it("exec devuelve el resultado sin lanzar aunque el comando falle", async () => {
    const runner = fakeRunner(when(["exec"], { exitCode: 1, stdout: "{}", stderr: "x" }));

    const result = await createSbxClient(runner).exec("agent-issue-7", ["claude", "-p", "hola"], { timeoutMs: 1000 });

    expect(result).toMatchObject({ exitCode: 1, stdout: "{}" });
    expect(runner.calls.map(commandLine)).toEqual(["sbx exec agent-issue-7 claude -p hola"]);
    expect(runner.calls[0]?.options?.timeoutMs).toBe(1000);
  });

  describe("remove", () => {
    it("borra primero el secret del sandbox y después el sandbox", async () => {
      const runner = fakeRunner();

      await createSbxClient(runner).remove("agent-issue-7");

      expect(runner.calls.map(commandLine)).toEqual([
        "sbx secret rm github --sandbox agent-issue-7 -f",
        "sbx rm --force agent-issue-7",
      ]);
    });

    it("ignora el error al borrar el secret (y no expone su salida)", async () => {
      const runner = fakeRunner(
        when(["secret", "rm"], { exitCode: 1, stdout: "github******...******jqmE", stderr: "no secret" }),
      );

      const error = await createSbxClient(runner).remove("agent-issue-7").catch((e: unknown) => e);

      expect(error).toBeUndefined();
      expect(runner.calls.map(commandLine)).toContain("sbx rm --force agent-issue-7");
    });

    it("reporta el error si no se pudo eliminar el sandbox", async () => {
      const runner = fakeRunner(when(["rm", "--force"], { exitCode: 1, stderr: "daemon unavailable" }));

      await expect(createSbxClient(runner).remove("agent-issue-7")).rejects.toThrow(/daemon unavailable/);
    });
  });

  it("stop detiene el sandbox conservando su estado", async () => {
    const runner = fakeRunner();

    await createSbxClient(runner).stop("agent-x");

    expect(runner.calls.map(commandLine)).toEqual(["sbx stop agent-x"]);
  });

  it("removeSecret borra el token del sandbox, descarta su salida y no falla si no existe", async () => {
    const runner = fakeRunner(
      when(["secret", "rm"], { exitCode: 1, stdout: "github******...******jqmE", stderr: "no secret" }),
    );

    await expect(createSbxClient(runner).removeSecret("agent-x")).resolves.toBeUndefined();
    expect(runner.calls.map(commandLine)).toEqual(["sbx secret rm github --sandbox agent-x -f"]);
  });

  it("listDetailed devuelve nombre y estado", async () => {
    const runner = fakeRunner(
      when(["ls"], {
        stdout:
          "SANDBOX        AGENT    STATUS    PORTS                        WORKSPACE\n" +
          "agent-x        claude   running   127.0.0.1:49178->9418/tcp4   /repos/x\n" +
          "edcilo-notes   claude   stopped                                /notes\n",
      }),
    );

    await expect(createSbxClient(runner).listDetailed()).resolves.toEqual([
      { name: "agent-x", status: "running" },
      { name: "edcilo-notes", status: "stopped" },
    ]);
  });

  it("list devuelve los nombres de los sandboxes", async () => {
    const runner = fakeRunner(
      when(["ls"], {
        stdout:
          "SANDBOX        AGENT    STATUS    PORTS   WORKSPACE\n" +
          "agent-issue-7  claude   running           /repos/x\n" +
          "edcilo-notes   claude   stopped           /notes\n",
      }),
    );

    await expect(createSbxClient(runner).list()).resolves.toEqual(["agent-issue-7", "edcilo-notes"]);
  });
});
