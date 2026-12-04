import { describe, expect, it, vi } from "vitest";
import { DISPATCH_API_VERSION, dispatchWorkflow } from "../../src/github/dispatch.js";

describe("dispatchWorkflow", () => {
  it("usa la versión de la API que devuelve el run (sin return_run_details)", async () => {
    const request = vi.fn().mockResolvedValue({
      status: 200,
      data: { workflow_run_id: 42, run_url: "https://api.github.com/x", html_url: "https://github.com/o/r/actions/runs/42" },
    });

    const run = await dispatchWorkflow({ request } as never, { owner: "o", repo: "r" }, "agent-diagnose.yml", "main", {
      check_token: true,
    });

    expect(run).toEqual({ id: 42, url: "https://github.com/o/r/actions/runs/42" });
    expect(DISPATCH_API_VERSION).toBe("2026-03-10");
    const [route, params] = request.mock.calls[0]!;
    expect(route).toBe("POST /repos/{owner}/{repo}/actions/workflows/{workflow_id}/dispatches");
    expect(params).toEqual({
      owner: "o",
      repo: "r",
      workflow_id: "agent-diagnose.yml",
      ref: "main",
      inputs: { check_token: true },
      headers: { "X-GitHub-Api-Version": "2026-03-10" },
    });
    expect(params).not.toHaveProperty("return_run_details");
  });

  it("falla con un mensaje claro si la respuesta no trae el run", async () => {
    const request = vi.fn().mockResolvedValue({ status: 204, data: "" });
    await expect(
      dispatchWorkflow({ request } as never, { owner: "o", repo: "r" }, "agent-diagnose.yml", "main", {}),
    ).rejects.toThrow(/no devolvió el run/);
  });
});
