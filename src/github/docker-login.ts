import { repoMessages } from "../orchestrator/messages.js";

/** Títulos del issue (uno por idioma): el mantenimiento lo busca por ellos para no duplicarlo (Fase 9, D3). */
export { DOCKER_LOGIN_TITLES } from "../orchestrator/messages.js";

/**
 * Issue que abre el mantenimiento cuando `sbx` dice que no hay sesión de Docker. El cuerpo
 * solo depende del error, así que no se edita cada hora mientras siga igual.
 */
export function dockerLoginIssue(error: string): { title: string; body: string } {
  const m = repoMessages().docker;
  const body = [m.intro, "", m.error, "", "```text", error, "```", "", m.whatToDo, "", "```sh", "sbx login", "```", "", m.check, "", m.footer].join(
    "\n",
  );
  return { title: m.title, body };
}

export function dockerLoginResolvedComment(): string {
  return repoMessages().docker.resolved;
}
