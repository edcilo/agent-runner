/** Título fijo del issue: el mantenimiento lo busca por él para no duplicarlo (Fase 9, D3). */
export const DOCKER_LOGIN_TITLE = "Iniciar sesión en Docker (`sbx login`)";

/**
 * Issue que abre el mantenimiento cuando `sbx` dice que no hay sesión de Docker. El cuerpo
 * solo depende del error, así que no se edita cada hora mientras siga igual.
 */
export function dockerLoginIssue(error: string): { title: string; body: string } {
  const body = [
    "🐳 **La sesión de Docker de `sbx` caducó.** Mientras no se renueve, el agente no puede trabajar " +
      "y las tareas fallan con `docker_login`.",
    "",
    "Error de `sbx`:",
    "",
    "```text",
    error,
    "```",
    "",
    "**Qué hacer:** en una terminal de la Mac del runner, con el usuario que lo ejecuta:",
    "",
    "```sh",
    "sbx login",
    "```",
    "",
    "Para comprobarlo, `sbx ls` debe responder sin error.",
    "",
    "No hace falta tocar nada más: el mantenimiento revisa cada hora, cierra este issue solo cuando " +
      "`sbx` vuelve a responder y reintenta las tareas que fallaron por esto.",
  ].join("\n");
  return { title: DOCKER_LOGIN_TITLE, body };
}

export function dockerLoginResolvedComment(): string {
  return (
    "✅ `sbx` vuelve a responder: la sesión de Docker está activa. Se cierra este issue y el " +
    "mantenimiento reintenta las tareas que fallaron con `docker_login`."
  );
}
