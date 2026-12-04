import type { Octokit } from "octokit";
import { parse } from "yaml";
import { LABELS, STATUSES } from "../config/config.js";
import { MODEL_LABELS } from "../config/models.js";
import { REPO_CONFIG_PATH, type RepoFiles } from "../config/repo-config.js";

/** `init`, lado de GitHub: etiquetas, Project con sus columnas y ajustes de merge. Es idempotente. */

export interface LabelSpec {
  name: string;
  /** Hex sin `#`, como lo devuelve la API. */
  color: string;
  description: string;
}

export interface StatusOption {
  /** Sin id, la opción es nueva; con id, conserva el valor de las tarjetas que la tienen. */
  id?: string;
  name: string;
  color: string;
  description: string;
}

export interface RepoState {
  id: string;
  ownerId: string;
  ownerLogin: string;
  /** Las organizaciones piden pasos extra: SSO, Resource owner del token y políticas de Actions. */
  ownerType: "User" | "Organization";
  isPrivate: boolean;
  isEmpty: boolean;
  /** undefined en un repo vacío. */
  defaultBranch: string | undefined;
  deleteBranchOnMerge: boolean;
  squashMergeAllowed: boolean;
}

export interface ProjectState {
  id: string;
  number: number;
  url: string;
  title: string;
  statusField: { id: string; options: StatusOption[] } | undefined;
  linkedRepoIds: string[];
  itemCount: number;
}

export interface RepoSettings {
  deleteBranchOnMerge: true;
  squashMergeAllowed: true;
}

export interface InitGithubGateway {
  repo(): Promise<RepoState>;
  labels(): Promise<LabelSpec[]>;
  createLabel(label: LabelSpec): Promise<void>;
  updateLabel(label: LabelSpec): Promise<void>;
  /** `project` de `.github/agent-runner.yml` en la rama por defecto, si el repo ya lo tiene. */
  configuredProject(): Promise<number | undefined>;
  findProject(ownerLogin: string, query: { number: number } | { title: string }): Promise<ProjectState | undefined>;
  /** Crea el Project ya vinculado al repo. */
  createProject(ownerId: string, title: string, repoId: string): Promise<ProjectState>;
  linkProject(projectId: string, repoId: string): Promise<void>;
  /** Reemplaza las opciones del campo; las que llevan id conservan su identidad. */
  setStatusOptions(fieldId: string, options: StatusOption[]): Promise<void>;
  updateRepoSettings(settings: RepoSettings): Promise<void>;
}

const LABEL_DETAILS: Record<string, Omit<LabelSpec, "name">> = {
  [LABELS.ready]: { color: "0E8A16", description: "Tarea revisada; el agente puede tomarla" },
  [LABELS.working]: { color: "FBCA04", description: "El agente está ejecutando la tarea" },
  [LABELS.changed]: { color: "C5DEF5", description: "Reencolar al terminar la ejecución actual (opcional)" },
  [LABELS.review]: { color: "1D76DB", description: "PR abierto, pendiente de revisión humana" },
  [LABELS.failed]: { color: "D93F0B", description: "La ejecución falló; ver comentario en el issue" },
};

const MODEL_LABEL_COLORS: Record<string, string> = { "model:opus": "5319E7", "model:sonnet": "BFD4F2" };

/** `claude-opus-5-5` → `Claude Opus 5.5`. */
function modelDisplayName(model: string): string {
  const [, family = model, major, minor] = /^claude-([a-z]+)-(\d+)-(\d+)$/.exec(model) ?? [];
  const name = family.charAt(0).toUpperCase() + family.slice(1);
  return major ? `Claude ${name} ${major}.${minor}` : model;
}

export const AGENT_LABEL_SPECS: readonly LabelSpec[] = [
  ...Object.values(LABELS).map((name) => ({ name, ...LABEL_DETAILS[name]! })),
  ...Object.entries(MODEL_LABELS).map(([name, model]) => ({
    name,
    color: MODEL_LABEL_COLORS[name] ?? "EDEDED",
    description: `El agente usa ${modelDisplayName(model)} (${model})`,
  })),
];

/** Columnas del campo *Status*, en orden. */
export const STATUS_COLUMNS: readonly Omit<StatusOption, "id">[] = [
  { name: STATUSES.backlog, color: "GRAY", description: "Tarea en redacción o revisión; el agente no la toma" },
  { name: STATUSES.ready, color: "GREEN", description: "Etiqueta agent:ready; en cola para el agente" },
  { name: STATUSES.inProgress, color: "YELLOW", description: "Etiqueta agent:working; el agente está ejecutando" },
  { name: STATUSES.review, color: "BLUE", description: "Etiqueta agent:review; PR abierto, pendiente de revisión" },
  { name: STATUSES.blocked, color: "RED", description: "Etiqueta agent:failed; la ejecución falló" },
  { name: STATUSES.done, color: "PURPLE", description: "Issue cerrado; PR mergeado" },
];

export const projectTitle = (repo: string) => `Agent – ${repo.split("/")[1] ?? repo}`;

export interface InitStep {
  kind: "labels" | "project" | "link" | "columns" | "settings";
  action: "create" | "update" | "none";
  detail: string;
}

export type InitGithubResult =
  | { outcome: "refused"; reason: "public-repo"; repo: string }
  | {
      outcome: "done";
      repo: string;
      ownerType: "User" | "Organization";
      dryRun: boolean;
      empty: boolean;
      defaultBranch: string | undefined;
      /** undefined solo con --dry-run cuando el Project todavía no existe. */
      project: { number: number; url: string; title: string } | undefined;
      steps: InitStep[];
    };

const sameLabel = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * Opciones de *Status* que debe tener el campo, o undefined si ya están todas.
 * Las existentes conservan su id (y su valor en las tarjetas). En un Project recién creado se
 * descartan las columnas por defecto que no son del flujo; en uno existente se conservan al final.
 */
export function planStatusOptions(current: readonly StatusOption[], fresh: boolean): StatusOption[] | undefined {
  if (STATUS_COLUMNS.every((column) => current.some((option) => option.name === column.name))) return undefined;
  const wanted = STATUS_COLUMNS.map((column) => {
    const existing = current.find((option) => option.name === column.name);
    return existing ? { ...existing } : { ...column };
  });
  const extras = fresh ? [] : current.filter((option) => !STATUS_COLUMNS.some((c) => c.name === option.name));
  return [...wanted, ...extras];
}

export async function initGithub(
  gateway: InitGithubGateway,
  repoName: string,
  { dryRun }: { dryRun: boolean },
): Promise<InitGithubResult> {
  const repo = await gateway.repo();
  // El agente se niega a trabajar en repos públicos (ver run): no se prepara nada.
  if (!repo.isPrivate) return { outcome: "refused", reason: "public-repo", repo: repoName };

  // Se resuelve el Project antes de escribir nada: un config que apunta a un Project inexistente
  // falla sin dejar cambios a medias.
  const title = projectTitle(repoName);
  const configured = await gateway.configuredProject();
  let project = await gateway.findProject(repo.ownerLogin, configured === undefined ? { title } : { number: configured });
  if (configured !== undefined && !project) {
    throw new Error(
      `.github/agent-runner.yml dice project: ${configured}, pero ${repo.ownerLogin} no tiene ese Project. ` +
        `Corrige el número o quítalo para que init cree "${title}".`,
    );
  }

  const write = <T>(action: () => Promise<T>) => (dryRun ? undefined : action());
  const steps: InitStep[] = [];

  // Etiquetas
  const existing = await gateway.labels();
  const missing = AGENT_LABEL_SPECS.filter((spec) => !existing.some((label) => sameLabel(label.name, spec.name)));
  const outdated = AGENT_LABEL_SPECS.filter((spec) =>
    existing.some(
      (label) =>
        sameLabel(label.name, spec.name) &&
        (label.color.toLowerCase() !== spec.color.toLowerCase() || label.description !== spec.description),
    ),
  );
  for (const label of missing) await write(() => gateway.createLabel(label));
  for (const label of outdated) await write(() => gateway.updateLabel(label));
  steps.push({
    kind: "labels",
    action: missing.length > 0 ? "create" : outdated.length > 0 ? "update" : "none",
    detail:
      missing.length + outdated.length === 0
        ? `${AGENT_LABEL_SPECS.length} etiquetas al día`
        : [
            missing.length > 0 ? `crear ${missing.map((l) => l.name).join(", ")}` : "",
            outdated.length > 0 ? `actualizar ${outdated.map((l) => l.name).join(", ")}` : "",
          ]
            .filter(Boolean)
            .join("; "),
  });

  // Project, vínculo y columnas
  let fresh = false;
  if (project) {
    const source = configured === undefined ? "ya existe" : "configurado en agent-runner.yml";
    steps.push({ kind: "project", action: "none", detail: `"${project.title}" ${source} (#${project.number})` });
    const linked = project.linkedRepoIds.includes(repo.id);
    if (!linked) await write(() => gateway.linkProject(project!.id, repo.id));
    steps.push({
      kind: "link",
      action: linked ? "none" : "update",
      detail: linked ? "vinculado al repo" : "vincular al repo",
    });
  } else {
    steps.push({ kind: "project", action: "create", detail: `crear "${title}" vinculado al repo` });
    if (!dryRun) {
      project = await gateway.createProject(repo.ownerId, title, repo.id).catch((error: unknown) => {
        throw new Error(
          `No se pudo crear el Project en ${repo.ownerLogin}: ${(error as Error).message}\n` +
            "Revisa que el token de gh tenga el scope project" +
            (repo.ownerType === "Organization"
              ? ", que esté autorizado para la organización si usa SAML SSO y que la organización deje a sus miembros crear Projects."
              : "."),
        );
      });
      fresh = true;
    }
  }

  if (!project) {
    steps.push({ kind: "columns", action: "update", detail: STATUS_COLUMNS.map((c) => c.name).join(", ") });
  } else {
    const field = project.statusField;
    if (!field) {
      throw new Error(
        `El Project #${project.number} no tiene un campo "Status" de selección única. Créalo en la web ` +
          `(Settings → Fields) y vuelve a ejecutar init.`,
      );
    }
    const options = planStatusOptions(field.options, fresh || project.itemCount === 0);
    if (options) await write(() => gateway.setStatusOptions(field.id, options));
    steps.push({
      kind: "columns",
      action: options ? "update" : "none",
      detail: options
        ? options.map((o) => o.name).join(", ")
        : `${STATUS_COLUMNS.length} columnas al día`,
    });
  }

  // Ajustes de merge
  const settingsOk = repo.deleteBranchOnMerge && repo.squashMergeAllowed;
  if (!settingsOk) await write(() => gateway.updateRepoSettings({ deleteBranchOnMerge: true, squashMergeAllowed: true }));
  steps.push({
    kind: "settings",
    action: settingsOk ? "none" : "update",
    detail: "borrar la rama al mergear y Squash merge permitido",
  });

  return {
    outcome: "done",
    repo: repoName,
    ownerType: repo.ownerType,
    dryRun,
    empty: repo.isEmpty,
    defaultBranch: repo.defaultBranch,
    project: project ? { number: project.number, url: project.url, title: project.title } : undefined,
    steps,
  };
}

const STEP_NAMES: Record<InitStep["kind"], string> = {
  labels: "Etiquetas",
  project: "Project",
  link: "Vínculo",
  columns: "Columnas",
  settings: "Ajustes",
};

/** Workflows integrados del Project: la API no permite activarlos. */
const PROJECT_WORKFLOWS = [
  "Item added to project → Backlog",
  "Item reopened → Backlog",
  "Item closed → Done",
  "Pull request merged → Done",
  "Auto-close issue",
];

export function formatInitGithub(result: InitGithubResult): string {
  if (result.outcome === "refused") {
    return (
      `${result.repo} es público: el agente solo trabaja en repos privados y no se cambió nada.\n` +
      `Hazlo privado (Settings → General → Danger Zone) y vuelve a ejecutar init.`
    );
  }
  const lines = [`init ${result.repo}${result.dryRun ? " (simulación: no se cambió nada)" : ""}`];
  for (const step of result.steps) {
    const mark = step.action === "none" ? "✓" : result.dryRun ? "·" : "✔";
    lines.push(`  ${mark} ${STEP_NAMES[step.kind]}: ${step.detail}`);
  }
  lines.push("");
  if (result.project) {
    lines.push(`Project #${result.project.number}: ${result.project.url}`);
    lines.push(`  En .github/agent-runner.yml: project: ${result.project.number}`);
    lines.push(`  Activa en la web (Project → Workflows): ${PROJECT_WORKFLOWS.join("; ")}.`);
  }
  if (result.ownerType === "Organization") {
    const org = result.repo.split("/")[0];
    lines.push(
      `Repo de la organización ${org}:`,
      "  - AGENT_GH_TOKEN (clásico): si la organización usa SAML SSO, autorízalo (Settings → Tokens → Configure SSO).",
      `  - AGENT_SANDBOX_GH_TOKEN (fine-grained): Resource owner: ${org}. La organización puede pedir la aprobación de un admin.`,
      `  - La organización debe permitir runners self-hosted en el repo y los workflows reutilizables del paquete: agent-runner doctor ${result.repo} lo comprueba.`,
    );
  }
  lines.push(
    result.empty
      ? "El repo está vacío: los archivos del flujo irán en un commit directo."
      : `Rama por defecto: ${result.defaultBranch}. Los archivos del flujo irán en un PR.`,
  );
  return lines.join("\n");
}

// --- Gateway real ---

const REPO_QUERY = /* GraphQL */ `
  query ($owner: String!, $name: String!) {
    repository(owner: $owner, name: $name) {
      id
      isPrivate
      isEmpty
      deleteBranchOnMerge
      squashMergeAllowed
      defaultBranchRef { name }
      owner { __typename id login }
    }
  }
`;

const PROJECT_BY_NUMBER_QUERY = /* GraphQL */ `
  query ($owner: String!, $number: Int!) {
    repositoryOwner(login: $owner) {
      ... on ProjectV2Owner {
        projectV2(number: $number) {
          ...ProjectFields
        }
      }
    }
  }
`;

const PROJECTS_QUERY = /* GraphQL */ `
  query ($owner: String!, $title: String!) {
    repositoryOwner(login: $owner) {
      ... on ProjectV2Owner {
        projectsV2(first: 50, query: $title) {
          nodes {
            ...ProjectFields
          }
        }
      }
    }
  }
`;

const PROJECT_FIELDS = /* GraphQL */ `
  fragment ProjectFields on ProjectV2 {
    id
    number
    url
    title
    items { totalCount }
    repositories(first: 100) { nodes { id } }
    field(name: "Status") {
      ... on ProjectV2SingleSelectField {
        id
        options { id name color description }
      }
    }
  }
`;

const CREATE_PROJECT = /* GraphQL */ `
  mutation ($ownerId: ID!, $title: String!, $repositoryId: ID!) {
    createProjectV2(input: { ownerId: $ownerId, title: $title, repositoryId: $repositoryId }) {
      projectV2 {
        ...ProjectFields
      }
    }
  }
`;

const LINK_PROJECT = /* GraphQL */ `
  mutation ($projectId: ID!, $repositoryId: ID!) {
    linkProjectV2ToRepository(input: { projectId: $projectId, repositoryId: $repositoryId }) {
      repository { id }
    }
  }
`;

const SET_OPTIONS = /* GraphQL */ `
  mutation ($fieldId: ID!, $options: [ProjectV2SingleSelectFieldOptionInput!]) {
    updateProjectV2Field(input: { fieldId: $fieldId, singleSelectOptions: $options }) {
      projectV2Field { ... on ProjectV2SingleSelectField { id } }
    }
  }
`;

interface ProjectNode {
  id: string;
  number: number;
  url: string;
  title: string;
  items: { totalCount: number };
  repositories: { nodes: { id: string }[] };
  field: { id?: string; options?: StatusOption[] } | null;
}

function toProjectState(node: ProjectNode): ProjectState {
  const { id: fieldId, options } = node.field ?? {};
  return {
    id: node.id,
    number: node.number,
    url: node.url,
    title: node.title,
    statusField: fieldId && options ? { id: fieldId, options } : undefined,
    linkedRepoIds: node.repositories.nodes.map((repo) => repo.id),
    itemCount: node.items.totalCount,
  };
}

export function createInitGithubGateway(
  octokit: Octokit,
  { owner, repo }: { owner: string; repo: string },
  files: RepoFiles,
): InitGithubGateway {
  return {
    async configuredProject() {
      // Sin `.catch`: si falla la lectura, init no debe caer en buscar por título y duplicar el Project.
      // `read` ya devuelve undefined si no existe el archivo (o el repo está vacío).
      const text = await files.read(REPO_CONFIG_PATH, await files.defaultBranch());
      if (!text) return undefined;
      // Lectura tolerante: init no exige que el resto del config sea válido.
      const project = (parse(text) as { project?: unknown } | null)?.project;
      return typeof project === "number" && Number.isInteger(project) ? project : undefined;
    },

    async repo() {
      const data = await octokit.graphql<{
        repository: {
          id: string;
          isPrivate: boolean;
          isEmpty: boolean;
          deleteBranchOnMerge: boolean;
          squashMergeAllowed: boolean;
          defaultBranchRef: { name: string } | null;
          owner: { __typename: string; id: string; login: string };
        } | null;
      }>(REPO_QUERY, { owner, name: repo });
      const r = data.repository;
      if (!r) throw new Error(`No se encontró el repositorio ${owner}/${repo}`);
      return {
        id: r.id,
        ownerId: r.owner.id,
        ownerLogin: r.owner.login,
        ownerType: r.owner.__typename === "Organization" ? "Organization" : "User",
        isPrivate: r.isPrivate,
        isEmpty: r.isEmpty,
        defaultBranch: r.defaultBranchRef?.name,
        deleteBranchOnMerge: r.deleteBranchOnMerge,
        squashMergeAllowed: r.squashMergeAllowed,
      };
    },

    async labels() {
      const labels = await octokit.paginate(octokit.rest.issues.listLabelsForRepo, { owner, repo, per_page: 100 });
      return labels.map((label) => ({ name: label.name, color: label.color, description: label.description ?? "" }));
    },

    async createLabel(label) {
      await octokit.rest.issues.createLabel({ owner, repo, ...label });
    },

    async updateLabel(label) {
      await octokit.rest.issues.updateLabel({ owner, repo, name: label.name, new_name: label.name, color: label.color, description: label.description });
    },

    async findProject(ownerLogin, query) {
      if ("number" in query) {
        const data = await octokit.graphql<{ repositoryOwner: { projectV2?: ProjectNode | null } | null }>(
          PROJECT_BY_NUMBER_QUERY + PROJECT_FIELDS,
          { owner: ownerLogin, number: query.number },
        ).catch((error: unknown) => {
          // GraphQL responde con error (no null) si el número no existe.
          if (/Could not resolve/.test(String((error as Error).message))) return { repositoryOwner: null };
          throw error;
        });
        const node = data.repositoryOwner?.projectV2;
        return node ? toProjectState(node) : undefined;
      }
      const { title } = query;
      const data = await octokit.graphql<{ repositoryOwner: { projectsV2?: { nodes: ProjectNode[] } } | null }>(
        PROJECTS_QUERY + PROJECT_FIELDS,
        { owner: ownerLogin, title },
      );
      const node = data.repositoryOwner?.projectsV2?.nodes.find((candidate) => candidate.title === title);
      return node ? toProjectState(node) : undefined;
    },

    async createProject(ownerId, title, repositoryId) {
      const data = await octokit.graphql<{ createProjectV2: { projectV2: ProjectNode } }>(
        CREATE_PROJECT + PROJECT_FIELDS,
        { ownerId, title, repositoryId },
      );
      return toProjectState(data.createProjectV2.projectV2);
    },

    async linkProject(projectId, repositoryId) {
      await octokit.graphql(LINK_PROJECT, { projectId, repositoryId });
    },

    async setStatusOptions(fieldId, options) {
      await octokit.graphql(SET_OPTIONS, { fieldId, options });
    },

    async updateRepoSettings() {
      await octokit.rest.repos.update({ owner, repo, delete_branch_on_merge: true, allow_squash_merge: true });
    },
  };
}
