import { describe, expect, it } from "vitest";
import { formatRepath, nodeOfPath, repathPreflight, repathRunners, type RepathDeps } from "../../src/runner/repath.js";

const nvm = (v: string) => `/Users/x/.nvm/versions/node/v${v}/bin`;
const NEW_PATH = `/Users/x/.local/bin:${nvm("24.24.0")}:/opt/homebrew/bin:/usr/bin:/bin`;
const OLD_PATH = `/Users/x/.local/bin:${nvm("24.21.0")}:/opt/homebrew/bin:/usr/bin:/bin`;

function fakeDeps({
  paths: initial,
  busyQueue,
  ...over
}: Partial<RepathDeps> & { paths?: Record<string, string | undefined>; busyQueue?: Record<string, boolean[]> } = {}) {
  const paths: Record<string, string | undefined> = { ...(initial ?? { "a/web": `${OLD_PATH}\n` }) };
  const busy = { ...(busyQueue ?? {}) };
  const calls: string[] = [];
  let clock = 0;
  const deps: RepathDeps = {
    repos: async () => Object.keys(paths),
    readPath: async (repo) => paths[repo],
    async writePath(repo, text) {
      calls.push(`write ${repo}`);
      paths[repo] = text;
    },
    async busy(repo) {
      calls.push(`busy ${repo}`);
      const queue = busy[repo] ?? [];
      return queue.length > 1 ? queue.shift()! : (queue[0] ?? false);
    },
    async restart(repo) {
      calls.push(`restart ${repo}`);
    },
    sleep: async (ms) => {
      clock += ms;
    },
    now: () => clock,
    ...over,
  };
  return { deps, calls, paths };
}

const options = { path: NEW_PATH, wait: false, waitMs: 60_000, pollMs: 10_000 };

describe("nodeOfPath", () => {
  it("la versión del primer node de nvm del PATH", () => {
    expect(nodeOfPath(NEW_PATH)).toBe("24.24.0");
    expect(nodeOfPath("/usr/bin:/bin")).toBeUndefined();
  });
});

describe("repathRunners", () => {
  it("reescribe el .path con el PATH actual (con salto de línea) y reinicia el servicio", async () => {
    const { deps, calls, paths } = fakeDeps();

    const result = await repathRunners(deps, options);

    expect(result).toEqual([{ repo: "a/web", status: "updated", from: "24.21.0", to: "24.24.0" }]);
    expect(paths["a/web"]).toBe(`${NEW_PATH}\n`);
    expect(calls).toEqual(["busy a/web", "write a/web", "restart a/web"]);
  });

  it("si el .path ya es el PATH actual no toca nada", async () => {
    const { deps, calls } = fakeDeps({ paths: { "a/web": `${NEW_PATH}\n` } });

    expect(await repathRunners(deps, options)).toEqual([{ repo: "a/web", status: "current", to: "24.24.0" }]);
    expect(calls).toEqual([]);
  });

  it("con un job en curso y sin --wait no lo toca y sigue con los demás", async () => {
    const { deps, calls } = fakeDeps({
      paths: { "a/web": OLD_PATH, "b/api": OLD_PATH },
      busyQueue: { "a/web": [true] },
    });

    const result = await repathRunners(deps, options);

    expect(result.map((r) => `${r.repo}:${r.status}`)).toEqual(["a/web:busy", "b/api:updated"]);
    expect(calls).not.toContain("write a/web");
    expect(calls).not.toContain("restart a/web");
  });

  it("con --wait espera a que termine el job y después reinicia", async () => {
    const { deps, calls } = fakeDeps({ busyQueue: { "a/web": [true, true, false] } });

    const result = await repathRunners(deps, { ...options, wait: true });

    expect(result[0]!.status).toBe("updated");
    expect(calls).toEqual(["busy a/web", "busy a/web", "busy a/web", "write a/web", "restart a/web"]);
  });

  it("con --wait se rinde al agotar el tiempo", async () => {
    const { deps, calls } = fakeDeps({ busyQueue: { "a/web": [true] } });

    const result = await repathRunners(deps, { ...options, wait: true, waitMs: 30_000 });

    expect(result[0]!.status).toBe("busy");
    expect(calls.filter((call) => call === "busy a/web")).toHaveLength(4);
    expect(calls).not.toContain("restart a/web");
  });

  it("si no puede saber si está ocupado no lo toca", async () => {
    const { deps, calls } = fakeDeps({
      busy: async () => {
        throw new Error("HTTP 401");
      },
    });

    const result = await repathRunners(deps, options);

    expect(result[0]).toMatchObject({ status: "error", detail: "HTTP 401" });
    expect(calls).toEqual([]);
  });

  it("un error al reiniciar queda en ese runner y sigue con los demás", async () => {
    const { deps } = fakeDeps({
      paths: { "a/web": OLD_PATH, "b/api": OLD_PATH },
      restart: async (repo) => {
        if (repo === "a/web") throw new Error("svc.sh start salió con 1");
      },
    });

    const result = await repathRunners(deps, options);

    expect(result.map((r) => `${r.repo}:${r.status}`)).toEqual(["a/web:error", "b/api:updated"]);
    expect(result[0]!.detail).toContain("svc.sh start");
  });

  it("sin .path (runner a medio instalar) es un error de ese runner", async () => {
    const { deps, calls } = fakeDeps({ paths: { "a/web": undefined } });

    expect((await repathRunners(deps, options))[0]).toMatchObject({ status: "error" });
    expect(calls).toEqual([]);
  });
});

describe("repathPreflight", () => {
  const good = {
    nodeVersion: "24.24.0",
    execNode: `${nvm("24.24.0")}/node`,
    pathNode: { path: `${nvm("24.24.0")}/node`, real: `${nvm("24.24.0")}/node` },
    pathCli: `${nvm("24.24.0")}/agent-runner`,
    missingBins: [],
    version: "1.1.0",
    path: NEW_PATH,
  };

  it("todo en orden: sin problemas", () => {
    expect(repathPreflight(good)).toEqual([]);
  });

  it("Node menor que 24", () => {
    expect(repathPreflight({ ...good, nodeVersion: "22.1.0" }).join("\n")).toMatch(/Node 22\.1\.0.*24/);
  });

  it("el node del PATH no es el que ejecuta el comando", () => {
    const problems = repathPreflight({ ...good, execNode: `${nvm("24.21.0")}/node` });
    expect(problems.join("\n")).toContain(`${nvm("24.21.0")}/node`);
  });

  it("agent-runner no está instalado en ese Node", () => {
    expect(repathPreflight({ ...good, pathCli: `${nvm("24.21.0")}/agent-runner` }).join("\n")).toContain("npm i -g");
    expect(repathPreflight({ ...good, pathCli: undefined }).join("\n")).toContain("npm i -g");
  });

  it("con el PATH de npx o de un script de npm se niega (no copia sus directorios a los runners)", () => {
    const path = `/p/node_modules/.bin:${nvm("24.24.0")}/../lib/node_modules/npm/node_modules/@npmcli/run-script/lib/node-gyp-bin:${NEW_PATH}`;
    const problems = repathPreflight({ ...good, path }).join("\n");

    expect(problems).toContain("/p/node_modules/.bin");
    expect(problems).toContain("node-gyp-bin");
  });

  it("al PATH le faltan herramientas del flujo", () => {
    expect(repathPreflight({ ...good, missingBins: ["sbx"] }).join("\n")).toContain("sbx");
  });
});

describe("formatRepath", () => {
  it("una línea por runner y un resumen", () => {
    const text = formatRepath([
      { repo: "a/web", status: "updated", from: "24.21.0", to: "24.24.0" },
      { repo: "b/api", status: "current", to: "24.24.0" },
      { repo: "c/app", status: "busy" },
      { repo: "d/x", status: "error", detail: "boom" },
    ]);

    expect(text).toContain("✓ a/web: Node 24.21.0 → 24.24.0, servicio reiniciado");
    expect(text).toContain("✓ b/api: ya usa Node 24.24.0");
    expect(text).toMatch(/! c\/app: .*job en curso.*--wait/);
    expect(text).toContain("✗ d/x: boom");
    expect(text.split("\n").at(-1)).toMatch(/2 de 4/);
  });

  it("sin runners", () => {
    expect(formatRepath([])).toMatch(/no hay runners/i);
  });
});
