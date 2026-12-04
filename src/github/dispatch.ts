import type { Octokit } from "octokit";
import { doctorMessages } from "../doctor/messages.js";

/**
 * Versión de la API REST para `dispatches`: desde 2026-03-10 el endpoint responde 200 con el run y ya no
 * acepta `return_run_details` (con la versión por defecto, 2022-11-28, ese parámetro está obsoleto).
 * Solo esta llamada la fija: el resto sigue en la versión por defecto.
 */
export const DISPATCH_API_VERSION = "2026-03-10";

/** Lanza un workflow con `workflow_dispatch` y devuelve el run que creó. */
export async function dispatchWorkflow(
  octokit: Pick<Octokit, "request">,
  repo: { owner: string; repo: string },
  workflow: string,
  ref: string,
  inputs: Record<string, unknown>,
): Promise<{ id: number; url: string }> {
  const { data } = await octokit.request("POST /repos/{owner}/{repo}/actions/workflows/{workflow_id}/dispatches", {
    ...repo,
    workflow_id: workflow,
    ref,
    inputs,
    headers: { "X-GitHub-Api-Version": DISPATCH_API_VERSION },
  });
  const run = data as unknown as { workflow_run_id?: number; html_url?: string } | undefined;
  if (typeof run?.workflow_run_id !== "number" || !run.html_url) {
    throw new Error(doctorMessages().tokenTest.noRun(workflow, `${repo.owner}/${repo.repo}`));
  }
  return { id: run.workflow_run_id, url: run.html_url };
}
