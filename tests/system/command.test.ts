import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CommandError, createCommandRunner, runChecked } from "../../src/system/command.js";

const runner = createCommandRunner();

describe("createCommandRunner", () => {
  it("captura stdout, stderr y el código de salida", async () => {
    const result = await runner.run("sh", ["-c", "echo hola; echo error >&2; exit 3"]);

    expect(result).toEqual({ exitCode: 3, stdout: "hola\n", stderr: "error\n", timedOut: false });
  });

  it("pasa los argumentos sin interpretarlos en un shell", async () => {
    const result = await runner.run("echo", ["$HOME; rm -rf /", "`whoami`"]);

    expect(result.stdout).toBe("$HOME; rm -rf / `whoami`\n");
  });

  it("envía input por stdin", async () => {
    const result = await runner.run("cat", [], { input: "secreto" });

    expect(result.stdout).toBe("secreto");
  });

  it("cierra stdin si no hay input (no se queda esperando)", async () => {
    const result = await runner.run("cat", [], { timeoutMs: 2000 });

    expect(result).toMatchObject({ exitCode: 0, stdout: "", timedOut: false });
  });

  it("usa el directorio de trabajo indicado", async () => {
    const dir = await mkdtemp(join(tmpdir(), "agent-runner-cmd-"));
    try {
      const result = await runner.run("pwd", [], { cwd: dir });
      expect(result.stdout.trim()).toBe(await realpath(dir));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("agrega variables de entorno sin perder las existentes", async () => {
    const result = await runner.run("sh", ["-c", 'echo "$AGENT_TEST_VAR:${PATH:+con-path}"'], {
      env: { AGENT_TEST_VAR: "valor" },
    });

    expect(result.stdout).toBe("valor:con-path\n");
  });

  it("termina el proceso al agotar el tiempo", async () => {
    const started = Date.now();

    const result = await runner.run("sleep", ["10"], { timeoutMs: 200 });

    expect(result.timedOut).toBe(true);
    expect(result.exitCode).toBeNull();
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it("usa SIGKILL si el proceso ignora SIGTERM", async () => {
    const result = await runner.run("sh", ["-c", "trap '' TERM; sleep 10"], {
      timeoutMs: 200,
      killGraceMs: 200,
    });

    expect(result.timedOut).toBe(true);
  });

  it("falla con un mensaje claro si el comando no existe", async () => {
    await expect(runner.run("comando-que-no-existe-xyz", [])).rejects.toThrow(
      /no se encontró el comando "comando-que-no-existe-xyz"/,
    );
  });
});

describe("runChecked", () => {
  it("devuelve el resultado si el comando termina con 0", async () => {
    await expect(runChecked(runner, "echo", ["ok"])).resolves.toMatchObject({ stdout: "ok\n" });
  });

  it("lanza CommandError con el comando, el código y el final de stderr", async () => {
    const error = await runChecked(runner, "sh", ["-c", "echo detalle >&2; exit 2"]).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(CommandError);
    expect((error as CommandError).message).toMatch(/"sh -c .*" terminó con código 2: detalle/);
    expect((error as CommandError).result.exitCode).toBe(2);
  });

  it("lanza CommandError si se agota el tiempo", async () => {
    await expect(runChecked(runner, "sleep", ["10"], { timeoutMs: 200 })).rejects.toThrow(/tiempo límite/);
  });

  it("nunca incluye el input en el mensaje de error", async () => {
    const error = await runChecked(runner, "sh", ["-c", "cat >/dev/null; exit 1"], {
      input: "ghp_supersecreto",
    }).catch((e: unknown) => e);

    expect(String(error)).not.toContain("ghp_supersecreto");
  });

  it("recorta stderr largo en el mensaje", async () => {
    const error = await runChecked(runner, "sh", ["-c", "yes linea | head -n 2000 >&2; exit 1"]).catch(
      (e: unknown) => e,
    );

    expect((error as CommandError).message.length).toBeLessThan(1200);
  });
});

describe("createCommandRunner: salida incremental", () => {
  it("entrega stdout a onStdout a medida que llega, además de acumularlo", async () => {
    const chunks: string[] = [];

    const result = await runner.run("sh", ["-c", "echo uno; sleep 0.2; echo dos"], {
      onStdout: (chunk) => chunks.push(chunk),
    });

    expect(chunks.join("")).toBe("uno\ndos\n");
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    expect(result.stdout).toBe("uno\ndos\n");
  });
});
