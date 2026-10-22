# agent-runner

Orquestador para un flujo de trabajo en el que las tareas se registran como Issues de un GitHub Project y un agente (Claude Code), ejecutado en un Docker Sandbox de la Mac, las implementa y entrega un Pull Request. El repo de prueba es [`edcilo/docker-sandbox-test`](https://github.com/edcilo/docker-sandbox-test), con el Project [Agent Workflow](https://github.com/users/edcilo/projects/1).

El diseño completo está en [`docs/agent-workflow/flujo-de-trabajo.md`](docs/agent-workflow/flujo-de-trabajo.md) y el avance por fases en [`docs/agent-workflow/`](docs/agent-workflow/).

## Cómo crear una tarea

Paso a paso, con un ejemplo, consejos y qué hacer si algo falla: [**MANUAL.md**](MANUAL.md).

1. Crea un issue con la plantilla **"Tarea para agente"**.
2. Revisa que la descripción esté completa (puedes previsualizarla con `agent-runner show --issue <n>`).
3. (Opcional) Elige el modelo con una etiqueta: `model:opus` (Claude Opus 5.5, por defecto) o `model:sonnet` (Claude Sonnet 5.5).
4. Agrega la etiqueta `agent:ready`. El agente implementa la tarea y abre un PR con `Closes #<n>`.
5. Revisa el PR y haz **Squash and merge**: el issue se cierra, la tarjeta pasa a *Done* y la rama se borra sola.
6. Al cerrarse el issue, *Agent close* quita sus etiquetas `agent:*` y borra la rama `agent/issue-<n>` si quedó sin un PR abierto.

Si algo falla, la tarjeta pasa a *Blocked* y el comentario del issue explica el **motivo**, **qué hacer** y enlaza la **rama** y el **PR** si el agente los alcanzó a dejar. Para reintentar, vuelve a poner `agent:ready`: el agente retoma la rama existente. Tras un **límite de uso** de Claude no hace falta: el mantenimiento reintenta solo cuando se reinicia el límite (hasta 3 veces).

**¿Cambió la tarea mientras el agente trabajaba?** Puedes editar el título o la descripción, o agregar un comentario con instrucciones, aunque el agente esté trabajando. Al terminar, el orquestador compara la tarea con la que recibió el agente y, si cambió, **la reencola sola**: comenta qué cambió y una segunda pasada actualiza **la misma rama y el mismo PR** sin rehacer lo que ya cumple. Excepción: tras un push del agente a `main` o un límite de uso de Claude no se reencola; el comentario avisa que los cambios quedan pendientes.

**Operación sin supervisión:** cada hora, *Agent maintenance* hace lo siguiente:
- elimina los sandboxes huérfanos y los logs y `TASK.md` de más de 30 días;
- recupera tareas atascadas en `agent:working`;
- vuelve a disparar las `agent:ready` cuyo job expiró en la cola de GitHub (más de 24 h, por ejemplo con la Mac apagada);
- reintenta tras un límite de uso de Claude;
- abre un issue **"Rotar tokens del agente"** cuando a un token le quedan 14 días o menos.

Para ver el estado de todo, usa `agent-runner status`.

### Ciclo de vida

| Etiqueta | Columna | Significado |
|---|---|---|
| — | Backlog | Tarea en redacción o revisión |
| `agent:ready` | Ready for agent | Lista para el agente (la pones tú, o el orquestador al reencolar) |
| `agent:working` | In progress | El agente está trabajando |
| `agent:review` | In review | Terminó; revisa el PR |
| `agent:failed` | Blocked | Falló, faltan secciones, la rama destino no existe, el PR quedó en borrador o se interrumpió; ver el comentario en el issue |
| `agent:changed` | — | (Opcional, manual) Fuerza el reencolado al terminar la ejecución actual. Los cambios en la tarea se detectan solos |

## Orquestador `agent-runner`

CLI en TypeScript que invoca el workflow reutilizable [`run.yml`](.github/workflows/run.yml) en el runner self-hosted del repo cuando un issue recibe `agent:ready`. Lee la tarea, cambia etiquetas, mueve la tarjeta, genera `TASK.md`, ejecuta el agente y comenta el resultado (con el resumen del agente y su consumo).

El agente **solo trabaja en repositorios privados**: antes de tomar la tarea, `run` consulta la visibilidad del repo y, si es público, la deja *Blocked* sin ejecutar al agente (código de salida 1). Si la consulta falla, termina con error sin tocar la tarea.

### Cómo trabaja el agente

1. Sincroniza una **copia espejo** del repositorio en `~/.agent-runner/<owner>/<repo>/repo` (HTTPS, idéntica a `origin/<rama destino>`). La rama destino es el campo **Rama destino** de la tarea o, si está vacío, `pullRequest.base`; si la tarea indica una rama que no existe, queda *Blocked* sin ejecutar al agente.
2. Toma un **lugar del límite global de agentes** (`AGENT_MAX_CONCURRENT`, 2 por defecto, compartido por todos los repos de la Mac). Si no hay, comenta "⏳ En espera de un lugar libre" y reintenta cada 15 s hasta `AGENT_SLOT_WAIT_MINUTES`; si se agota, la tarea falla con `busy` y el mantenimiento la reintenta sola. El lugar es un lock de `lockf` que retiene el kernel: se suelta al detener el sandbox y, si el proceso muere, se libera solo.
3. Prepara el **Docker Sandbox** del repositorio, `agent-<repo>`, en *clone mode* (`sbx create --clone`): el agente trabaja en un clon privado; la copia espejo se monta solo lectura. El sandbox **se reutiliza** entre tareas, y conserva lo ignorado por git (`node_modules`) y las imágenes de su Docker:
   - si ya existe, se **reinicia**: rama base idéntica a `origin`, sin cambios, ramas, hooks ni contenedores de la tarea anterior, y sin el historial ni la memoria de Claude;
   - se **recrea** si no tiene metadatos, pasa de `AGENT_SANDBOX_MAX_AGE_DAYS`, cambió `sandbox.template`, el reinicio falla o su disco pasa del 85 %.
4. Registra el **token del agente** solo para ese sandbox (`sbx secret set github --sandbox …`); el proxy de `sbx` lo inyecta y el agente no puede leerlo. La credencial de Claude (suscripción) también la inyecta `sbx`.
5. Ejecuta `sandbox.setup`, si está configurado (dependencias). Copia `TASK.md` a `/home/agent/task/` y ejecuta **Claude Code** sin interacción (`claude -p` con las reglas del agente, modelo, límite de turnos y timeout). La salida es `stream-json`: cada evento se guarda en el log **a medida que llega**.
6. El agente trabaja en `agent/issue-<n>`, verifica, hace commits como `agent-runner`, hace push y abre o actualiza el PR hacia la rama destino. En una reejecución en la que cambió la rama destino, rebasa su rama y cambia la base del PR (`gh pr edit --base`).
7. El orquestador busca el PR, comprueba que apunte a la rama destino, verifica que el agente **no haya escrito en la rama base ni en ninguna de `protectedBranches`** (capa 3: compara con el SHA que cada una tenía justo antes de ejecutar al agente), comenta el resultado, guarda el **log completo** y el **log de eventos** en `~/.agent-runner/<owner>/<repo>/logs/` y **libera el sandbox** siempre: elimina los contenedores, borra el token y lo detiene (`sbx stop`), conservando su disco.

### Tipos de fallo

| Tipo (`kind`) | Cuándo |
|---|---|
| `usage_limit` | Límite de uso de Claude Max (con la hora de reinicio). El mantenimiento lo reintenta solo |
| `busy` | La Mac tuvo `AGENT_MAX_CONCURRENT` agentes ocupados durante `AGENT_SLOT_WAIT_MINUTES`. El mantenimiento lo reintenta solo |
| `max_turns` · `prompt_too_long` | Límite de turnos o de contexto |
| `api_error` · `execution_error` | Error de la API de Claude o de la ejecución |
| `timeout` | El agente superó `agent.timeoutMinutes`. El comentario muestra el **último progreso** (su último mensaje y su última acción) |
| `invalid_output` · `no_pr` | Salida no interpretable o el agente terminó sin abrir un PR |
| `draft_pr` | El agente abrió el PR en borrador: la verificación no pasó |
| `wrong_base` | El PR apunta a otra rama que la rama destino de la tarea |
| `setup_failed` | `sandbox.setup` falló o superó 20 min; el agente no se ejecutó |
| `main_push` | ⚠️ El agente escribió directamente en la rama base o en una rama protegida (no se revierte nada automáticamente) |
| `interrupted` | El job se canceló o se agotó, o la Mac se reinició (lo marca `recover`, en el job o en el mantenimiento) |
| `agent_error` · `orchestrator_error` | Error al preparar el sandbox o del propio orquestador |

### Requisitos

- Node.js ≥ 24 (instalado con nvm) y npm.
- Docker Desktop con Docker Sandboxes (`sbx`) y la credencial de Claude configurada (`sbx secret ls` muestra `anthropic`).
- Dos tokens de GitHub (ver [Credenciales](docs/agent-workflow/flujo-de-trabajo.md#7-credenciales-y-seguridad)):
  - **orquestador** (`GH_TOKEN`): PAT clásico con `repo` y `project`;
  - **agente** (`AGENT_SANDBOX_GH_TOKEN`): PAT fine-grained solo para el repositorio de las tareas (Contents y Pull requests RW, sin Workflows).

### Instalación

En la Mac, con una versión fija desde este repo privado. El instalador (`scripts/install.sh`) clona el tag por SSH, compila, empaqueta con `npm pack` e instala el paquete en el bin global de npm (una copia, no un symlink):

```bash
f=$(mktemp) && gh api repos/edcilo/agent-runner/contents/scripts/install.sh -H 'Accept: application/vnd.github.raw' > "$f" && sh "$f" 0.2.0
```

Se descarga a un archivo antes de ejecutarlo: con `gh api … | sh`, una descarga fallida deja a `sh` sin nada que ejecutar y sale con 0 sin instalar. Si el script llega cortado, falla con "install.sh está incompleto".

Con una copia local del repo también sirve `scripts/install.sh 0.2.0`. Al terminar comprueba que `agent-runner --version` sea la versión pedida.

No se usa `npm i -g git+ssh://…#vX.Y.Z`: en una instalación global, npm prepara la dependencia git sin sus devDependencies y el script `prepare` falla (no encuentra `tsc`).

`agent-runner` queda en el bin global de npm de nvm, que está en el `PATH` del runner (`.path` en el directorio del runner, que `config.sh` copia de la terminal donde se registró).

**Versiones:**
- cada versión tiene un tag exacto (`v0.1.1`), que es el que se instala;
- un tag mayor móvil (`v0`) apunta a la última `v0.x.y`. Es el que usan los workflows reutilizables (`@v0`).

**Publicar una versión:**
1. sube `version` en `package.json`;
2. haz commit y crea el tag `vX.Y.Z`;
3. mueve el tag mayor: `git tag -f v0 && git push origin vX.Y.Z && git push -f origin v0`;
4. instala en la Mac con el instalador de arriba.

**Workflow y CLI se actualizan por separado:** al mover `v0`, los repos usan el workflow nuevo enseguida, pero la Mac sigue con el CLI instalado. Por eso el workflow pasa la versión mínima que necesita (`agent-runner --requires 0.2.0 run …`). Si el CLI es más viejo, falla con código 2 antes de hacer nada y muestra el comando para actualizarlo.

### Comandos

```bash
# Activa el flujo en un repo privado (idempotente). Necesita un token con `repo`, `project` y `workflow`: GH_TOKEN
# o, si no está definido, la sesión de `gh` (`gh auth token`). Rechaza repos públicos (código 1). --dry-run solo
# muestra qué haría.
#  1. GitHub: etiquetas agent:* y model:*, Project "Agent – <repo>" vinculado con las columnas de Status
#     (si .github/agent-runner.yml ya tiene `project: N`, usa ese), borrar la rama al mergear y Squash merge.
#  2. Archivos: .github/agent-runner.yml (si no existe; uno existente no se toca), los agent-*.yml que llaman
#     a los workflows reutilizables, el Issue Form, MANUAL.md y, si hay AGENTS.md sin CLAUDE.md, un CLAUDE.md
#     que lo importa. Van en un PR desde agent-runner/init, o en un commit directo si el repo está vacío.
#     Sin config, pregunta (si stdin es una terminal) los usuarios permitidos, la rama destino, las ramas
#     protegidas, el modelo y setup/verify/image, con valores sugeridos según el stack (package.json y su
#     lockfile, .nvmrc, go.mod, Cargo.toml; avisa si hay compose o Dockerfile, y si hay Prettier, qué archivos
#     generados faltan en .prettierignore). Vacío acepta la sugerencia
#     y `-` la quita. Con --yes, o con las opciones, no pregunta. El placeholder de "Rama destino" en el Issue
#     Form es la rama destino configurada.
#  3. Runner y secrets: escribe ~/.agent-runner/<owner>/<repo>/install-runner.sh (o migrate-runner.sh si
#     detecta el runner anterior del repo en ~/actions-runner) para que lo ejecutes desde tu terminal, y lista
#     los `gh secret set` que faltan. init no cambia la Mac ni maneja valores de tokens.
agent-runner init <owner/name> [--dry-run] [--yes] [--allowlist a,b] [--base <rama>] [--protected a,b]
                  [--model <id>] [--setup <cmd>] [--verify <cmd>] [--image <imagen>]

# Comprueba que un repo esté listo y dice qué falta y cómo arreglarlo (código 1 si algo falla). Mismo token
# que init (GH_TOKEN o la sesión de `gh`). Revisa: lo de init (en simulación), el config, la rama destino y
# que los archivos del flujo estén al día, los secrets, el acceso a los workflows de agent-runner y la versión que piden (@v0), el runner en la
# Mac (instalación, servicio cargado, SessionCreate=false y herramientas en su .path), el runner en GitHub
# (online, etiqueta agent) y la plantilla propia de sbx si se usa. Al final lanza agent-diagnose.yml con
# check_token (prueba el token del agente en un sandbox temporal del runner) y espera el resultado; no se
# lanza si hay problemas antes. --skip-sandbox la omite.
agent-runner doctor <owner/name> [--skip-sandbox]

# La prueba del token que lanza doctor (la ejecuta agent-diagnose.yml): sandbox temporal doctor-<repo> con el
# token del agente por el proxy de sbx, gh auth status, git ls-remote y git push --dry-run; luego lo borra.
# Necesita AGENT_REPO, GH_TOKEN y AGENT_SANDBOX_GH_TOKEN.
agent-runner sandbox check-token

# Solo lectura: resumen de la tarea y el TASK.md que recibiría el agente
agent-runner show --issue <n>

# Procesa un issue con agent:ready usando el agente real. --timeout-minutes reemplaza
# agent.timeoutMinutes del config (para diagnóstico)
agent-runner run --issue <n> [--sender <login>] [--timeout-minutes <m>]

# Igual, pero simulando el resultado del agente (sin sandbox ni Claude)
agent-runner run --issue <n> --simulate success|failure

# Issue cerrado: quita las etiquetas agent:* y borra la rama huérfana (lo usa close.yml)
agent-runner close --issue <n>

# PR del agente mergeado en cualquier rama: cierra su issue con "Mergeado en `<rama>`"
# (lo usa merged.yml). Idempotente: si el issue ya está cerrado, no hace nada
agent-runner merged --pr <n>

# Tras un job cancelado o agotado: elimina el sandbox y marca la tarea interrumpida (idempotente)
agent-runner recover --issue <n>

# Mantenimiento (lo usa maintenance.yml): limpieza, tareas atascadas o expiradas,
# reintentos por límite de uso y aviso de tokens por vencer. --dry-run solo muestra qué haría
agent-runner maintain [--dry-run]

# Estado: issues por etiqueta, sandboxes, lugares de agentes (quién ocupa cada uno), últimas ejecuciones,
# uso de Max y vencimiento de tokens
agent-runner status [--json]

# Sandbox reutilizable: lo elimina (la próxima tarea lo crea de nuevo). Se niega si hay una
# tarea en agent:working, salvo con --force
agent-runner sandbox reset [--repo owner/name] [--force]

# Sandboxes del agente con su repositorio y antigüedad (no necesita token)
agent-runner sandbox ls
```

Los mensajes de progreso van a stderr (`[agent-runner] …`) y el resultado (JSON) a stdout.

| Código de salida | Cuándo |
|---|---|
| `0` | Terminó bien (`succeeded`) o no había nada que hacer (`skipped`) |
| `1` | La tarea falló (`failed`), está incompleta (`invalid`) o el repo es público (`run`, `init`) |
| `2` | Error de configuración, de uso o inesperado |

### Configuración del repositorio (`.github/agent-runner.yml`)

Versionada con el código. El orquestador la lee **siempre desde la rama por defecto** (API), nunca desde la rama del agente. Las claves desconocidas son un error, para detectar errores de escritura.

| Clave | Obligatoria | Por defecto |
|---|---|---|
| `allowlist` | Sí | — (usuarios que pueden crear tareas y poner `agent:ready`) |
| `project` | Sí | — (número del Project del dueño del repositorio) |
| `pullRequest.base` | No | `main` (rama destino de los PR y base de la rama del agente; una tarea puede indicar otra con el campo **Rama destino**) |
| `protectedBranches` | No | `[pullRequest.base]` |
| `agent.model` | No | `claude-opus-5-5` (una etiqueta `model:*` del issue tiene prioridad) |
| `agent.timeoutMinutes` | No | `45` |
| `agent.protectedPaths` | No | `[".github/"]` (rutas que el agente no modifica salvo que la tarea lo pida; `.github/workflows/` nunca) |
| `sandbox.setup` | No | — (se ejecuta en el sandbox **antes de Claude**, tras crearlo o reiniciarlo, con 20 min de límite; si falla, la tarea falla con `setup_failed`. Usa un comando que reutilice lo instalado: `npm install`, no `npm ci`) |
| `sandbox.verify` | No | — (cómo verificar con el Docker del repositorio, p. ej. `docker compose run --rm test`; tiene prioridad sobre `image`) |
| `sandbox.image` | No | — (imagen oficial, p. ej. `node:22`, que el agente usa con `docker run --rm -v "$PWD":/work -w /work <imagen> <comando>` si el repo no tiene Docker) |
| `sandbox.template` | No | — (plantilla propia de `sbx`, solo como optimización) |

Sin `verify` ni `image`, el agente usa lo que ya hay en el sandbox. En ningún caso adivina el stack ni instala lenguajes por su cuenta: si no puede verificar, abre el PR en borrador.

### Configuración de la Mac (variables de entorno y `config.env`)

| Variable | Obligatoria | Por defecto |
|---|---|---|
| `GH_TOKEN` | Sí | — (`init` y `doctor` usan la sesión de `gh` si no está definido) |
| `AGENT_REPO` | Sí | — (`owner/name`; en los workflows, `github.repository`) |
| `AGENT_HOME` | No | `~/.agent-runner`. Por repositorio: `<owner>/<repo>/repo` (copia espejo), `work` (`TASK.md`) y `logs` (logs completos, permisos `0600`) |
| `AGENT_SANDBOX_GH_TOKEN` | Con el agente real | — |
| `AGENT_MAX_TURNS` | No | `150` |
| `AGENT_KEEP_SANDBOX` | No | `false` (`1` conserva el sandbox para depurar) |
| `AGENT_RETENTION_DAYS` | No | `30` (logs y `TASK.md` más viejos se borran en el mantenimiento) |
| `AGENT_SANDBOX_MAX_AGE_DAYS` | No | `7` (días tras los que el sandbox reutilizable se recrea) |
| `AGENT_READY_EXPIRY_HOURS` | No | `24` (acepta decimales; `agent:ready` más viejo se vuelve a disparar) |
| `AGENT_USAGE_LIMIT_MAX_RETRIES` | No | `3` (reintentos automáticos por issue tras un límite de uso, y aparte tras `busy`) |
| `AGENT_MAX_CONCURRENT` | No | `2` (agentes a la vez en la Mac, sumando todos los repos; lugares en `<AGENT_HOME>/slots/`) |
| `AGENT_SLOT_WAIT_MINUTES` | No | `30` (espera máxima por un lugar libre antes de fallar con `busy`) |
| `AGENT_TOKEN_EXPIRY_WARN_DAYS` | No | `14` (aviso de tokens por vencer) |

**Dónde se ponen:**
- `GH_TOKEN`, `AGENT_SANDBOX_GH_TOKEN` y `AGENT_REPO` las ponen los workflows (secrets y `github.repository`).
- Los ajustes de operación (`AGENT_MAX_CONCURRENT` y los demás `AGENT_*`, salvo `AGENT_HOME`) van en **`~/.agent-runner/config.env`** (`<AGENT_HOME>/config.env`), el archivo global de la Mac, una línea `KEY=VALUE` cada uno:
  ```bash
  # ~/.agent-runner/config.env
  AGENT_MAX_CONCURRENT=1
  ```
  Lo leen todos los runners en cada tarea, así que un cambio aplica desde la siguiente sin reiniciar nada. Solo admite esas claves: nunca tokens. Un valor inválido hace fallar al comando nombrando el archivo y la línea.
- Una variable de entorno gana sobre `config.env`, por ejemplo una línea en `~/.agent-runner/<owner>/<repo>/runner/.env` (requiere reiniciar ese runner con `./svc.sh stop && ./svc.sh start`). Sirve para una excepción de un repo, pero no para los ajustes globales (`AGENT_MAX_CONCURRENT`, `AGENT_SLOT_WAIT_MINUTES`): cada runner aplica su valor sobre los mismos lugares, y con valores distintos el límite deja de ser global. `doctor` muestra `config.env` y avisa si el `.env` del runner define alguno de esos ajustes.

Solo se lee `GH_TOKEN`, nunca `GITHUB_TOKEN`. Los errores de configuración nunca muestran el valor recibido. Sin `AGENT_SANDBOX_GH_TOKEN`, el agente real se niega a arrancar antes de tocar el issue.

Para probar localmente: `GH_TOKEN=$(gh auth token) AGENT_REPO=edcilo/docker-sandbox-test agent-runner show --issue 1`.

### Desarrollo

```bash
npm test            # vitest
npm run test:watch
npm run typecheck   # tsc --noEmit
npm run dev -- show --issue 1   # ejecuta src/cli.ts con tsx, sin compilar
npm link            # opcional: usa esta copia como `agent-runner` global (se deshace reinstalando el tag)
```

Estructura:

```
src/
  cli.ts                 # comandos y códigos de salida
  services.ts            # composición: arma octokit y los módulos desde la configuración
  config/config.ts       # variables de entorno, etiquetas y columnas
  config/models.ts       # etiquetas model:* → modelo
  github/
    task.ts              # parseo de las secciones del Issue Form
    issues.ts            # lectura del issue y sus comentarios
    labels.ts            # etiquetas agent:* (estados excluyentes y banderas)
    board.ts             # columnas del Project (GraphQL)
    comments.ts          # plantillas de comentarios
    pulls.ts             # busca el PR abierto de agent/issue-<n>
    branches.ts          # busca y borra la rama del agente
    main-guard.ts        # capa 3: commits del agente en las ramas protegidas
    meta.ts              # metadatos invisibles en los comentarios (reintentos)
    maintenance-gateway.ts # consultas del mantenimiento (issues por etiqueta, timeline)
    token-expiry.ts      # vencimiento de los tokens e issue "Rotar tokens"
  orchestrator/
    run.ts               # máquina de estados de una ejecución
    changes.ts           # detecta cambios en la tarea durante la ejecución
    close.ts             # limpieza al cerrar un issue
    recover.ts           # recuperación de una ejecución interrumpida
    maintain.ts          # mantenimiento periódico
    maintenance-actions.ts # reintentos del mantenimiento (comentario, tablero, etiqueta)
    usage-limit.ts       # cuándo reintentar tras un límite de uso
    status.ts            # salida de `status`
    task-file.ts         # genera TASK.md
    show.ts              # salida de `show`
    agent.ts             # interfaz del agente (+ agente simulado)
    workspace.ts         # escritura de TASK.md en disco
  sandbox/
    agent-runner.ts      # agente real: copia espejo → sandbox → Claude → PR → limpieza
    sbx.ts               # adaptador del CLI sbx
    mirror.ts            # copia espejo HTTPS del repositorio
    prompts.ts           # reglas del agente y comando de Claude Code
    claude-output.ts     # interpreta stream-json: resultado, consumo, uso de Max y progreso
    failures.ts          # clasificación de fallos y sugerencias
    run-log.ts           # log completo y log de eventos de cada ejecución
  system/command.ts      # ejecución de procesos (sin shell, timeout, stdin, salida incremental)
tests/                   # mismos nombres que src/, con dobles en memoria (sin red)
```

### Operación del runner

Cada repo tiene su runner `mac-agent` (etiqueta `agent`) en `~/.agent-runner/<owner>/<repo>/runner`, instalado con el script que genera `agent-runner init` (los binarios se descargan una vez por versión en `~/.agent-runner/runner-dist/` y se clonan con `cp -c`). El servicio de launchd se llama `actions.runner.<owner>-<repo>.mac-agent`.

| Acción | Comando (desde el directorio del runner) |
|---|---|
| Estado | `./svc.sh status` |
| Detener / arrancar | `./svc.sh stop` / `./svc.sh start` |
| Logs en vivo | `tail -f ~/Library/Logs/actions.runner.<owner>-<repo>.mac-agent/stdout.log` |

- **`SessionCreate = false`** en el plist (`cat .service` da su ruta): sin esto el runner no accede al llavero y `sbx` no encuentra la credencial de Claude. El script de `init` instala el servicio con la plantilla del paquete (`templates/runner/`), que ya lo trae en `false`, y lo comprueba. Si reinstalas el servicio a mano con `./svc.sh install`, usa la misma plantilla:
  ```bash
  GITHUB_ACTIONS_RUNNER_SERVICE_TEMPLATE="$PWD/.agent-runner.plist.template" ./svc.sh install
  plutil -extract SessionCreate raw "$(cat .service)"   # false
  ```
- Si cambias de versión de Node con nvm, repite la instalación (`scripts/install.sh X.Y.Z`) y actualiza la ruta del bin en `.path` del runner.
- El runner ejecuta el paquete instalado en el npm global, no una copia de trabajo: el código de una rama del agente nunca llega al runner sin una versión publicada.

### Workflows

Los workflows viven en este repo como **reutilizables** (`on: workflow_call`, en [`.github/workflows/`](.github/workflows/)). Cada repo tiene unos `agent-*.yml` cortos que declaran el trigger, el `if`, el `concurrency` y los `permissions`, y llaman al reutilizable con `@v0`. El job corre en el runner self-hosted del repo que llama.

| Reutilizable | Lo llama | Qué hace |
|---|---|---|
| `run.yml` | `agent-run.yml` (`issues: labeled`, `if` de `agent:ready`, `concurrency` por issue) | `run`, con un step `recover` si el job falla o se cancela. La lista permitida está en `.github/agent-runner.yml`: `run` comprueba el autor y el `sender` antes de cambiar nada. El job tiene 90 min: hasta 30 de espera de un lugar libre, el agente y la limpieza |
| `merged.yml` | `agent-merged.yml` (`pull_request: closed`, PR mergeado desde `agent/issue-*` del mismo repo) | `merged`: cierra el issue en cualquier rama destino. Usa `pull_request`, así que en un repo público un PR desde un fork lo dispararía en la Mac: solo repos privados |
| `close.yml` | `agent-close.yml` (`issues: closed`, con alguna etiqueta `agent:*`) | `close` |
| `maintenance.yml` | `agent-maintenance.yml` (cron cada hora, minuto 23, y a mano: `gh workflow run agent-maintenance.yml`, por defecto en `dry_run`; `-f dry_run=false` para aplicar) | `maintain`, y `status` en el resumen del run. Corre en el runner del repo, que ejecuta un job a la vez: mientras corre, ningún agente de ese repo está trabajando. GitHub puede tardar horas en activar el cron de un workflow nuevo |
| `diagnose.yml` | `agent-diagnose.yml` (a mano: `gh workflow run agent-diagnose.yml`, o `doctor`) | Entorno del runner, `sbx` y llavero (solo lectura); con `check_token`, la prueba del token del agente en un sandbox temporal |

Ejemplo de `agent-run.yml` en un repo:

```yaml
on:
  issues:
    types: [labeled]
permissions: {}
jobs:
  run:
    if: github.event.label.name == 'agent:ready'
    concurrency:
      group: agent-issue-${{ github.event.issue.number }}
      cancel-in-progress: false
    uses: edcilo/agent-runner/.github/workflows/run.yml@v0
    with:
      issue: ${{ github.event.issue.number }}
      sender: ${{ github.event.sender.login }}
    secrets:
      AGENT_GH_TOKEN: ${{ secrets.AGENT_GH_TOKEN }}
      AGENT_SANDBOX_GH_TOKEN: ${{ secrets.AGENT_SANDBOX_GH_TOKEN }}
```

- **Secrets explícitos**, no `secrets: inherit`: cada reutilizable recibe solo los tokens que usa (`diagnose.yml`, los dos y solo para `check_token`).
- **Acceso:** como este repo es privado, sus workflows solo se pueden llamar con el acceso a nivel usuario activado (*Settings → Actions → General → Access*, o `gh api -X PUT repos/edcilo/agent-runner/actions/permissions/access -f access_level=user`). Sin él, GitHub rechaza el evento sin crear un run y la tarea "no hace nada".
- **Versión mínima del CLI:** cada job declara `AGENT_RUNNER_REQUIRES` y llama a `agent-runner --requires "$AGENT_RUNNER_REQUIRES" …`. Si un cambio de los workflows necesita un CLI nuevo, sube ese valor en la misma versión. `tests/workflows.test.ts` comprueba que todas las llamadas lo pasen y que la versión no sea posterior a la de `package.json`.

`agent-sandbox-test.yml` (pruebas manuales del sandbox: `-f mode=github|claude|all|agent`) no es reutilizable y vive solo en `docker-sandbox-test`.

`run.yml` ejecuta el orquestador con `exec` para que la cancelación del job le llegue directamente.

