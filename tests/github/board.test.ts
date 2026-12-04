import { describe, expect, it, vi } from "vitest";
import { STATUSES } from "../../src/config/config.js";
import {
  createBoard,
  createProjectGateway,
  resolveStatusOption,
  type ProjectGateway,
  type StatusField,
} from "../../src/github/board.js";

const statusField: StatusField = {
  projectId: "PVT_1",
  fieldId: "FIELD_1",
  options: [
    { id: "opt-backlog", name: "Backlog" },
    { id: "opt-progress", name: "In progress" },
    { id: "opt-review", name: "In review" },
  ],
};

const project = { owner: "edcilo", number: 1 };

function fakeGateway(overrides: Partial<ProjectGateway> = {}): ProjectGateway {
  return {
    getStatusField: vi.fn().mockResolvedValue(statusField),
    findIssueItem: vi.fn().mockResolvedValue({ issueId: "I_7", itemId: "ITEM_7" }),
    addItem: vi.fn().mockResolvedValue("ITEM_NEW"),
    setStatus: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

describe("resolveStatusOption", () => {
  it("encuentra la opción por nombre", () => {
    expect(resolveStatusOption(statusField, "In review")).toBe("opt-review");
  });

  it("falla listando las opciones disponibles si no existe", () => {
    expect(() => resolveStatusOption(statusField, "Blocked")).toThrow(
      /"Blocked".*Backlog, In progress, In review/,
    );
  });
});

describe("createBoard", () => {
  it("mueve el item del issue a la columna indicada", async () => {
    const gateway = fakeGateway();
    const board = createBoard(gateway, project, STATUSES);

    await board.moveIssue(7, "inProgress");

    expect(gateway.getStatusField).toHaveBeenCalledWith("edcilo", 1);
    expect(gateway.findIssueItem).toHaveBeenCalledWith(7, "PVT_1");
    expect(gateway.setStatus).toHaveBeenCalledWith("PVT_1", "ITEM_7", "FIELD_1", "opt-progress");
    expect(gateway.addItem).not.toHaveBeenCalled();
  });

  it("agrega el issue al Project si aún no está", async () => {
    const gateway = fakeGateway({
      findIssueItem: vi.fn().mockResolvedValue({ issueId: "I_7", itemId: undefined }),
    });

    await createBoard(gateway, project, STATUSES).moveIssue(7, "review");

    expect(gateway.addItem).toHaveBeenCalledWith("PVT_1", "I_7");
    expect(gateway.setStatus).toHaveBeenCalledWith("PVT_1", "ITEM_NEW", "FIELD_1", "opt-review");
  });

  it("consulta el campo Status una sola vez por ejecución", async () => {
    const gateway = fakeGateway();
    const board = createBoard(gateway, project, STATUSES);

    await board.moveIssue(7, "inProgress");
    await board.moveIssue(7, "review");

    expect(gateway.getStatusField).toHaveBeenCalledTimes(1);
  });

  it("falla antes de escribir si la columna no existe en el tablero", async () => {
    const gateway = fakeGateway();

    await expect(createBoard(gateway, project, STATUSES).moveIssue(7, "blocked")).rejects.toThrow(
      /"Blocked"/,
    );
    expect(gateway.setStatus).not.toHaveBeenCalled();
  });
});

describe("createProjectGateway", () => {
  const repo = { owner: "edcilo", repo: "docker-sandbox-test" };

  function octokitWith(response: unknown) {
    const graphql = vi.fn().mockResolvedValue(response);
    return { octokit: { graphql } as never, graphql };
  }

  it("getStatusField lee el Project y las opciones de Status", async () => {
    const { octokit, graphql } = octokitWith({
      repositoryOwner: {
        projectV2: {
          id: "PVT_1",
          field: { id: "FIELD_1", options: [{ id: "o1", name: "Backlog" }] },
        },
      },
    });

    const field = await createProjectGateway(octokit, repo).getStatusField("edcilo", 1);

    expect(field).toEqual({ projectId: "PVT_1", fieldId: "FIELD_1", options: [{ id: "o1", name: "Backlog" }] });
    expect(graphql).toHaveBeenCalledWith(expect.stringContaining("projectV2(number: $number)"), {
      owner: "edcilo",
      number: 1,
    });
  });

  it("getStatusField sirve igual con el Project de una organización (repositoryOwner + ProjectV2Owner)", async () => {
    const { octokit, graphql } = octokitWith({
      repositoryOwner: { projectV2: { id: "PVT_9", field: { id: "FIELD_9", options: [] } } },
    });

    const field = await createProjectGateway(octokit, { owner: "acme", repo: "web" }).getStatusField("acme", 9);

    expect(field.projectId).toBe("PVT_9");
    const [query, variables] = graphql.mock.calls[0]!;
    expect(query).toContain("repositoryOwner(login: $owner)");
    expect(query).toContain("... on ProjectV2Owner");
    expect(query).not.toMatch(/\buser\(|organization\(/);
    expect(variables).toEqual({ owner: "acme", number: 9 });
  });

  it("getStatusField falla si no encuentra el Project", async () => {
    const { octokit } = octokitWith({ repositoryOwner: { projectV2: null } });

    await expect(createProjectGateway(octokit, repo).getStatusField("edcilo", 9)).rejects.toThrow(
      /Project #9/,
    );
  });

  it("getStatusField falla si el Project no tiene campo Status de selección única", async () => {
    const { octokit } = octokitWith({ repositoryOwner: { projectV2: { id: "PVT_1", field: null } } });

    await expect(createProjectGateway(octokit, repo).getStatusField("edcilo", 1)).rejects.toThrow(
      /Status/,
    );
  });

  it("findIssueItem devuelve el item que pertenece al Project", async () => {
    const { octokit, graphql } = octokitWith({
      repository: {
        issue: {
          id: "I_7",
          projectItems: {
            nodes: [
              { id: "ITEM_OTHER", project: { id: "PVT_OTHER" } },
              { id: "ITEM_7", project: { id: "PVT_1" } },
            ],
          },
        },
      },
    });

    const result = await createProjectGateway(octokit, repo).findIssueItem(7, "PVT_1");

    expect(result).toEqual({ issueId: "I_7", itemId: "ITEM_7" });
    expect(graphql).toHaveBeenCalledWith(expect.any(String), { ...repo, number: 7 });
  });

  it("findIssueItem devuelve itemId undefined si el issue no está en el Project", async () => {
    const { octokit } = octokitWith({
      repository: { issue: { id: "I_7", projectItems: { nodes: [] } } },
    });

    await expect(createProjectGateway(octokit, repo).findIssueItem(7, "PVT_1")).resolves.toEqual({
      issueId: "I_7",
      itemId: undefined,
    });
  });

  it("findIssueItem falla si el issue no existe", async () => {
    const { octokit } = octokitWith({ repository: { issue: null } });

    await expect(createProjectGateway(octokit, repo).findIssueItem(99, "PVT_1")).rejects.toThrow(/#99/);
  });

  it("addItem agrega el issue y devuelve el id del item", async () => {
    const { octokit, graphql } = octokitWith({ addProjectV2ItemById: { item: { id: "ITEM_NEW" } } });

    await expect(createProjectGateway(octokit, repo).addItem("PVT_1", "I_7")).resolves.toBe("ITEM_NEW");
    expect(graphql).toHaveBeenCalledWith(expect.stringContaining("addProjectV2ItemById"), {
      projectId: "PVT_1",
      contentId: "I_7",
    });
  });

  it("setStatus actualiza el campo con la opción indicada", async () => {
    const { octokit, graphql } = octokitWith({});

    await createProjectGateway(octokit, repo).setStatus("PVT_1", "ITEM_7", "FIELD_1", "opt-review");

    expect(graphql).toHaveBeenCalledWith(expect.stringContaining("updateProjectV2ItemFieldValue"), {
      projectId: "PVT_1",
      itemId: "ITEM_7",
      fieldId: "FIELD_1",
      optionId: "opt-review",
    });
  });
});
