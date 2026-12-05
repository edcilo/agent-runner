import { describe, expect, it } from "vitest";
import {
  agentLabelSpecs,
  statusColumns,
  formatInitGithub,
  initGithub,
  projectTitle,
  type InitGithubGateway,
  type LabelSpec,
  type ProjectState,
  type RepoState,
  type StatusOption,
} from "../../src/init/github.js";

const DEFAULT_OPTIONS: StatusOption[] = [
  { id: "o1", name: "Todo", color: "GRAY", description: "" },
  { id: "o2", name: "In Progress", color: "YELLOW", description: "" },
  { id: "o3", name: "Done", color: "PURPLE", description: "" },
];

function fakeGateway(
  overrides: { repo?: Partial<RepoState>; labels?: LabelSpec[]; project?: ProjectState; configuredProject?: number } = {},
) {
  const calls: string[] = [];
  const owners: string[] = [];
  let project = overrides.project;
  let labels = [...(overrides.labels ?? [])];
  const repo: RepoState = {
    id: "R_1",
    ownerId: "U_1",
    ownerLogin: "edcilo",
    ownerType: "User",
    isPrivate: true,
    isEmpty: false,
    defaultBranch: "main",
    deleteBranchOnMerge: false,
    squashMergeAllowed: true,
    ...overrides.repo,
  };
  const gateway: InitGithubGateway = {
    repo: async () => repo,
    labels: async () => labels,
    async createLabel(label) {
      calls.push(`createLabel ${label.name}`);
      labels.push(label);
    },
    async updateLabel(label) {
      calls.push(`updateLabel ${label.name}`);
      labels = labels.map((l) => (l.name.toLowerCase() === label.name.toLowerCase() ? label : l));
    },
    configuredProject: async () => overrides.configuredProject,
    async findProject(owner, query) {
      owners.push(owner);
      calls.push(`findProject ${JSON.stringify(query)}`);
      if ("number" in query) return project?.number === query.number ? project : undefined;
      return project?.title === query.title ? project : undefined;
    },
    async createProject(ownerId, title, repoId) {
      calls.push(`createProject ${ownerId} ${title} ${repoId}`);
      project = {
        id: "P_new",
        number: 7,
        url: "https://github.com/users/edcilo/projects/7",
        title,
        statusField: { id: "F_1", options: DEFAULT_OPTIONS },
        linkedRepoIds: [repoId],
        itemCount: 0,
      };
      return project;
    },
    async linkProject(projectId, repoId) {
      calls.push(`linkProject ${projectId} ${repoId}`);
    },
    async setStatusOptions(fieldId, options) {
      calls.push(`setStatusOptions ${fieldId} ${options.map((o) => `${o.id ?? "+"}:${o.name}`).join(",")}`);
    },
    async updateRepoSettings(settings) {
      calls.push(`updateRepoSettings ${JSON.stringify(settings)}`);
    },
  };
  // Las consultas no son cambios: los tests comparan solo las escrituras.
  return { gateway, calls, owners, writes: () => calls.filter((c) => !c.startsWith("findProject")) };
}

const fullProject = (over: Partial<ProjectState> = {}): ProjectState => ({
  id: "P_1",
  number: 3,
  url: "https://github.com/users/edcilo/projects/3",
  title: "Agent – web",
  statusField: {
    id: "F_1",
    options: statusColumns("es").map((c, i) => ({ id: `s${i}`, ...c })),
  },
  linkedRepoIds: ["R_1"],
  itemCount: 4,
  ...over,
});

describe("projectTitle", () => {
  it("usa el nombre del repo", () => {
    expect(projectTitle("edcilo/web")).toBe("Agent – web");
  });
});

describe("initGithub", () => {
  it("rechaza un repo público sin cambiar nada", async () => {
    const { gateway, writes, calls } = fakeGateway({ repo: { isPrivate: false } });

    const result = await initGithub(gateway, "edcilo/web", { dryRun: false });

    expect(result).toMatchObject({ outcome: "refused", reason: "public-repo" });
    expect(writes()).toEqual([]);
  });

  it("en un repo nuevo crea etiquetas, Project vinculado, columnas y ajustes", async () => {
    const { gateway, writes, calls } = fakeGateway();

    const result = await initGithub(gateway, "edcilo/web", { dryRun: false });

    expect(result.outcome).toBe("done");
    if (result.outcome !== "done") return;
    expect(result.project).toEqual({ number: 7, url: "https://github.com/users/edcilo/projects/7", title: "Agent – web" });
    expect(calls.filter((c) => c.startsWith("createLabel"))).toHaveLength(agentLabelSpecs("es").length);
    expect(calls).toContain("createProject U_1 Agent – web R_1");
    expect(calls).not.toContain("linkProject P_new R_1");
    // Proyecto recién creado: las columnas por defecto se reemplazan; "Done" conserva su id.
    expect(calls).toContain(
      "setStatusOptions F_1 +:Backlog,+:Ready for agent,+:In progress,+:In review,+:Blocked,o3:Done",
    );
    expect(calls).toContain('updateRepoSettings {"deleteBranchOnMerge":true,"squashMergeAllowed":true}');
  });

  it("es idempotente: si todo está, no cambia nada", async () => {
    const { gateway, writes, calls } = fakeGateway({
      repo: { deleteBranchOnMerge: true },
      labels: [...agentLabelSpecs("es")],
      project: fullProject(),
    });

    const result = await initGithub(gateway, "edcilo/web", { dryRun: false });

    expect(writes()).toEqual([]);
    expect(result.outcome === "done" && result.steps.every((s) => s.action === "none")).toBe(true);
  });

  it("actualiza etiquetas con otro color o descripción (sin importar mayúsculas)", async () => {
    const [ready, ...rest] = agentLabelSpecs("es");
    const { gateway, writes, calls } = fakeGateway({
      repo: { deleteBranchOnMerge: true },
      labels: [{ ...ready!, name: "Agent:Ready", color: "000000" }, ...rest],
      project: fullProject(),
    });

    await initGithub(gateway, "edcilo/web", { dryRun: false });

    expect(writes()).toEqual(["updateLabel agent:ready"]);
  });

  it("vincula un Project existente que no está vinculado al repo", async () => {
    const { gateway, writes, calls } = fakeGateway({
      repo: { deleteBranchOnMerge: true },
      labels: [...agentLabelSpecs("es")],
      project: fullProject({ linkedRepoIds: [] }),
    });

    await initGithub(gateway, "edcilo/web", { dryRun: false });

    expect(writes()).toEqual(["linkProject P_1 R_1"]);
  });

  it("en un Project existente agrega las columnas que faltan y conserva las demás con su id", async () => {
    const { gateway, writes, calls } = fakeGateway({
      repo: { deleteBranchOnMerge: true },
      labels: [...agentLabelSpecs("es")],
      project: fullProject({ statusField: { id: "F_1", options: DEFAULT_OPTIONS } }),
    });

    await initGithub(gateway, "edcilo/web", { dryRun: false });

    expect(writes()).toEqual([
      "setStatusOptions F_1 +:Backlog,+:Ready for agent,+:In progress,+:In review,+:Blocked,o3:Done,o1:Todo,o2:In Progress",
    ]);
  });

  it("falla con instrucciones si el Project no tiene campo Status", async () => {
    const { gateway } = fakeGateway({
      repo: { deleteBranchOnMerge: true },
      labels: [...agentLabelSpecs("es")],
      project: fullProject({ statusField: undefined }),
    });

    await expect(initGithub(gateway, "edcilo/web", { dryRun: false })).rejects.toThrow(/campo "Status"/);
  });

  it("con --dry-run no escribe nada y describe lo que haría", async () => {
    const { gateway, writes, calls } = fakeGateway({ repo: { isEmpty: true, defaultBranch: undefined } });

    const result = await initGithub(gateway, "edcilo/web", { dryRun: true });

    expect(writes()).toEqual([]);
    expect(result).toMatchObject({ outcome: "done", dryRun: true, empty: true, project: undefined });
    if (result.outcome !== "done") return;
    expect(result.steps.map((s) => [s.kind, s.action])).toEqual([
      ["labels", "create"],
      ["project", "create"],
      ["columns", "update"],
      ["settings", "update"],
    ]);
  });
});

describe("Project configurado en agent-runner.yml", () => {
  it("usa el número de project del config en vez de buscar por título", async () => {
    const { gateway, writes, calls } = fakeGateway({
      repo: { deleteBranchOnMerge: true },
      labels: [...agentLabelSpecs("es")],
      project: fullProject({ number: 1, title: "Agent Workflow" }),
      configuredProject: 1,
    });

    const result = await initGithub(gateway, "edcilo/web", { dryRun: false });

    expect(calls).toContain('findProject {"number":1}');
    expect(writes()).toEqual([]);
    expect(result).toMatchObject({ outcome: "done", project: { number: 1 } });
  });

  it("falla si el config apunta a un Project que no existe", async () => {
    const { gateway, writes } = fakeGateway({ configuredProject: 9 });

    await expect(initGithub(gateway, "edcilo/web", { dryRun: false })).rejects.toThrow(/project: 9/);
    // Falla antes de cambiar nada.
    expect(writes()).toEqual([]);
  });
});

describe("formatInitGithub", () => {
  it("resume los pasos, el Project y si el repo está vacío", async () => {
    const { gateway } = fakeGateway({ repo: { isEmpty: true, defaultBranch: undefined } });
    const text = formatInitGithub(await initGithub(gateway, "edcilo/web", { dryRun: false }));

    expect(text).toContain("edcilo/web");
    expect(text).toContain("vacío");
    expect(text).toMatch(/GitHub.*git pull/); // F3: el commit no está en la copia local
    expect(text).toContain("https://github.com/users/edcilo/projects/7");
    expect(text).toContain("project: 7");
  });

  it("explica el rechazo de un repo público", async () => {
    const { gateway } = fakeGateway({ repo: { isPrivate: false } });
    const text = formatInitGithub(await initGithub(gateway, "edcilo/web", { dryRun: false }));

    expect(text).toMatch(/público/);
  });
});

describe("repos de una organización", () => {
  const org = { ownerId: "O_1", ownerLogin: "acme", ownerType: "Organization" as const };

  it("busca y crea el Project en la organización, vinculado al repo", async () => {
    const { gateway, owners, writes } = fakeGateway({ repo: org });

    const result = await initGithub(gateway, "acme/web", { dryRun: false });

    expect(owners).toEqual(["acme"]);
    expect(writes()).toContain("createProject O_1 Agent – web R_1");
    expect(result).toMatchObject({ outcome: "done", ownerType: "Organization" });
  });

  it("usa el Project de la organización configurado", async () => {
    const project: ProjectState = {
      id: "P_9",
      number: 9,
      url: "https://github.com/orgs/acme/projects/9",
      title: "Tablero",
      statusField: { id: "F_9", options: DEFAULT_OPTIONS },
      linkedRepoIds: [],
      itemCount: 3,
    };
    const { gateway, owners, writes } = fakeGateway({ repo: org, project, configuredProject: 9 });

    const text = formatInitGithub(await initGithub(gateway, "acme/web", { dryRun: false }));

    expect(owners).toEqual(["acme"]);
    expect(writes()).toContain("linkProject P_9 R_1");
    expect(text).toContain("https://github.com/orgs/acme/projects/9");
  });

  it("si la organización no deja crear el Project, explica qué revisar", async () => {
    const { gateway } = fakeGateway({ repo: org });
    gateway.createProject = async () => {
      throw new Error("Resource not accessible by integration");
    };

    await expect(initGithub(gateway, "acme/web", { dryRun: false })).rejects.toThrow(
      /No se pudo crear el Project en acme.*Resource not accessible.*project.*SSO/s,
    );
  });

  it("el resumen avisa lo que pide una organización: SSO, Resource owner y políticas", async () => {
    const { gateway } = fakeGateway({ repo: org });
    const text = formatInitGithub(await initGithub(gateway, "acme/web", { dryRun: true }));

    expect(text).toContain("organización acme");
    expect(text).toMatch(/SSO/);
    expect(text).toMatch(/Resource owner: acme/);
    expect(text).toMatch(/doctor acme\/web/);
  });

  it("con una cuenta personal no agrega esas notas", async () => {
    const { gateway } = fakeGateway();
    const text = formatInitGithub(await initGithub(gateway, "edcilo/web", { dryRun: true }));
    expect(text).not.toMatch(/SSO|Resource owner/);
  });
});
