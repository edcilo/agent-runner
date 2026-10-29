import { describe, expect, it, vi } from "vitest";
import { createMaintenanceGateway } from "../../src/github/maintenance-gateway.js";

const repo = { owner: "edcilo", repo: "docker-sandbox-test" };

describe("createMaintenanceGateway", () => {
  it("openIssuesWithLabel lista issues abiertos con la etiqueta, sin PRs", async () => {
    const listForRepo = vi.fn();
    const paginate = vi.fn().mockResolvedValue([{ number: 3 }, { number: 5, pull_request: {} }, { number: 8 }]);
    const octokit = { rest: { issues: { listForRepo } }, paginate } as never;

    await expect(createMaintenanceGateway(octokit, repo).openIssuesWithLabel("agent:working")).resolves.toEqual([3, 8]);
    expect(paginate).toHaveBeenCalledWith(listForRepo, { ...repo, state: "open", labels: "agent:working", per_page: 100 });
  });

  it("lastLabeledAt devuelve la última vez que se puso la etiqueta (ms)", async () => {
    const listEventsForTimeline = vi.fn();
    const paginate = vi.fn().mockResolvedValue([
      { event: "labeled", label: { name: "agent:ready" }, created_at: "2026-10-08T10:00:00Z" },
      { event: "labeled", label: { name: "bug" }, created_at: "2026-10-09T10:00:00Z" },
      { event: "commented", created_at: "2026-10-09T11:00:00Z" },
      { event: "labeled", label: { name: "agent:ready" }, created_at: "2026-10-09T12:00:00Z" },
    ]);
    const octokit = { rest: { issues: { listEventsForTimeline } }, paginate } as never;

    await expect(createMaintenanceGateway(octokit, repo).lastLabeledAt(7, "agent:ready")).resolves.toBe(
      Date.parse("2026-10-09T12:00:00Z"),
    );
    expect(paginate).toHaveBeenCalledWith(listEventsForTimeline, { ...repo, issue_number: 7, per_page: 100 });
  });

  it("lastLabeledAt devuelve undefined si nunca se puso", async () => {
    const octokit = { rest: { issues: { listEventsForTimeline: vi.fn() } }, paginate: vi.fn().mockResolvedValue([]) } as never;

    await expect(createMaintenanceGateway(octokit, repo).lastLabeledAt(7, "agent:ready")).resolves.toBeUndefined();
  });
});

describe("createMaintenanceGateway: issue de rotación", () => {
  it("findOpenIssue busca por título exacto entre los abiertos (sin PRs)", async () => {
    const listForRepo = vi.fn();
    const paginate = vi.fn().mockResolvedValue([
      { number: 3, title: "Rotar tokens del agente (viejo)", body: "a" },
      { number: 4, title: "Rotar tokens del agente", body: "b", pull_request: {} },
      { number: 5, title: "Rotar tokens del agente", body: null },
    ]);
    const octokit = { rest: { issues: { listForRepo } }, paginate } as never;

    await expect(createMaintenanceGateway(octokit, repo).findOpenIssue("Rotar tokens del agente")).resolves.toEqual({
      number: 5,
      body: "",
    });
    expect(paginate).toHaveBeenCalledWith(listForRepo, { ...repo, state: "open", per_page: 100 });
  });

  it("createIssue y updateIssueBody usan la API de issues", async () => {
    const create = vi.fn().mockResolvedValue({ data: { number: 41 } });
    const update = vi.fn().mockResolvedValue({});
    const octokit = { rest: { issues: { create, update } } } as never;
    const gateway = createMaintenanceGateway(octokit, repo);

    await expect(gateway.createIssue("T", "B")).resolves.toBe(41);
    await gateway.updateIssueBody(41, "C");

    expect(create).toHaveBeenCalledWith({ ...repo, title: "T", body: "B" });
    expect(update).toHaveBeenCalledWith({ ...repo, issue_number: 41, body: "C" });
  });

  it("closeIssue comenta y luego cierra el issue como completado", async () => {
    const calls: string[] = [];
    const createComment = vi.fn(async () => void calls.push("comment"));
    const update = vi.fn(async () => void calls.push("close"));
    const octokit = { rest: { issues: { createComment, update } } } as never;

    await createMaintenanceGateway(octokit, repo).closeIssue(41, "Resuelto");

    expect(createComment).toHaveBeenCalledWith({ ...repo, issue_number: 41, body: "Resuelto" });
    expect(update).toHaveBeenCalledWith({ ...repo, issue_number: 41, state: "closed", state_reason: "completed" });
    expect(calls).toEqual(["comment", "close"]);
  });
});
