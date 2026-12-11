import { localized } from "../i18n/index.js";

/**
 * Lo que ve el repo desde el orquestador: comentarios, motivos y sugerencias de los fallos, issues
 * de mantenimiento y logs de Actions. Los comandos de Actions fijan el idioma del repo
 * (`language` en `.github/agent-runner.yml`) antes de usarlo.
 */

const es = {
  comments: {
    taken: "🤖 **Tarea tomada por el agente.** La tarjeta pasa a *In progress*.",
    succeeded: "✅ **Tarea completada.** La tarjeta pasa a *In review*.",
    noPr: "Ejecución sin PR (agente simulado).",
    draft: "⚠️ El PR quedó en **borrador**: el agente reportó que la verificación no pasó.",
    summary: "**Resumen del agente**",
    failed: "❌ **La ejecución falló.** La tarjeta pasa a *Blocked*.",
    reason: "**Motivo:**",
    whatToDo: "**Qué hacer:**",
    branch: "**Rama:**",
    lastProgress: "**Último progreso del agente**",
    usage: "**Consumo:**",
    usageLimitRetry: (attempt: number, max: number) =>
      `🔁 **Reintento automático tras el límite de uso de Claude** (intento ${attempt} de ${max}). ` +
      "La tarjeta pasa a *Ready for agent*.",
    usageLimitExhausted: (max: number) =>
      `⚠️ Se alcanzaron los ${max} reintentos automáticos tras el límite de uso de Claude. ` +
      "Vuelve a poner `agent:ready` cuando quieras reintentar.",
    busyRetry: (attempt: number, max: number) =>
      `🔁 **Reintento automático:** la ejecución anterior no consiguió un lugar libre en la Mac (intento ${attempt} de ${max}). ` +
      "La tarjeta pasa a *Ready for agent*.",
    busyExhausted: (max: number) =>
      `⚠️ Se alcanzaron los ${max} reintentos automáticos por falta de un lugar libre en la Mac. ` +
      "Vuelve a poner `agent:ready` cuando quieras reintentar.",
    dockerLoginRetry: (attempt: number, max: number) =>
      `🔁 **Reintento automático:** la sesión de Docker de \`sbx\` vuelve a estar activa (intento ${attempt} de ${max}). ` +
      "La tarjeta pasa a *Ready for agent*.",
    dockerLoginExhausted: (max: number) =>
      `⚠️ Se alcanzaron los ${max} reintentos automáticos tras la sesión de Docker caducada. ` +
      "Vuelve a poner `agent:ready` cuando quieras reintentar.",
    requeued: (changes: string) =>
      `🔁 **La tarea cambió durante la ejecución** (${changes}). Se vuelve a encolar para procesar los cambios ` +
      "sobre la misma rama y el mismo PR.",
    expiredRequeued: (hours: number) =>
      `🔁 **Reintento automático:** la ejecución anterior expiró en la cola de GitHub (más de ${hours} h sin ` +
      "procesarse, por ejemplo con la Mac apagada). Se vuelve a encolar.",
    changesPending: (changes: string) =>
      `📝 La tarea cambió durante la ejecución (${changes}), pero **no se reencola** por el tipo de fallo. ` +
      "Los cambios se procesarán cuando vuelvas a poner `agent:ready`.",
    invalidTask: (list: string) =>
      `⚠️ **La tarea no se puede ejecutar:** faltan secciones obligatorias o están vacías:\n\n${list}\n\n` +
      "Completa la descripción y vuelve a poner la etiqueta `agent:ready`.",
    waitingForSlot: (maxConcurrent: number, waitMinutes: number) =>
      `⏳ En espera de un lugar libre (${maxConcurrent} agentes ocupados en la Mac). ` +
      `La tarea empieza en cuanto se libere uno; si en ${waitMinutes} min no hay lugar, el mantenimiento la reintenta.`,
    reviewAccepted: (issue: number, ready: boolean) =>
      `🔁 **Revisión recibida.** ${
        ready
          ? "El agente la atenderá en la próxima ejecución"
          : "El agente está trabajando en la tarea; la atenderá en cuanto termine"
      }, sobre esta misma rama y este PR (tarea #${issue}). ` +
      "Para pedir otra pasada después, vuelve a poner la etiqueta `agent:ready` en el PR.",
    reviewRequested: (prUrl: string, ready: boolean) =>
      ready
        ? `🔁 **Revisión del PR** (${prUrl}): el agente vuelve a ejecutarse para atenderla. La tarjeta pasa a *Ready for agent*.`
        : `📝 **Revisión del PR** (${prUrl}) durante la ejecución: se vuelve a encolar al terminar la ejecución actual.`,
    reviewAddressed: (issue: number) =>
      `✅ **Revisión atendida** (tarea #${issue}). La descripción del PR explica qué se atendió en esta pasada.`,
    anotherPass: "Para otra pasada, deja tus comentarios y vuelve a poner la etiqueta `agent:ready` en el PR.",
    reviewFailed: (reason: string, issue: number) =>
      `❌ **No se pudo atender la revisión.** ${reason}\n\nEl detalle y qué hacer están en la tarea #${issue}.`,
    reviewUpToDate: (issue: number, reviewedAt: string) =>
      `ℹ️ **Sin comentarios nuevos:** el agente ya atendió la revisión de este PR (tarea #${issue}; ` +
      `última actividad atendida: \`${reviewedAt}\`), así que no se lanza otra pasada.\n\n` +
      "Para pedir otra, deja un comentario nuevo (o edita uno) y vuelve a poner la etiqueta `agent:ready` en el PR. " +
      "Para repetir la tarea sin cambiar la revisión, pon `agent:ready` en el issue.",
    reviewIssueClosed: (issue: number) =>
      `⚠️ **No se ejecuta el agente:** la tarea #${issue} está cerrada. ` +
      "Reábrela y vuelve a poner la etiqueta `agent:ready` en el PR.",
    merged: (base: string, prUrl: string) => `✅ **Mergeado en \`${base}\`** (${prUrl}). Se cierra la tarea.`,
    invalidBranch: (branch: string, notFound: boolean) =>
      `⚠️ **La tarea no se puede ejecutar:** la **Rama destino** \`${branch}\` ${
        notFound ? "no existe en el repositorio" : "no es un nombre de rama válido"
      }.\n\n` +
      "Corrige el campo (o déjalo vacío para usar la rama configurada) y vuelve a poner la etiqueta `agent:ready`.",
    publicRepo:
      "⛔ **La tarea no se puede ejecutar:** el repositorio es público y el agente solo trabaja en repositorios " +
      "privados (corre en un runner self-hosted).\n\n" +
      "Haz privado el repositorio y vuelve a poner la etiqueta `agent:ready`.",
    footerOn: (runner: string) => ` en \`${runner}\``,
    localRun: "ejecución local",
    logTrimmed: "… (log recortado, se muestran las últimas líneas)",
  },
  hints: {
    timeout:
      "Si la tarea es grande, divídela o aumenta `agent.timeoutMinutes` en `.github/agent-runner.yml`; luego vuelve a poner `agent:ready`.",
    invalid_output: "Revisa el log de la ejecución y el estado de `sbx` (`gh workflow run agent-diagnose.yml`).",
    no_pr:
      "Lee el resumen del agente: puede que no haya podido completar la tarea. Ajusta la descripción y vuelve a poner `agent:ready`.",
    draft_pr:
      "Revisa el PR: corrige la tarea o el código y vuelve a poner `agent:ready`, o termina el PR a mano. " +
      "Si el agente no tenía el lenguaje del proyecto (p. ej. `node: command not found`), define `sandbox.image` " +
      "o `sandbox.verify` en `.github/agent-runner.yml`.",
    wrong_base:
      "El PR apunta a otra rama que la **Rama destino** de la tarea. Cambia su base (`gh pr edit --base`) o vuelve a poner `agent:ready` para que el agente lo corrija.",
    setup_failed:
      "Revisa la salida de `sandbox.setup` en `.github/agent-runner.yml` (dependencias, red, versión). Si el sandbox quedó en mal estado, `agent-runner sandbox reset`; luego vuelve a poner `agent:ready`.",
    busy: "**Nada:** el mantenimiento la reintenta sola. Si pasa seguido, sube `AGENT_MAX_CONCURRENT` en `~/.agent-runner/config.env` de la Mac.",
    main_push: "Revisa los commits listados y revierte los que no correspondan. Después vuelve a poner `agent:ready`.",
    agent_error: "Revisa el log del job; si el error es del sandbox, ejecuta `gh workflow run agent-diagnose.yml`.",
    interrupted: "Revisa el run en Actions. Para reintentar, vuelve a poner `agent:ready` (si la tarea es larga, divídela).",
    docker_login:
      "Ejecuta `sbx login` en la terminal de la Mac del runner. Al recuperar la sesión, el mantenimiento reintenta la tarea solo.",
    usage_limit: "Vuelve a poner `agent:ready` después del reinicio del límite.",
    max_turns: "Divide la tarea en partes más pequeñas o aumenta `AGENT_MAX_TURNS`.",
    prompt_too_long: "Divide la tarea o acota los archivos implicados.",
    api_error:
      "Reintenta más tarde; si persiste, revisa el modelo (`agent.model` en `.github/agent-runner.yml` o la etiqueta `model:*`) y las credenciales de `sbx`.",
    execution_error: "Revisa el log de la ejecución.",
  },
  reasons: {
    dockerLogin: (message: string) => `La sesión de Docker de \`sbx\` caducó (${message}).`,
    usageLimit: (detail: string | undefined) =>
      detail ? `Se alcanzó el límite de uso de Claude (${detail}).` : "Se alcanzó el límite de uso de Claude.",
    maxTurns: (detail: string) => `El agente alcanzó el límite de turnos (${detail}).`,
    turns: (n: number) => `${n} ${n === 1 ? "turno" : "turnos"}`,
    promptTooLong: "El contexto superó el máximo del modelo.",
    apiError: (status: string, detail: string) => `Error de la API de Claude${status}${detail}`,
    executionError: (cause: string, detail: string) => `Claude terminó con error (${cause})${detail}`,
    busy: (max: number, minutes: number) =>
      `La Mac ya tenía ${max} agentes trabajando durante ${minutes} min y la tarea no consiguió un lugar libre.`,
    setupTimeout: (minutes: number) => `superó el tiempo límite (${minutes} min)`,
    setupExit: (code: number | null) => `terminó con código ${code}`,
    setupFailed: (setup: string, why: string) => `La preparación del entorno (\`${setup}\`) ${why}; el agente no se ejecutó.`,
    networkFailed: (detail: string) =>
      `No se pudieron aplicar las reglas de \`sandbox.network\` al sandbox (${detail}); el agente no se ejecutó.`,
    mcpFailed: (detail: string) =>
      `No se pudieron cargar los servidores de \`sandbox.mcp\` en el sandbox (${detail}); el agente no se ejecutó.`,
    mcpHint:
      "Comprueba que cada servidor de `sandbox.mcp` esté registrado y autorizado en la Mac (`sbx mcp ls`; si falta, `sbx mcp add`, y si pide autorización, `sbx mcp auth`) y ejecuta `agent-runner doctor`; luego vuelve a poner `agent:ready`.",
    networkHint:
      "Revisa los patrones de `sandbox.network` en `.github/agent-runner.yml` y que `sbx` funcione en la Mac (`agent-runner doctor`); luego vuelve a poner `agent:ready`.",
    timeout: (minutes: number) => `El agente superó el tiempo límite (${minutes} min)`,
    invalidOutput: (code: number | null) => `La salida de Claude no es válida (código ${code})`,
    noPr: (branch: string) => `El agente terminó sin abrir un PR para \`${branch}\``,
    wrongBase: (prBase: string, base: string) =>
      `El PR apunta a \`${prBase}\`, pero la rama destino de la tarea es \`${base}\`.`,
    draftPr: "El agente abrió el PR en **borrador**: la verificación no pasó.",
    mainPush: (where: string) => `⚠️ El agente escribió directamente en ${where}.`,
    and: " y ",
    interrupted:
      "La ejecución se interrumpió antes de terminar (job cancelado, tiempo del job agotado, o reinicio o apagado de la Mac).",
    gitConfig: (key: string, stderr: string) => `No se pudo configurar git ${key} en el sandbox: ${stderr}`,
  },
  usage: {
    unknownModel: "modelo desconocido",
    tokens: (total: string, output: string) => `${total} tokens (salida ${output})`,
    cost: (usd: string) => `≈ $${usd} USD a precio de lista`,
    lastAction: (action: string) => `Última acción: ${action}`,
    using: (action: string) => `Usando ${action}`,
    aTool: "una herramienta",
  },
  changes: {
    title: "título",
    comments: (n: number) => (n === 1 ? "1 comentario nuevo o editado" : `${n} comentarios nuevos o editados`),
    manual: "se marcó `agent:changed`",
  },
  sandbox: {
    noMeta: "no tiene metadatos",
    tooOld: (days: number, max: number) => `tiene ${days} días (máximo ${max})`,
    templateChanged: (from: string, to: string) => `cambió la plantilla (${from} → ${to})`,
    mcpDynamic: "se creó con MCP dinámico (ahora se crea con --static-mcp none)",
    standard: "estándar",
  },
  tokens: {
    title: "Rotar tokens del agente",
    invalid: "inválido",
    expired: "vencido",
    and: " y ",
    steps: {
      AGENT_GH_TOKEN:
        "**`AGENT_GH_TOKEN`** (orquestador): PAT *classic* con scopes `repo` y `project`, en " +
        "https://github.com/settings/tokens.",
      AGENT_SANDBOX_GH_TOKEN:
        "**`AGENT_SANDBOX_GH_TOKEN`** (agente): PAT *fine-grained* solo para este repositorio, con " +
        "Contents (lectura y escritura), Pull requests (lectura y escritura) y Metadata (lectura), en " +
        "https://github.com/settings/personal-access-tokens.",
    },
    invalidIntro: (names: string) =>
      `🔑 **Tokens del agente inválidos.** GitHub rechaza ${names} ("Bad credentials"): venció, se revocó, se regeneró o ` +
      "el secret tiene otro valor. Mientras tanto, el orquestador o el agente no funcionan.",
    expiringIntro: "🔑 **Tokens del agente por vencer.** Sin ellos, el orquestador o el agente dejan de funcionar.",
    table: "| Secret | Vence | Días restantes |",
    how: "**Cómo rotarlos** (genera el nuevo con los mismos permisos y una fecha de vencimiento):",
    store: "Luego guárdalo en Actions desde una terminal (pide el valor sin mostrarlo):",
    footer:
      "El mantenimiento actualiza este issue cada hora y lo cierra solo cuando los tokens funcionen y ninguno esté por vencer.",
    resolved: "✅ Los tokens del agente funcionan y ninguno está por vencer. Se cierra este issue.",
  },
  docker: {
    title: "Iniciar sesión en Docker (`sbx login`)",
    intro:
      "🐳 **La sesión de Docker de `sbx` caducó.** Mientras no se renueve, el agente no puede trabajar " +
      "y las tareas fallan con `docker_login`.",
    error: "Error de `sbx`:",
    whatToDo: "**Qué hacer:** en una terminal de la Mac del runner, con el usuario que lo ejecuta:",
    check: "Para comprobarlo, `sbx ls` debe responder sin error.",
    footer:
      "No hace falta tocar nada más: el mantenimiento revisa cada hora, cierra este issue solo cuando " +
      "`sbx` vuelve a responder y reintenta las tareas que fallaron por esto.",
    resolved:
      "✅ `sbx` vuelve a responder: la sesión de Docker está activa. Se cierra este issue y el " +
      "mantenimiento reintenta las tareas que fallaron con `docker_login`.",
  },
  maintain: {
    summary: (r: {
      sandboxes: number;
      logs: number;
      work: number;
      recovered: number;
      retriggered: number;
      usage: number;
      usageExhausted: number;
      busy: number;
      busyExhausted: number;
      docker: number;
      dockerExhausted: number;
      expiring: number;
      invalid: number;
      dockerLogin: boolean;
      errors: number;
    }) =>
      `sandboxes: ${r.sandboxes} · logs: ${r.logs} · TASK.md: ${r.work} · recuperadas: ${r.recovered} · ` +
      `reintentadas: ${r.retriggered} · límite de uso: ${r.usage} (agotadas ${r.usageExhausted}) · ` +
      `sin lugar: ${r.busy} (agotadas ${r.busyExhausted}) · tras \`sbx login\`: ${r.docker} ` +
      `(agotadas ${r.dockerExhausted}) · tokens por vencer: ${r.expiring} · ` +
      `${r.invalid ? `tokens inválidos: ${r.invalid} · ` : ""}` +
      `${r.dockerLogin ? "sesión de Docker: caducada · " : ""}errores: ${r.errors}`,
    noDockerSession: (message: string) => `sbx sin sesión de Docker: se omite el sandbox (${message})`,
    dockerIssue: "issue de sesión de Docker",
    tokenIssue: "issue de tokens",
    retry: (issue: number) => `reintento automático #${issue}`,
  },
  log: {
    mirror: (issue: number, sha: string) => `#${issue}: copia espejo en ${sha}`,
    noSlot: (issue: number, minutes: number) => `#${issue}: sin lugar libre tras ${minutes} min`,
    agentRunning: (issue: number, model: string) => `#${issue}: agente en ejecución (${model})`,
    eventsLog: (issue: number, message: string) => `#${issue}: no se pudo abrir el log de eventos: ${message}`,
    protectedCommits: (issue: number, branch: string, shas: string) =>
      `#${issue}: ⚠️ commits del agente en ${branch}: ${shas}`,
    sandboxKept: (issue: number, name: string) => `#${issue}: sandbox conservado en ejecución (${name})`,
    releaseSlot: (issue: number, message: string) => `#${issue}: no se pudo soltar el lugar: ${message}`,
    recreate: (issue: number, name: string, code: number | null, stderr: string) =>
      `#${issue}: se recrea ${name}: el reinicio falló (${code}): ${stderr}`,
    setupFailed: (issue: number, why: string) => `#${issue}: setup ${why}`,
    network: (issue: number, added: string, removed: string) => `#${issue}: red del sandbox: +[${added}] -[${removed}]`,
    networkFailed: (issue: number, detail: string) => `#${issue}: no se aplicaron las reglas de red: ${detail}`,
    mcp: (issue: number, loaded: string, unloaded: string) => `#${issue}: MCP del sandbox: +[${loaded}] -[${unloaded}]`,
    mcpFailed: (issue: number, detail: string) => `#${issue}: no se cargaron los servidores MCP: ${detail}`,
    stopFailed: (name: string, message: string) => `no se pudo detener ${name}: ${message}`,
    fullLog: (issue: number, path: string) => `#${issue}: log completo en ${path}`,
    fullLogFailed: (issue: number, message: string) => `#${issue}: no se pudo escribir el log completo: ${message}`,
    branchOrPr: (branch: string, message: string) => `no se pudo obtener la rama o el PR de ${branch}: ${message}`,
    publicRepo: (issue: number) => `#${issue}: el repositorio es público; no se ejecuta el agente`,
    missingSections: (issue: number, sections: string) => `#${issue}: faltan secciones: ${sections}`,
    badBranch: (issue: number, branch: string, problem: string) =>
      `#${issue}: rama destino \`${branch}\` no usable (${problem})`,
    taken: (issue: number, base: string) => `#${issue}: tomada (rama destino ${base})`,
    unexpected: (issue: number, reason: string) => `#${issue}: error inesperado: ${reason}`,
    markFailed: (issue: number, reason: string) => `#${issue}: no se pudo marcar como fallida: ${reason}`,
    prComment: (issue: number, pr: number, reason: string) => `#${issue}: no se pudo comentar en el PR #${pr}: ${reason}`,
    previousWork: (issue: number, reason: string) => `#${issue}: no se pudo consultar el trabajo previo: ${reason}`,
    changedNoRequeue: (issue: number, detail: string, kind: string) =>
      `#${issue}: la tarea cambió (${detail}), pero no se reencola tras ${kind}`,
    changedRequeue: (issue: number, detail: string) => `#${issue}: la tarea cambió durante la ejecución (${detail}); se reencola`,
    notWorking: (issue: number, label: string) => `#${issue}: no está en ${label}; el issue no se modifica`,
    interrupted: (issue: number) => `#${issue}: ejecución interrumpida; se marca como fallida`,
    removeFailed: (issue: number, name: string, message: string) => `#${issue}: no se pudo eliminar ${name}: ${message}`,
    closedUnmerged: (pr: number) => `PR #${pr}: se cerró sin mergear; no se cierra nada`,
    notAgentBranch: (pr: number, head: string) => `PR #${pr}: ${head} no es una rama del agente`,
    deletedFork: "(fork borrado)",
    skipped: (pr: number, why: string) => `PR #${pr}: se omite (${why})`,
    taskFile: (issue: number, path: string) => `#${issue}: TASK.md en ${path}`,
    recreating: (issue: number, name: string, reason: string) => `#${issue}: se recrea ${name}: ${reason}`,
    reusing: (issue: number, name: string) => `#${issue}: se reutiliza ${name}`,
    sandboxRemoved: (issue: number, name: string) => `#${issue}: sandbox ${name} eliminado`,
    isPr: (pr: number, issue: number) => `PR #${pr}: #${issue} es un pull request, no un issue`,
    alreadyClosed: (pr: number, issue: number) => `PR #${pr}: #${issue} ya está cerrado`,
    mergedClosed: (pr: number, issue: number, base: string) => `PR #${pr}: #${issue} cerrado (mergeado en ${base})`,
    stillOpen: (issue: number) => `#${issue}: sigue abierto; no se quitan etiquetas`,
    labelsRemoved: (issue: number, labels: string) => `#${issue}: etiquetas quitadas: ${labels}`,
    none: "ninguna",
    branchKept: (issue: number, branch: string, url: string) => `#${issue}: ${branch} tiene un PR abierto (${url}); se conserva`,
    reviewRead: (issue: number, pr: number, reason: string) => `#${issue}: no se pudo leer la revisión del PR #${pr}: ${reason}`,
    reviewRelayed: (pr: number, issue: number, label: string) => `PR #${pr}: revisión relevada a #${issue} (${label})`,
    reviewReadRelay: (pr: number, reason: string) => `PR #${pr}: no se pudo leer la revisión (se releva igual): ${reason}`,
    skip: {
      senderNotAllowed: (sender: string) => `${sender} no está en la lista permitida`,
      notOpen: "el PR no está abierto",
      labelMissing: (label: string) => `el PR ya no tiene ${label}`,
      notAgentBranch: (head: string) => `${head} no es una rama del agente`,
      isPr: (issue: number) => `#${issue} es un pull request`,
      authorNotAllowed: (issue: number) => `el autor de #${issue} no está permitido`,
      issueClosed: (issue: number) => `#${issue} está cerrado`,
      upToDate: (reviewedAt: string) => `sin actividad de revisión posterior a la última pasada atendida, del ${reviewedAt}`,
    },
  },
  errors: {
    noColumn: (name: string, available: string) => `La columna "${name}" no existe en el tablero. Disponibles: ${available}`,
    noProject: (number: number, owner: string) => `No se encontró el Project #${number} de ${owner}`,
    noStatusField: (number: number) => `El Project #${number} no tiene un campo "Status" de selección única`,
    noIssue: (number: number, repo: string) => `No se encontró el issue #${number} en ${repo}`,
    noPr: "No se encontró el pull request",
    isPr: (number: number) => `#${number} es un pull request, no un issue`,
  },
};

const en: typeof es = {
  comments: {
    taken: "🤖 **Task taken by the agent.** The card moves to *In progress*.",
    succeeded: "✅ **Task completed.** The card moves to *In review*.",
    noPr: "Run without a PR (simulated agent).",
    draft: "⚠️ The PR was left as a **draft**: the agent reported that verification didn't pass.",
    summary: "**Agent summary**",
    failed: "❌ **The run failed.** The card moves to *Blocked*.",
    reason: "**Reason:**",
    whatToDo: "**What to do:**",
    branch: "**Branch:**",
    lastProgress: "**Agent's latest progress**",
    usage: "**Usage:**",
    usageLimitRetry: (attempt, max) =>
      `🔁 **Automatic retry after the Claude usage limit** (attempt ${attempt} of ${max}). ` +
      "The card moves to *Ready for agent*.",
    usageLimitExhausted: (max) =>
      `⚠️ Reached the ${max} automatic retries after the Claude usage limit. ` +
      "Add `agent:ready` again when you want to retry.",
    busyRetry: (attempt, max) =>
      `🔁 **Automatic retry:** the previous run didn't get a free slot on the Mac (attempt ${attempt} of ${max}). ` +
      "The card moves to *Ready for agent*.",
    busyExhausted: (max) =>
      `⚠️ Reached the ${max} automatic retries for lack of a free slot on the Mac. ` +
      "Add `agent:ready` again when you want to retry.",
    dockerLoginRetry: (attempt, max) =>
      `🔁 **Automatic retry:** the \`sbx\` Docker session is active again (attempt ${attempt} of ${max}). ` +
      "The card moves to *Ready for agent*.",
    dockerLoginExhausted: (max) =>
      `⚠️ Reached the ${max} automatic retries after the expired Docker session. ` +
      "Add `agent:ready` again when you want to retry.",
    requeued: (changes) =>
      `🔁 **The task changed during the run** (${changes}). It's queued again to process the changes ` +
      "on the same branch and the same PR.",
    expiredRequeued: (hours) =>
      `🔁 **Automatic retry:** the previous run expired in the GitHub queue (more than ${hours} h without ` +
      "being processed, for example with the Mac turned off). It's queued again.",
    changesPending: (changes) =>
      `📝 The task changed during the run (${changes}), but **it isn't queued again** because of the kind of failure. ` +
      "The changes will be processed when you add `agent:ready` again.",
    invalidTask: (list) =>
      `⚠️ **The task can't run:** required sections are missing or empty:\n\n${list}\n\n` +
      "Complete the description and add the `agent:ready` label again.",
    waitingForSlot: (maxConcurrent, waitMinutes) =>
      `⏳ Waiting for a free slot (${maxConcurrent} agents busy on the Mac). ` +
      `The task starts as soon as one frees up; if there's no slot within ${waitMinutes} min, maintenance retries it.`,
    reviewAccepted: (issue, ready) =>
      `🔁 **Review received.** ${
        ready
          ? "The agent will address it in the next run"
          : "The agent is working on the task; it will address it as soon as it finishes"
      }, on this same branch and this PR (task #${issue}). ` +
      "To ask for another pass later, add the `agent:ready` label to the PR again.",
    reviewRequested: (prUrl, ready) =>
      ready
        ? `🔁 **PR review** (${prUrl}): the agent runs again to address it. The card moves to *Ready for agent*.`
        : `📝 **PR review** (${prUrl}) during the run: it's queued again when the current run finishes.`,
    reviewAddressed: (issue) =>
      `✅ **Review addressed** (task #${issue}). The PR description explains what this pass addressed.`,
    anotherPass: "For another pass, leave your comments and add the `agent:ready` label to the PR again.",
    reviewFailed: (reason, issue) =>
      `❌ **Couldn't address the review.** ${reason}\n\nThe details and what to do are in task #${issue}.`,
    reviewUpToDate: (issue, reviewedAt) =>
      `ℹ️ **No new comments:** the agent already addressed this PR's review (task #${issue}; ` +
      `latest activity addressed: \`${reviewedAt}\`), so no other pass is launched.\n\n` +
      "To ask for another one, leave a new comment (or edit one) and add the `agent:ready` label to the PR again. " +
      "To repeat the task without changing the review, add `agent:ready` to the issue.",
    reviewIssueClosed: (issue) =>
      `⚠️ **The agent doesn't run:** task #${issue} is closed. ` +
      "Reopen it and add the `agent:ready` label to the PR again.",
    merged: (base, prUrl) => `✅ **Merged into \`${base}\`** (${prUrl}). Closing the task.`,
    invalidBranch: (branch, notFound) =>
      `⚠️ **The task can't run:** the **Target branch** \`${branch}\` ${
        notFound ? "doesn't exist in the repository" : "is not a valid branch name"
      }.\n\n` +
      "Fix the field (or leave it empty to use the configured branch) and add the `agent:ready` label again.",
    publicRepo:
      "⛔ **The task can't run:** the repository is public and the agent only works on private " +
      "repositories (it runs on a self-hosted runner).\n\n" +
      "Make the repository private and add the `agent:ready` label again.",
    footerOn: (runner) => ` on \`${runner}\``,
    localRun: "local run",
    logTrimmed: "… (log trimmed, showing the last lines)",
  },
  hints: {
    timeout:
      "If the task is large, split it or increase `agent.timeoutMinutes` in `.github/agent-runner.yml`; then add `agent:ready` again.",
    invalid_output: "Check the run log and the state of `sbx` (`gh workflow run agent-diagnose.yml`).",
    no_pr:
      "Read the agent summary: it may not have been able to complete the task. Adjust the description and add `agent:ready` again.",
    draft_pr:
      "Check the PR: fix the task or the code and add `agent:ready` again, or finish the PR by hand. " +
      "If the agent didn't have the project's language (e.g. `node: command not found`), set `sandbox.image` " +
      "or `sandbox.verify` in `.github/agent-runner.yml`.",
    wrong_base:
      "The PR targets a branch other than the task's **Target branch**. Change its base (`gh pr edit --base`) or add `agent:ready` again so the agent fixes it.",
    setup_failed:
      "Check the output of `sandbox.setup` in `.github/agent-runner.yml` (dependencies, network, version). If the sandbox is in a bad state, run `agent-runner sandbox reset`; then add `agent:ready` again.",
    busy: "**Nothing:** maintenance retries it automatically. If it happens often, raise `AGENT_MAX_CONCURRENT` in `~/.agent-runner/config.env` on the Mac.",
    main_push: "Check the listed commits and revert the ones that don't belong. Then add `agent:ready` again.",
    agent_error: "Check the job log; if the error comes from the sandbox, run `gh workflow run agent-diagnose.yml`.",
    interrupted: "Check the run in Actions. To retry, add `agent:ready` again (if the task is long, split it).",
    docker_login:
      "Run `sbx login` in a terminal on the runner's Mac. Once the session is back, maintenance retries the task automatically.",
    usage_limit: "Add `agent:ready` again after the limit resets.",
    max_turns: "Split the task into smaller parts or increase `AGENT_MAX_TURNS`.",
    prompt_too_long: "Split the task or narrow down the files involved.",
    api_error:
      "Retry later; if it persists, check the model (`agent.model` in `.github/agent-runner.yml` or the `model:*` label) and the `sbx` credentials.",
    execution_error: "Check the run log.",
  },
  reasons: {
    dockerLogin: (message) => `The \`sbx\` Docker session expired (${message}).`,
    usageLimit: (detail) => (detail ? `Reached the Claude usage limit (${detail}).` : "Reached the Claude usage limit."),
    maxTurns: (detail) => `The agent reached the turn limit (${detail}).`,
    turns: (n) => `${n} ${n === 1 ? "turn" : "turns"}`,
    promptTooLong: "The context exceeded the model's maximum.",
    apiError: (status, detail) => `Claude API error${status}${detail}`,
    executionError: (cause, detail) => `Claude ended with an error (${cause})${detail}`,
    busy: (max, minutes) =>
      `The Mac already had ${max} agents working for ${minutes} min and the task didn't get a free slot.`,
    setupTimeout: (minutes) => `timed out (${minutes} min)`,
    setupExit: (code) => `exited with code ${code}`,
    setupFailed: (setup, why) => `Environment setup (\`${setup}\`) ${why}; the agent didn't run.`,
    networkFailed: (detail) => `Couldn't apply the \`sandbox.network\` rules to the sandbox (${detail}); the agent didn't run.`,
    mcpFailed: (detail) => `Couldn't load the \`sandbox.mcp\` servers into the sandbox (${detail}); the agent didn't run.`,
    mcpHint:
      "Check that every server in `sandbox.mcp` is registered and authorized on the Mac (`sbx mcp ls`; if missing, `sbx mcp add`, and if it needs authorization, `sbx mcp auth`) and run `agent-runner doctor`; then add `agent:ready` again.",
    networkHint:
      "Check the `sandbox.network` patterns in `.github/agent-runner.yml` and that `sbx` works on the Mac (`agent-runner doctor`); then add `agent:ready` again.",
    timeout: (minutes) => `The agent timed out (${minutes} min)`,
    invalidOutput: (code) => `Claude's output is not valid (code ${code})`,
    noPr: (branch) => `The agent finished without opening a PR for \`${branch}\``,
    wrongBase: (prBase, base) => `The PR targets \`${prBase}\`, but the task's target branch is \`${base}\`.`,
    draftPr: "The agent opened the PR as a **draft**: verification didn't pass.",
    mainPush: (where) => `⚠️ The agent wrote directly to ${where}.`,
    and: " and ",
    interrupted:
      "The run was interrupted before finishing (job cancelled, job time limit reached, or the Mac restarted or shut down).",
    gitConfig: (key, stderr) => `Couldn't configure git ${key} in the sandbox: ${stderr}`,
  },
  usage: {
    unknownModel: "unknown model",
    tokens: (total, output) => `${total} tokens (output ${output})`,
    cost: (usd) => `≈ $${usd} USD at list price`,
    lastAction: (action) => `Last action: ${action}`,
    using: (action) => `Using ${action}`,
    aTool: "a tool",
  },
  changes: {
    title: "title",
    comments: (n) => (n === 1 ? "1 new or edited comment" : `${n} new or edited comments`),
    manual: "`agent:changed` was added",
  },
  sandbox: {
    noMeta: "has no metadata",
    tooOld: (days, max) => `is ${days} days old (max ${max})`,
    templateChanged: (from, to) => `the template changed (${from} → ${to})`,
    mcpDynamic: "it was created with dynamic MCP (it's now created with --static-mcp none)",
    standard: "standard",
  },
  tokens: {
    title: "Rotate the agent tokens",
    invalid: "invalid",
    expired: "expired",
    and: " and ",
    steps: {
      AGENT_GH_TOKEN:
        "**`AGENT_GH_TOKEN`** (orchestrator): *classic* PAT with the `repo` and `project` scopes, at " +
        "https://github.com/settings/tokens.",
      AGENT_SANDBOX_GH_TOKEN:
        "**`AGENT_SANDBOX_GH_TOKEN`** (agent): *fine-grained* PAT for this repository only, with " +
        "Contents (read and write), Pull requests (read and write) and Metadata (read), at " +
        "https://github.com/settings/personal-access-tokens.",
    },
    invalidIntro: (names) =>
      `🔑 **Invalid agent tokens.** GitHub rejects ${names} ("Bad credentials"): it expired, was revoked, was regenerated, or ` +
      "the secret has a different value. Until then, the orchestrator or the agent doesn't work.",
    expiringIntro: "🔑 **Agent tokens about to expire.** Without them, the orchestrator or the agent stops working.",
    table: "| Secret | Expires | Days left |",
    how: "**How to rotate them** (create the new one with the same permissions and an expiration date):",
    store: "Then save it in Actions from a terminal (it asks for the value without showing it):",
    footer:
      "Maintenance updates this issue every hour and closes it automatically once the tokens work and none is about to expire.",
    resolved: "✅ The agent tokens work and none is about to expire. Closing this issue.",
  },
  docker: {
    title: "Sign in to Docker (`sbx login`)",
    intro:
      "🐳 **The `sbx` Docker session expired.** Until it's renewed, the agent can't work " +
      "and tasks fail with `docker_login`.",
    error: "`sbx` error:",
    whatToDo: "**What to do:** in a terminal on the runner's Mac, as the user that runs it:",
    check: "To check it, `sbx ls` must respond without an error.",
    footer:
      "Nothing else is needed: maintenance checks every hour, closes this issue automatically once " +
      "`sbx` responds again, and retries the tasks that failed because of this.",
    resolved:
      "✅ `sbx` responds again: the Docker session is active. Closing this issue; " +
      "maintenance retries the tasks that failed with `docker_login`.",
  },
  maintain: {
    summary: (r) =>
      `sandboxes: ${r.sandboxes} · logs: ${r.logs} · TASK.md: ${r.work} · recovered: ${r.recovered} · ` +
      `retriggered: ${r.retriggered} · usage limit: ${r.usage} (exhausted ${r.usageExhausted}) · ` +
      `no slot: ${r.busy} (exhausted ${r.busyExhausted}) · after \`sbx login\`: ${r.docker} ` +
      `(exhausted ${r.dockerExhausted}) · expiring tokens: ${r.expiring} · ` +
      `${r.invalid ? `invalid tokens: ${r.invalid} · ` : ""}` +
      `${r.dockerLogin ? "Docker session: expired · " : ""}errors: ${r.errors}`,
    noDockerSession: (message) => `sbx has no Docker session: skipping the sandbox (${message})`,
    dockerIssue: "Docker session issue",
    tokenIssue: "token issue",
    retry: (issue) => `automatic retry #${issue}`,
  },
  log: {
    mirror: (issue, sha) => `#${issue}: mirror at ${sha}`,
    noSlot: (issue, minutes) => `#${issue}: no free slot after ${minutes} min`,
    agentRunning: (issue, model) => `#${issue}: agent running (${model})`,
    eventsLog: (issue, message) => `#${issue}: couldn't open the events log: ${message}`,
    protectedCommits: (issue, branch, shas) => `#${issue}: ⚠️ agent commits on ${branch}: ${shas}`,
    sandboxKept: (issue, name) => `#${issue}: sandbox kept running (${name})`,
    releaseSlot: (issue, message) => `#${issue}: couldn't release the slot: ${message}`,
    recreate: (issue, name, code, stderr) => `#${issue}: recreating ${name}: the reset failed (${code}): ${stderr}`,
    setupFailed: (issue, why) => `#${issue}: setup ${why}`,
    network: (issue, added, removed) => `#${issue}: sandbox network: +[${added}] -[${removed}]`,
    networkFailed: (issue, detail) => `#${issue}: network rules not applied: ${detail}`,
    mcp: (issue, loaded, unloaded) => `#${issue}: sandbox MCP: +[${loaded}] -[${unloaded}]`,
    mcpFailed: (issue, detail) => `#${issue}: MCP servers not loaded: ${detail}`,
    stopFailed: (name, message) => `couldn't stop ${name}: ${message}`,
    fullLog: (issue, path) => `#${issue}: full log at ${path}`,
    fullLogFailed: (issue, message) => `#${issue}: couldn't write the full log: ${message}`,
    branchOrPr: (branch, message) => `couldn't get the branch or PR of ${branch}: ${message}`,
    publicRepo: (issue) => `#${issue}: the repository is public; the agent doesn't run`,
    missingSections: (issue, sections) => `#${issue}: missing sections: ${sections}`,
    badBranch: (issue, branch, problem) => `#${issue}: target branch \`${branch}\` not usable (${problem})`,
    taken: (issue, base) => `#${issue}: taken (target branch ${base})`,
    unexpected: (issue, reason) => `#${issue}: unexpected error: ${reason}`,
    markFailed: (issue, reason) => `#${issue}: couldn't mark it as failed: ${reason}`,
    prComment: (issue, pr, reason) => `#${issue}: couldn't comment on PR #${pr}: ${reason}`,
    previousWork: (issue, reason) => `#${issue}: couldn't check previous work: ${reason}`,
    changedNoRequeue: (issue, detail, kind) => `#${issue}: the task changed (${detail}), but it isn't queued again after ${kind}`,
    changedRequeue: (issue, detail) => `#${issue}: the task changed during the run (${detail}); queuing it again`,
    notWorking: (issue, label) => `#${issue}: not in ${label}; the issue isn't modified`,
    interrupted: (issue) => `#${issue}: run interrupted; marking it as failed`,
    removeFailed: (issue, name, message) => `#${issue}: couldn't remove ${name}: ${message}`,
    closedUnmerged: (pr) => `PR #${pr}: closed without merging; nothing to close`,
    notAgentBranch: (pr, head) => `PR #${pr}: ${head} is not an agent branch`,
    deletedFork: "(deleted fork)",
    skipped: (pr, why) => `PR #${pr}: skipped (${why})`,
    taskFile: (issue, path) => `#${issue}: TASK.md at ${path}`,
    recreating: (issue, name, reason) => `#${issue}: recreating ${name}: ${reason}`,
    reusing: (issue, name) => `#${issue}: reusing ${name}`,
    sandboxRemoved: (issue, name) => `#${issue}: sandbox ${name} removed`,
    isPr: (pr, issue) => `PR #${pr}: #${issue} is a pull request, not an issue`,
    alreadyClosed: (pr, issue) => `PR #${pr}: #${issue} is already closed`,
    mergedClosed: (pr, issue, base) => `PR #${pr}: #${issue} closed (merged into ${base})`,
    stillOpen: (issue) => `#${issue}: still open; labels are kept`,
    labelsRemoved: (issue, labels) => `#${issue}: labels removed: ${labels}`,
    none: "none",
    branchKept: (issue, branch, url) => `#${issue}: ${branch} has an open PR (${url}); keeping it`,
    reviewRead: (issue, pr, reason) => `#${issue}: couldn't read the review of PR #${pr}: ${reason}`,
    reviewRelayed: (pr, issue, label) => `PR #${pr}: review relayed to #${issue} (${label})`,
    reviewReadRelay: (pr, reason) => `PR #${pr}: couldn't read the review (relaying anyway): ${reason}`,
    skip: {
      senderNotAllowed: (sender) => `${sender} is not in the allowlist`,
      notOpen: "the PR is not open",
      labelMissing: (label) => `the PR no longer has ${label}`,
      notAgentBranch: (head) => `${head} is not an agent branch`,
      isPr: (issue) => `#${issue} is a pull request`,
      authorNotAllowed: (issue) => `the author of #${issue} is not allowed`,
      issueClosed: (issue) => `#${issue} is closed`,
      upToDate: (reviewedAt) => `no review activity after the last addressed pass, from ${reviewedAt}`,
    },
  },
  errors: {
    noColumn: (name, available) => `The board has no "${name}" column. Available: ${available}`,
    noProject: (number, owner) => `Project #${number} of ${owner} not found`,
    noStatusField: (number) => `Project #${number} has no single-select "Status" field`,
    noIssue: (number, repo) => `Issue #${number} not found in ${repo}`,
    noPr: "Pull request not found",
    isPr: (number) => `#${number} is a pull request, not an issue`,
  },
};

export const repoMessages = localized({ es, en });

/** Títulos de los issues de mantenimiento en todos los idiomas: se buscan por cualquiera para no duplicarlos. */
export const TOKEN_ROTATION_TITLES = [es.tokens.title, en.tokens.title] as const;
export const DOCKER_LOGIN_TITLES = [es.docker.title, en.docker.title] as const;
/** Celdas de un token inválido en la tabla del issue, en cualquier idioma. */
export const INVALID_CELLS = [es.tokens.invalid, en.tokens.invalid] as const;
