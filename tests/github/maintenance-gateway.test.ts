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
