import { localized } from "../i18n/index.js";
import { PACKAGE_REPO } from "../version.js";

/** Mensajes de `init` en la Mac: pasos, preguntas, avisos, script del runner y secrets. */

const es = {
  repo: {
    labels: {
      ready: "Tarea revisada; el agente puede tomarla",
      working: "El agente está ejecutando la tarea",
      changed: "Reencolar al terminar la ejecución actual (opcional)",
      review: "PR abierto, pendiente de revisión humana",
      failed: "La ejecución falló; ver comentario en el issue",
      model: (name: string) => `El agente usa ${name}`,
    },
    columns: {
      backlog: "Tarea en redacción o revisión; el agente no la toma",
      ready: "Etiqueta agent:ready; en cola para el agente",
      inProgress: "Etiqueta agent:working; el agente está ejecutando",
      review: "Etiqueta agent:review; PR abierto, pendiente de revisión",
      blocked: "Etiqueta agent:failed; la ejecución falló",
      done: "Issue cerrado; PR mergeado",
    },
    config: {
      header: "# Configuración de agent-runner para este repositorio (la generó `agent-runner init`).",
      defaultBranch: "# El orquestador la lee siempre desde la rama por defecto, nunca desde la rama del agente.",
      language: "idioma de lo que ve el repo: issues, comentarios, MANUAL.md (en o es)",
      allowlist: "# Usuarios que pueden crear tareas y poner agent:ready.",
      project: "# Número del Project (tablero) del dueño del repositorio.",
      base: "rama destino de los PR y base de la rama del agente",
      protectedBranches: "el agente nunca debe hacer push a estas ramas",
      model: "modelo por defecto; la etiqueta model:* lo cambia por tarea",
      protectedPaths: "el agente no debe modificarlas",
      sandbox: [
        "# Entorno del sandbox (opcional):",
        "#   setup: se ejecuta antes que Claude (dependencias); el sandbox se reutiliza entre tareas",
        "#   verify: tests con el Docker del repo (p. ej. `docker compose run --rm test`)",
        "#   image: imagen para `docker run` si el repo no tiene Docker propio",
      ],
      workflows: (repo: string) => `# Repo de los workflows reutilizables que llaman los agent-*.yml (por defecto, ${repo}).`,
    },
    claudeMd: "Generado por agent-runner init: las convenciones del repo están en AGENTS.md.",
    manualMark: "Este archivo lo genera `agent-runner init`",
    pr: {
      intro: "Configura el flujo de `agent-runner` en este repositorio (generado por `agent-runner init`).",
      created: "nuevo",
      updated: "actualizado",
      outro:
        "Al mergear, los workflows quedan activos. Antes de la primera tarea, revisa los pasos que imprimió `init` " +
        "(secrets y runner) y ejecuta `agent-runner doctor`.",
    },
  },
  github: {
    labelsUpToDate: (n: number) => `${n} etiquetas al día`,
    create: (names: string) => `crear ${names}`,
    update: (names: string) => `actualizar ${names}`,
    projectExists: "ya existe",
    projectConfigured: "configurado en agent-runner.yml",
    linked: "vinculado al repo",
    link: "vincular al repo",
    createProject: (title: string) => `crear "${title}" vinculado al repo`,
    columnsUpToDate: (n: number) => `${n} columnas al día`,
    settings: "borrar la rama al mergear y Squash merge permitido",
    configuredProjectMissing: (project: number, owner: string, title: string) =>
      `.github/agent-runner.yml dice project: ${project}, pero ${owner} no tiene ese Project. ` +
      `Corrige el número o quítalo para que init cree "${title}".`,
    projectCreateFailed: (owner: string, message: string, organization: boolean) =>
      `No se pudo crear el Project en ${owner}: ${message}\nRevisa que el token de gh tenga el scope project` +
      (organization
        ? ", que esté autorizado para la organización si usa SAML SSO y que la organización deje a sus miembros crear Projects."
        : "."),
    noStatusField: (project: number) =>
      `El Project #${project} no tiene un campo "Status" de selección única. Créalo en la web ` +
      "(Settings → Fields) y vuelve a ejecutar init.",
    repoNotFound: (repo: string) => `No se encontró el repositorio ${repo}`,
    steps: { labels: "Etiquetas", project: "Project", link: "Vínculo", columns: "Columnas", settings: "Ajustes" },
    refused: (repo: string) =>
      `${repo} es público: el agente solo trabaja en repos privados y no se cambió nada.\n` +
      "Hazlo privado (Settings → General → Danger Zone) y vuelve a ejecutar init.",
    dryRun: " (simulación: no se cambió nada)",
    projectConfigLine: (n: number) => `  En .github/agent-runner.yml: project: ${n}`,
    projectWorkflows: (list: string) => `  Activa en la web (Project → Workflows): ${list}.`,
    organization: (org: string, repo: string) => [
      `Repo de la organización ${org}:`,
      "  - AGENT_GH_TOKEN (clásico): si la organización usa SAML SSO, autorízalo (Settings → Tokens → Configure SSO).",
      `  - AGENT_SANDBOX_GH_TOKEN (fine-grained): Resource owner: ${org}. La organización puede pedir la aprobación de un admin.`,
      `  - La organización debe permitir runners self-hosted en el repo y los workflows reutilizables del paquete: agent-runner doctor ${repo} lo comprueba.`,
    ],
    emptyRepo: "El repo está vacío: los archivos del flujo irán en un commit directo en GitHub (git pull para traerlo a tu copia).",
    defaultBranch: (branch: string | undefined) => `Rama por defecto: ${branch}. Los archivos del flujo irán en un PR.`,
    projectPending: "(se crea al aplicar)",
  },
  files: {
    composeNote: (file: string) =>
      `Detecté ${file}: si los tests corren con Docker Compose, define sandbox.verify (p. ej. \`docker compose run --rm test\`).`,
    dockerfileNote:
      "Detecté Dockerfile: si la verificación usa esa imagen, define sandbox.verify " +
      "(p. ej. `docker build -t app . && docker run --rm app <tests>`).",
    prettierNote:
      "Detecté Prettier: los archivos que genera init no siguen tu formato y `prettier --check` fallaría " +
      "(no los formatees: deben coincidir con su plantilla). Agrega a .prettierignore:\n",
    conflict: (option: string, flag: string, key: string, configured: string, path: string) =>
      `${option} ${flag} no coincide con ${key} (${configured}) de ${path}, que init no ` +
      `modifica. Cámbialo en ese archivo (${key}) y vuelve a correr init.`,
    questions: {
      allowlist: "Usuarios permitidos",
      base: "Rama destino de los PR",
      protectedBranches: "Ramas protegidas",
      model: "Modelo por defecto",
      setup: "sandbox.setup: comando que instala las dependencias en el sandbox antes del agente, sobre la rama base " +
        "(vacío = ninguno; déjalo vacío en un repo vacío)",
      verify:
        "sandbox.verify: comando con el que el agente comprueba su trabajo, como tu CI " +
        "(vacío = usa sandbox.image)",
      image:
        "sandbox.image: imagen de Docker con el lenguaje del proyecto, p. ej. node:24-alpine " +
        "(vacío = el agente elige una imagen oficial y dice cuál en el PR; el sandbox no trae lenguajes)",
      language: "Idioma del repo (en/es)",
    },
    unknownLanguage: (value: string, options: string) => `Idioma desconocido "${value}". Opciones: ${options}`,
    unknownModel: (value: string, options: string) => `Modelo desconocido "${value}". Opciones: ${options}`,
    configKept: "ya existe; no se modifica",
    manualKept: "MANUAL.md propio del repo; no se reemplaza",
    actions: { create: "crear", update: "actualizar", keep: "sin cambios" },
    modes: { direct: "commit directo en GitHub (repo vacío; git pull para traerlo a tu copia)", pr: (branch: string) => `PR desde ${branch}`, none: "nada que escribir" },
    header: (how: string, dryRun: boolean) => `Archivos: ${how}${dryRun ? " (simulación)" : ""}`,
    workflowScope: (message: string) =>
      `${message}\nEl token no puede escribir en .github/workflows/: init necesita un token con el scope ` +
      "`workflow` (p. ej. GH_TOKEN=$(gh auth token), si `gh auth status` lo muestra).",
    nothingToWrite: "No hay archivos que escribir",
    baseNotProtected: (base: string) => `Aviso: la rama destino ${base} no está en protectedBranches.`,
    noLanguage:
      "Aviso: sin sandbox.image ni sandbox.verify, el sandbox no trae Node, Python ni otro lenguaje: el agente " +
      "elegirá una imagen oficial del lenguaje del proyecto y dirá en el PR cuál usó. Para que sea siempre la misma, " +
      "define sandbox.image (p. ej. node:24-alpine) en .github/agent-runner.yml. En un repo vacío pon solo " +
      "sandbox.image: sandbox.setup corre antes del agente sobre la rama base, así que agrégalo cuando exista el " +
      "archivo de dependencias (p. ej. package.json).",
    baseMissing: (base: string, repo: string) =>
      `Aviso: la rama ${base} no existe en ${repo}. Créala antes de la primera tarea o las tareas quedarán en Blocked.`,
  },
  scopes: {
    missing: (scopes: string, command: string, refresh: string) =>
      `El token de gh no tiene ${scopes}, que ${command} necesita.\n` +
      `Agrégalos con: ${refresh}\n` +
      "(Si usas GH_TOKEN, crea un token con esos scopes.)",
  },
  runner: {
    releaseNoSha: (tag: string, arch: string) => `Las notas de actions/runner ${tag} no traen el sha256 de ${arch}`,
    secretsHeader:
      "Secrets que faltan (gh pide el valor sin mostrarlo; nunca lo pases como argumento). " +
      `Cómo crear cada token: https://github.com/${PACKAGE_REPO}/blob/main/README.es.md#4-secrets`,
    secretHelp: {
      AGENT_GH_TOKEN: "PAT clásico del orquestador, con los scopes repo y project (puede ser el mismo para todos los repos).",
      AGENT_SANDBOX_GH_TOKEN:
        "PAT fine-grained del agente, solo para este repo: Contents y Pull requests en Read and write, sin Workflows, " +
        "con vencimiento. Créalo en https://github.com/settings/personal-access-tokens/new",
    },
    installed: (repo: string) => `Runner: ya está instalado en ~/.agent-runner/${repo}/runner.`,
    migrate: (from: string, repo: string) => `migrar el runner de ${from} a ~/.agent-runner/${repo}/runner`,
    install: (repo: string) => `instalar el runner en ~/.agent-runner/${repo}/runner`,
    runScript: (what: string) => `Runner: ${what}. Revisa el script y ejecútalo desde tu terminal:`,
    dryRun: (what: string) => `Runner: ${what} (con --dry-run no se escribe el script).`,
    script: {
      header: (repo: string, migrateFrom: string | undefined) =>
        `# Generado por \`agent-runner init ${repo}\`. ` +
        (migrateFrom ? `Migra el runner self-hosted del repo de ${migrateFrom} a` : "Instala el runner self-hosted del repo en"),
      service: (repo: string) => `# ~/.agent-runner/${repo}/runner, como servicio de launchd (SessionCreate=false).`,
      fromTerminal: "# Ejecútalo desde tu terminal, no desde un job: config.sh guarda en .path el PATH de esta terminal.",
      unsupportedArch: "Arquitectura no soportada",
      pathComment: "# El runner usa el PATH de esta terminal: deben estar las herramientas del flujo.",
      missingBin: (bin: string) => `Falta ${bin} en el PATH de esta terminal.`,
      alreadyInstalled: (repo: string, dir: string) => `El runner de ${repo} ya está instalado en ${dir}.`,
      legacyComment: (dir: string) => [
        `# 0. Baja del runner anterior (${dir}): sin job en curso, se desinstala el servicio y se`,
        "#    quita su registro en GitHub. Solo si sigue configurado (.runner), para poder repetir el script.",
        "#    El directorio queda sin uso; bórralo cuando confirmes que todo funciona.",
      ],
      legacyBusy: (repo: string) =>
        `El runner mac-agent de ${repo} está ejecutando un job (o no se pudo consultar); espera a que termine.`,
      binariesComment:
        "# 1. Binarios: una descarga por versión, verificada con su sha256, y un clon con cp -c (en APFS no ocupa disco).",
      partialComment: "# Una instalación anterior a medias (sin .runner) se descarta: cp -R copiaría dentro de ella.",
      partial: (dir: string) => `Se descarta la instalación incompleta de ${dir}.`,
      registerComment:
        "# 2. Registro: el token se pide en el momento (dura 1 h) y va por el entorno, nunca como argumento.",
      serviceComment:
        "# 3. Servicio de launchd con la plantilla del paquete: SessionCreate=false da acceso al llavero (sbx).",
      sessionCreate: (service: string) => `SessionCreate no quedó en false en ${service}.`,
      done: (repo: string, dir: string) => `Listo: runner de ${repo} en ${dir}. Comprueba todo con: agent-runner doctor ${repo}`,
    },
  },
};

const en: typeof es = {
  repo: {
    labels: {
      ready: "Task reviewed; the agent can take it",
      working: "The agent is running the task",
      changed: "Queue again when the current run finishes (optional)",
      review: "PR open, waiting for human review",
      failed: "The run failed; see the comment on the issue",
      model: (name) => `The agent uses ${name}`,
    },
    columns: {
      backlog: "Task being written or reviewed; the agent doesn't take it",
      ready: "agent:ready label; queued for the agent",
      inProgress: "agent:working label; the agent is running",
      review: "agent:review label; PR open, waiting for review",
      blocked: "agent:failed label; the run failed",
      done: "Issue closed; PR merged",
    },
    config: {
      header: "# agent-runner configuration for this repository (generated by `agent-runner init`).",
      defaultBranch: "# The orchestrator always reads it from the default branch, never from the agent's branch.",
      language: "language of what the repo sees: issues, comments, MANUAL.md (en or es)",
      allowlist: "# Users who can create tasks and add agent:ready.",
      project: "# Number of the repository owner's Project (board).",
      base: "PR target branch and base of the agent's branch",
      protectedBranches: "the agent must never push to these branches",
      model: "default model; the model:* label changes it per task",
      protectedPaths: "the agent must not modify them",
      sandbox: [
        "# Sandbox environment (optional):",
        "#   setup: runs before Claude (dependencies); the sandbox is reused across tasks",
        "#   verify: tests with the repo's Docker (e.g. `docker compose run --rm test`)",
        "#   image: image for `docker run` if the repo has no Docker of its own",
      ],
      workflows: (repo) => `# Repo with the reusable workflows the agent-*.yml files call (default: ${repo}).`,
    },
    claudeMd: "Generated by agent-runner init: the repo's conventions are in AGENTS.md.",
    manualMark: "This file is generated by `agent-runner init`",
    pr: {
      intro: "Sets up the `agent-runner` workflow in this repository (generated by `agent-runner init`).",
      created: "new",
      updated: "updated",
      outro:
        "Once merged, the workflows are active. Before the first task, check the steps `init` printed " +
        "(secrets and runner) and run `agent-runner doctor`.",
    },
  },
  github: {
    labelsUpToDate: (n) => `${n} labels up to date`,
    create: (names) => `create ${names}`,
    update: (names) => `update ${names}`,
    projectExists: "already exists",
    projectConfigured: "configured in agent-runner.yml",
    linked: "linked to the repo",
    link: "link to the repo",
    createProject: (title) => `create "${title}" linked to the repo`,
    columnsUpToDate: (n) => `${n} columns up to date`,
    settings: "delete the branch on merge and allow squash merge",
    configuredProjectMissing: (project, owner, title) =>
      `.github/agent-runner.yml says project: ${project}, but ${owner} has no such Project. ` +
      `Fix the number or remove it so init creates "${title}".`,
    projectCreateFailed: (owner, message, organization) =>
      `Couldn't create the Project in ${owner}: ${message}\nCheck that the gh token has the project scope` +
      (organization
        ? ", that it is authorized for the organization if it uses SAML SSO, and that the organization lets members create Projects."
        : "."),
    noStatusField: (project) =>
      `Project #${project} has no single-select "Status" field. Create it on the web ` +
      "(Settings → Fields) and run init again.",
    repoNotFound: (repo) => `Repository ${repo} not found`,
    steps: { labels: "Labels", project: "Project", link: "Link", columns: "Columns", settings: "Settings" },
    refused: (repo) =>
      `${repo} is public: the agent only works on private repos and nothing was changed.\n` +
      "Make it private (Settings → General → Danger Zone) and run init again.",
    dryRun: " (dry run: nothing was changed)",
    projectConfigLine: (n) => `  In .github/agent-runner.yml: project: ${n}`,
    projectWorkflows: (list) => `  Enable on the web (Project → Workflows): ${list}.`,
    organization: (org, repo) => [
      `Repo owned by the organization ${org}:`,
      "  - AGENT_GH_TOKEN (classic): if the organization uses SAML SSO, authorize it (Settings → Tokens → Configure SSO).",
      `  - AGENT_SANDBOX_GH_TOKEN (fine-grained): Resource owner: ${org}. The organization may require an admin's approval.`,
      `  - The organization must allow self-hosted runners in the repo and the package's reusable workflows: agent-runner doctor ${repo} checks it.`,
    ],
    emptyRepo: "The repo is empty: the workflow files will go in a direct commit on GitHub (git pull to get it in your copy).",
    defaultBranch: (branch) => `Default branch: ${branch}. The workflow files will go in a PR.`,
    projectPending: "(created when applied)",
  },
  files: {
    composeNote: (file) =>
      `Found ${file}: if the tests run with Docker Compose, set sandbox.verify (e.g. \`docker compose run --rm test\`).`,
    dockerfileNote:
      "Found a Dockerfile: if verification uses that image, set sandbox.verify " +
      "(e.g. `docker build -t app . && docker run --rm app <tests>`).",
    prettierNote:
      "Found Prettier: the files init generates don't follow your format and `prettier --check` would fail " +
      "(don't format them: they must match their template). Add to .prettierignore:\n",
    conflict: (option, flag, key, configured, path) =>
      `${option} ${flag} doesn't match ${key} (${configured}) in ${path}, which init doesn't ` +
      `modify. Change it in that file (${key}) and run init again.`,
    questions: {
      allowlist: "Allowed users",
      base: "PR target branch",
      protectedBranches: "Protected branches",
      model: "Default model",
      setup: "sandbox.setup: command that installs the dependencies in the sandbox before the agent, on the base branch " +
        "(empty = none; leave it empty in an empty repo)",
      verify:
        "sandbox.verify: command the agent runs to check its work, like your CI " +
        "(empty = uses sandbox.image)",
      image:
        "sandbox.image: Docker image with the project's language, e.g. node:24-alpine " +
        "(empty = the agent picks an official image and says which in the PR; the sandbox has no languages)",
      language: "Repo language (en/es)",
    },
    unknownLanguage: (value, options) => `Unknown language "${value}". Options: ${options}`,
    unknownModel: (value, options) => `Unknown model "${value}". Options: ${options}`,
    configKept: "already exists; not modified",
    manualKept: "the repo's own MANUAL.md; not replaced",
    actions: { create: "create", update: "update", keep: "unchanged" },
    modes: { direct: "direct commit on GitHub (empty repo; git pull to get it in your copy)", pr: (branch) => `PR from ${branch}`, none: "nothing to write" },
    header: (how, dryRun) => `Files: ${how}${dryRun ? " (dry run)" : ""}`,
    workflowScope: (message) =>
      `${message}\nThe token can't write to .github/workflows/: init needs a token with the ` +
      "`workflow` scope (e.g. GH_TOKEN=$(gh auth token), if `gh auth status` shows it).",
    nothingToWrite: "No files to write",
    baseNotProtected: (base) => `Warning: the target branch ${base} is not in protectedBranches.`,
    noLanguage:
      "Warning: without sandbox.image or sandbox.verify, the sandbox has no Node, Python or other language: the " +
      "agent picks an official image for the project's language and says in the PR which one it used. To always use " +
      "the same one, set sandbox.image (e.g. node:24-alpine) in .github/agent-runner.yml. In an empty repo set only " +
      "sandbox.image: sandbox.setup runs before the agent on the base branch, so add it once the dependency file " +
      "exists (e.g. package.json).",
    baseMissing: (base, repo) =>
      `Warning: the branch ${base} doesn't exist in ${repo}. Create it before the first task or tasks will end up in Blocked.`,
  },
  scopes: {
    missing: (scopes, command, refresh) =>
      `The gh token lacks ${scopes}, which ${command} needs.\n` +
      `Add them with: ${refresh}\n` +
      "(If you use GH_TOKEN, create a token with those scopes.)",
  },
  runner: {
    releaseNoSha: (tag, arch) => `The actions/runner ${tag} release notes don't include the sha256 for ${arch}`,
    secretsHeader:
      "Missing secrets (gh asks for the value without showing it; never pass it as an argument). " +
      `How to create each token: https://github.com/${PACKAGE_REPO}#4-secrets`,
    secretHelp: {
      AGENT_GH_TOKEN: "Classic PAT for the orchestrator, with the repo and project scopes (it can be the same for every repo).",
      AGENT_SANDBOX_GH_TOKEN:
        "Fine-grained PAT for the agent, for this repo only: Contents and Pull requests set to Read and write, no Workflows, " +
        "with an expiration date. Create it at https://github.com/settings/personal-access-tokens/new",
    },
    installed: (repo) => `Runner: already installed in ~/.agent-runner/${repo}/runner.`,
    migrate: (from, repo) => `move the runner from ${from} to ~/.agent-runner/${repo}/runner`,
    install: (repo) => `install the runner in ~/.agent-runner/${repo}/runner`,
    runScript: (what) => `Runner: ${what}. Review the script and run it from your terminal:`,
    dryRun: (what) => `Runner: ${what} (--dry-run doesn't write the script).`,
    script: {
      header: (repo, migrateFrom) =>
        `# Generated by \`agent-runner init ${repo}\`. ` +
        (migrateFrom ? `Moves the repo's self-hosted runner from ${migrateFrom} to` : "Installs the repo's self-hosted runner in"),
      service: (repo) => `# ~/.agent-runner/${repo}/runner, as a launchd service (SessionCreate=false).`,
      fromTerminal: "# Run it from your terminal, not from a job: config.sh saves this terminal's PATH in .path.",
      unsupportedArch: "Unsupported architecture",
      pathComment: "# The runner uses this terminal's PATH: the workflow tools must be on it.",
      missingBin: (bin) => `${bin} is missing from this terminal's PATH.`,
      alreadyInstalled: (repo, dir) => `The runner for ${repo} is already installed in ${dir}.`,
      legacyComment: (dir) => [
        `# 0. Retire the previous runner (${dir}): with no job running, uninstall the service and`,
        "#    remove its registration on GitHub. Only if it's still configured (.runner), so the script can be rerun.",
        "#    The directory is left unused; delete it once you confirm everything works.",
      ],
      legacyBusy: (repo) => `The mac-agent runner of ${repo} is running a job (or couldn't be checked); wait for it to finish.`,
      binariesComment:
        "# 1. Binaries: one download per version, verified with its sha256, and a clone with cp -c (takes no space on APFS).",
      partialComment: "# A previous half-done install (no .runner) is discarded: cp -R would copy into it.",
      partial: (dir) => `Discarding the incomplete install in ${dir}.`,
      registerComment: "# 2. Registration: the token is requested on the spot (valid for 1 h) and goes through the environment, never as an argument.",
      serviceComment: "# 3. launchd service with the package template: SessionCreate=false gives access to the keychain (sbx).",
      sessionCreate: (service) => `SessionCreate is not false in ${service}.`,
      done: (repo, dir) => `Done: runner for ${repo} in ${dir}. Check everything with: agent-runner doctor ${repo}`,
    },
  },
};

export const initMessages = localized({ es, en });
