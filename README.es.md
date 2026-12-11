# agent-runner

[English](README.md)

Las tareas de un repositorio se registran como issues de un GitHub Project y un agente (Claude Code) las implementa en un Docker Sandbox de tu Mac y entrega un Pull Request:

1. Creas un issue con la plantilla **"Tarea para agente"** y le pones `agent:ready`.
2. GitHub Actions lanza el job en el **runner self-hosted** del repo, en tu Mac.
3. `agent-runner` (este paquete) prepara un sandbox aislado, ejecuta Claude Code con la tarea, comprueba el resultado y comenta en el issue.
4. Revisas el PR. Si faltan cambios, los comentas en el PR y le pones `agent:ready`: el agente los atiende sobre la misma rama. Si está bien, **Squash and merge**: el issue se cierra y la tarjeta pasa a *Done*.

Este README explica cómo **preparar la Mac** (una vez), **activar un repo** y **actualizar** el paquete, y sirve de referencia. Cómo escribir buenas tareas está en el manual que `init` copia a cada repo ([`templates/MANUAL.md`](templates/MANUAL.md); en inglés, [`templates/en/MANUAL.md`](templates/en/MANUAL.md)).

Más documentación (en inglés): [guía de configuración](docs/configuration.md), [modelo de seguridad](docs/security.md), [problemas frecuentes](docs/troubleshooting.md), [cómo contribuir](CONTRIBUTING.md), [política de seguridad](SECURITY.md) y [cambios por versión](CHANGELOG.md).

**Alcance:** macOS, Docker Sandboxes (`sbx`), Claude Code (con suscripción o API key) y repos **privados** de cuentas personales y organizaciones en github.com. No se soportan Linux ni Windows, repos públicos, GitHub Enterprise Server ni otros agentes.

**Solo repositorios privados:** el runner ejecuta código en tu Mac y GitHub recomienda runners self-hosted solo en repos privados. `init` y `run` se niegan a trabajar con un repo público.

**Workflows de un fork:** los repos usan los workflows reutilizables de `workflows.repo`, por defecto `edcilo/agent-runner`, que es público. Si usas un fork privado (`init --workflows owner/name`), GitHub solo deja llamarlo desde repos de la misma cuenta y con el acceso activado en el fork (*Settings → Actions → General → Access*); `doctor` lo comprueba.

## Preparar la Mac (una vez)

### Requisitos

- macOS con la sesión iniciada: el runner corre como servicio de tu usuario.
- [Node.js](https://nodejs.org) 24 o superior, instalado con [nvm](https://github.com/nvm-sh/nvm). Fija la versión exacta por defecto (`nvm alias default 24.24.0`, por ejemplo): cada runner sigue usando el Node de la terminal desde la que se instaló (ver [Cambiar de versión de Node](#cambiar-de-versión-de-node)).
- [GitHub CLI](https://cli.github.com) (`gh`) y `git`.
- [Docker Desktop](https://www.docker.com/products/docker-desktop/) **abierto**, con [Docker Sandboxes](https://docs.docker.com/ai/sandboxes/) (`sbx` en el `PATH`). `install-runner.sh` exige `docker` y `sbx`.
- Una suscripción de Claude (Max o Pro): el agente consume sus límites de uso.

### 1. GitHub CLI

```bash
gh auth login                          # cuenta dueña de los repos
gh auth refresh -s project,workflow    # init necesita repo, project y workflow
gh auth status                         # Token scopes: … project, repo, workflow
```

`init` y `doctor` usan esta sesión (`gh auth token`) si no defines `GH_TOKEN`. Antes de empezar, `init` revisa los scopes del token (`repo` y `read:project` con `--dry-run`; además `workflow` y `project` sin él) y, si falta alguno, dice qué `gh auth refresh` correr. Con un token fine-grained o de app no se pueden revisar.

### 2. Docker Sandboxes y la credencial de Claude

```bash
sbx login                              # sesión de Docker; si vence, sbx falla con "not signed in"
mkdir -p /tmp/claude-login && sbx run claude /tmp/claude-login
# dentro de Claude Code: /login (con tu suscripción), y luego sal con /exit
sbx secret ls                          # (global) service anthropic (oauth configured)
```

La credencial de Claude queda en el llavero de macOS como secret global `anthropic` y `sbx` la inyecta en cada sandbox: el agente no puede leerla. El sandbox de ese login ya no hace falta (`sbx rm` con su nombre, que muestra `sbx ls`). Este login también vence: si las tareas fallan con `api_error` y "this login reached its time limit", repite el `sbx run claude` y `/login`. Con una API key en lugar de la suscripción: `sbx secret set anthropic` ([documentación](https://docs.docker.com/ai/sandboxes/agents/claude-code/)).

### 3. Instalar `agent-runner`

Siempre una versión fija (la última está en [npm](https://www.npmjs.com/package/@edcilo/agent-runner)):

```bash
npm i -g @edcilo/agent-runner@X.Y.Z
agent-runner --version                 # X.Y.Z
agent-runner doctor                    # revisa la Mac: macOS, Node, gh y sus scopes, Docker, sbx, credencial de Claude
```

Queda en el bin global de npm de nvm. Detalles en [Instalación](#instalación).

### 4. Token de la orquestación (`AGENT_GH_TOKEN`)

Un PAT **clásico** que comparten todos los repos. Lo usa el orquestador en el runner para leer la tarea, cambiar etiquetas, mover la tarjeta y comentar:

1. Abre <https://github.com/settings/tokens/new> (*Settings → Developer settings → Personal access tokens → Tokens (classic)*).
2. **Note:** `agent-runner orquestador`. **Expiration:** 90 días, por ejemplo. Ponle siempre vencimiento: el mantenimiento abre un issue para rotarlo 14 días antes.
3. **Scopes:** `repo` completo y `project` completo. Nada más.
4. **Generate token** y guarda el valor en tu gestor de contraseñas: lo necesitas al activar cada repo y GitHub no lo vuelve a mostrar.
5. **Repos de una organización con SAML SSO:** en la lista de tokens, **Configure SSO** → autorízalo para la organización (ver [Repos de una organización](#repos-de-una-organización)).

El agente usa un segundo token, uno **fine-grained** por repo (`AGENT_SANDBOX_GH_TOKEN`). Lo creas al activar cada repo: ver [Secrets](#4-secrets).

### 5. (Opcional) Ajustes globales

Los valores por defecto sirven para empezar, por ejemplo hasta 2 agentes a la vez en la Mac. Para cambiarlos, `~/.agent-runner/config.env` (ver [Configuración de la Mac](#configuración-de-la-mac-variables-de-entorno-y-configenv)):

```bash
mkdir -p ~/.agent-runner && echo "AGENT_MAX_CONCURRENT=1" >> ~/.agent-runner/config.env
```

## Activar un repo

Requisito: el repo es **privado**. El Project se crea en la cuenta u organización dueña del repo.

### 1. `init`

Además de los usuarios permitidos y las ramas, `init` pregunta cómo ejecuta el agente tu código. El sandbox tiene Docker, pero **no trae Node, Python ni otros lenguajes**:

| Pregunta | Qué es | Ejemplo | Si queda vacía |
|---|---|---|---|
| `sandbox.setup` | Instala las dependencias antes de que empiece el agente, sobre la rama base | `docker run --rm -v "$PWD":/work -w /work node:24-alpine npm install` | No se instala nada |
| `sandbox.verify` | Cómo comprueba el agente su trabajo, como tu CI | `docker compose run --rm test` | El agente usa `sandbox.image` |
| `sandbox.image` | Imagen de Docker con el lenguaje de tu proyecto | `node:24-alpine`, `python:3.13` | El agente elige una imagen oficial del lenguaje y dice cuál en el PR |

`init` las sugiere a partir de tus archivos (`package.json`, `go.mod`…). **En un repo vacío o un proyecto nuevo no hay nada que detectar: define solo `sandbox.image`.** `sandbox.setup` corre sobre la rama base antes del agente, así que falla mientras ahí no exista el archivo de dependencias (`package.json`…); agrégalo cuando el proyecto esté mergeado. Sin `sandbox.image`, el agente elige una imagen oficial del lenguaje del proyecto y dice cuál en el PR, para que la fijes. Puedes cambiarlas después en `.github/agent-runner.yml`. Cómo elegirlas: [el entorno del sandbox](docs/configuration.md#the-sandbox-environment-setup-verify-and-image) (en inglés).

Un ejemplo completo para un proyecto Node, tal como queda en `.github/agent-runner.yml` (dale los mismos valores a `init`, o edítalos en su PR):

```yaml
sandbox:
  image: "node:24-alpine"
  # En un repo vacío, solo image: setup y verify cuando package.json esté en la rama base.
  setup: 'docker run --rm -v "$PWD":/work -w /work node:24-alpine npm install --no-audit --no-fund --no-save'
  verify: 'docker run --rm -v "$PWD":/work -w /work node:24-alpine sh -c "npm run lint && npm test"'
```

```bash
agent-runner init owner/repo --dry-run     # primero, para ver qué haría
agent-runner init owner/repo               # pregunta los valores; con --yes usa los sugeridos
```

`init` pregunta los usuarios permitidos (`allowlist`: solo ellos pueden crear tareas y poner `agent:ready`), la rama destino de los PR, las ramas protegidas, el modelo y el entorno del sandbox, con valores sugeridos. Es idempotente y hace todo lo que se puede automatizar:
- **GitHub:** etiquetas `agent:*` y `model:*`, el Project "Agent – <repo>" con sus columnas, borrar la rama al mergear y Squash merge.
- **Archivos**, en un PR desde `agent-runner/init` (o en un commit directo si el repo está vacío). Los dos quedan en GitHub: haz `git pull` después de mergear para tenerlos en tu copia local:
  - `.github/agent-runner.yml`: la configuración del repo (ver [Configuración del repositorio](#configuración-del-repositorio-githubagent-runneryml));
  - los workflows `agent-*.yml`, el Issue Form "Tarea para agente" y `MANUAL.md`;
  - un `CLAUDE.md` que importa `@AGENTS.md`, si el repo tiene `AGENTS.md` y no `CLAUDE.md`.
- **Entorno del sandbox:** sugiere `sandbox.setup` (dependencias) e `image` según el stack (`package.json` y su lockfile, `.nvmrc`, `go.mod`, `Cargo.toml`). Si hay Docker Compose o un `Dockerfile`, avisa que definas `sandbox.verify`.
- **Mac:** escribe `~/.agent-runner/<owner>/<repo>/install-runner.sh` y lista los secrets que faltan. No cambia la Mac ni maneja tokens.

**Define `sandbox.verify`** desde el primer `init` (con `--verify '<comando>'`, o respondiendo a la pregunta), o después editando `.github/agent-runner.yml` en el PR de `init`: es lo que el agente ejecuta para comprobar su trabajo antes de abrir el PR, normalmente las mismas comprobaciones que tu CI o tu pre-commit, dentro de Docker. Por ejemplo, para un proyecto Node:

```bash
agent-runner init owner/repo --verify 'docker run --rm -v "$PWD":/work -w /work node:24-alpine sh -c "npm run lint && npm test"'
```

### 2. Revisar y mergear el PR de `init`

Si el repo estaba vacío, `init` hizo un commit directo: revisa ese commit y sigue con el paso 3.

Revisa el config y, sobre todo, `sandbox.setup` y `sandbox.verify`. **Si el repo usa Prettier**, `init` avisa qué líneas agregar a `.prettierignore`: los archivos generados deben coincidir con su plantilla (no los formatees) y sin esas líneas `prettier --check` falla. Agrégalas en el mismo PR y mergea.

### 3. Instalar el runner

Desde **tu terminal** (no desde un agente ni con `!` en Claude Code), revisa el script y ejecútalo:

```bash
sh ~/.agent-runner/<owner>/<repo>/install-runner.sh
```

Registra el runner `mac-agent` en `~/.agent-runner/<owner>/<repo>/runner` y lo instala como servicio de launchd con `SessionCreate=false`, que es necesario para que `sbx` encuentre la credencial de Claude en el llavero.

### 4. Secrets

```bash
gh secret set AGENT_GH_TOKEN --repo owner/repo            # el PAT clásico del paso 4 de la Mac
gh secret set AGENT_SANDBOX_GH_TOKEN --repo owner/repo    # un PAT fine-grained nuevo, solo para este repo
```

`gh` pide el valor sin mostrarlo: nunca lo pases como argumento. Para `AGENT_SANDBOX_GH_TOKEN`, el token con el que trabaja el agente:

1. Abre <https://github.com/settings/personal-access-tokens/new> (*Fine-grained tokens*).
2. **Token name:** `agent-runner sandbox – <repo>`. **Resource owner:** tu cuenta, o la organización dueña del repo (ver [Repos de una organización](#repos-de-una-organización)). **Expiration:** de 30 a 90 días.
3. **Repository access:** *Only select repositories* → solo este repo.
4. **Repository permissions:** **Contents** y **Pull requests** en *Read and write* (Metadata queda en *Read-only*). **Workflows** y todo lo demás en *No access*.

Un token por repo: si uno se filtra, solo expone ese repo. Los commits del agente se firman con el nombre `agent-runner` y el correo noreply de la cuenta dueña de este token (`<id>+<login>@users.noreply.github.com`), así que GitHub los atribuye a esa cuenta.

### 5. Workflows del Project

La API de GitHub no permite configurarlos. En el Project (`init` muestra su URL) → **⋯** → **Workflows**, edita cada uno, guárdalo y déjalo en **On**:

| Workflow | Configuración |
|---|---|
| Item added to project | Filtro `is:issue` → Status **Backlog** |
| Item reopened | Filtro `is:issue` → Status **Backlog** |
| Item closed | Issues y pull requests → Status **Done** |
| Pull request merged | Status **Done** |
| Auto-close issue | Cierra el issue al pasar a **Done** (por defecto) |

Deja **apagados** *Auto-add to project* (el Issue Form ya agrega los issues) y *Pull request linked to issue* (el orquestador mueve la tarjeta a *In review*).

### 6. `doctor`

```bash
agent-runner doctor owner/repo
```

Revisa todo lo anterior salvo los workflows del Project (paso 5), que la API no expone: lo de `init`, el config y los archivos, los secrets, el acceso a los workflows, la política de Actions del repo y la versión del CLI, el runner en la Mac y en GitHub, `sbx`, y al final prueba el token del agente en un sandbox temporal del runner. Cada problema viene con cómo arreglarlo. Cuando diga **"Todo listo"**, el repo está activo.

### 7. Primera tarea

Crea un issue con la plantilla **"Tarea para agente"** (con un usuario de la `allowlist`) y ponle `agent:ready`. En segundos la tarjeta pasa a *In progress* y el issue recibe el comentario "🤖 Tarea tomada por el agente" con el enlace al run; al terminar, otro comentario trae el PR (*In review*) o el motivo del fallo (*Blocked*). Empieza con una tarea pequeña para comprobar el `setup` y el `verify` de punta a punta.

Si el repo está vacío o la tarea crea el proyecto (por ejemplo, "crea un sitio con Astro"), define solo `sandbox.image` (por ejemplo `node:24-alpine`). Sin ella, el agente elige una imagen oficial del lenguaje y dice cuál en el PR: fíjala en `sandbox.image` para que todas las tareas usen la misma. Cuando el `package.json` del proyecto esté mergeado en la rama base, agrega `sandbox.setup` y `sandbox.verify`.

### Repos de una organización

Los pasos son los mismos; `init` crea el Project en la organización y al final lista lo que esta puede pedir:

- **`AGENT_GH_TOKEN` (clásico):** si la organización usa SAML SSO, autorízalo para ella (*Settings → Developer settings → Tokens → Configure SSO*).
- **`AGENT_SANDBOX_GH_TOKEN` (fine-grained):** al crearlo, elige la organización como *Resource owner*. La organización puede exigir que un admin lo apruebe.
- **Project:** la organización debe dejar a sus miembros crear Projects. Si no, `init` falla con qué revisar; un admin puede crearlo y tú pones su número en `project`.
- **Políticas de Actions:** la organización debe permitir runners self-hosted en el repo y los workflows reutilizables de `workflows.repo` (patrón `owner/repo/.github/workflows/*@*` si solo permite algunos). `doctor` revisa la política del repo y que el runner esté registrado.

## Crear tareas

Paso a paso, con un ejemplo, consejos y qué hacer si algo falla: el `MANUAL.md` de cada repo ([plantilla](templates/MANUAL.md)).

1. Crea un issue con la plantilla **"Tarea para agente"**.
2. Revisa que la descripción esté completa (puedes previsualizarla con `agent-runner show --issue <n>`).
3. (Opcional) Elige el modelo con una etiqueta: `model:opus` (Claude Opus 5.5, por defecto) o `model:sonnet` (Claude Sonnet 5.5).
4. Agrega la etiqueta `agent:ready`. El agente implementa la tarea y abre un PR con `Closes #<n>`.
5. Revisa el PR. **¿Faltan cambios?** Déjalos como comentarios en el PR (de línea, al enviar la revisión o en la conversación) y ponle **`agent:ready` al PR** (ver [Revisión del PR](#revisión-del-pr)).
6. Cuando esté bien, haz **Squash and merge**: el issue se cierra, la tarjeta pasa a *Done* y la rama se borra sola.
7. Al cerrarse el issue, *Agent close* quita sus etiquetas `agent:*` y borra la rama `agent/issue-<n>` si quedó sin un PR abierto.

Si algo falla, la tarjeta pasa a *Blocked* y el comentario del issue explica el **motivo**, **qué hacer** y enlaza la **rama** y el **PR** si el agente los alcanzó a dejar. Para reintentar, vuelve a poner `agent:ready`: el agente retoma la rama existente. Tras un **límite de uso** de Claude no hace falta: el mantenimiento reintenta solo cuando se reinicia el límite (hasta 3 veces).

**¿Cambió la tarea mientras el agente trabajaba?** Puedes editar el título o la descripción, o agregar un comentario con instrucciones, aunque el agente esté trabajando. Al terminar, el orquestador compara la tarea con la que recibió el agente y, si cambió, **la reencola sola**: comenta qué cambió y una segunda pasada actualiza **la misma rama y el mismo PR** sin rehacer lo que ya cumple. Excepción: tras un push del agente a `main` o un límite de uso de Claude no se reencola; el comentario avisa que los cambios quedan pendientes.

**Varios repos:** cada repo procesa sus tareas de una en una (su runner ejecuta un job a la vez). Entre repos, como mucho `AGENT_MAX_CONCURRENT` agentes trabajan a la vez (2 por defecto); el resto comenta "⏳ En espera de un lugar libre" y empieza en cuanto se libera uno.

**Operación sin supervisión:** cada hora, *Agent maintenance* hace lo siguiente:
- detiene el sandbox del repo (o lo elimina si caducó) y borra los logs y `TASK.md` de más de 30 días;
- recupera tareas atascadas en `agent:working`;
- vuelve a disparar las `agent:ready` cuyo job expiró en la cola de GitHub (más de 24 h, por ejemplo con la Mac apagada);
- reintenta tras un límite de uso de Claude o una espera agotada (`busy`);
- abre un issue **"Rotar tokens del agente"** cuando a un token le quedan 14 días o menos;
- si la sesión de Docker de `sbx` caducó, abre el issue **"Iniciar sesión en Docker (`sbx login`)"** y termina en rojo (llega el correo de GitHub) con la anotación "Sesión de Docker caducada", sin dejar de hacer lo demás. Cuando `sbx` vuelve a responder, cierra el issue y reintenta las tareas que fallaron por eso.

Para ver el estado de todo, usa `agent-runner status`. Para ver qué hace el agente en una tarea, mientras trabaja o después, usa `agent-runner progress --issue <n> --repo owner/name --follow` en la Mac (no necesita token; `status` lo sugiere en cada lugar ocupado).

### Revisión del PR

Con la etiqueta `agent:ready` en un PR del agente (rama `agent/issue-<n>`), *Agent review* **no ejecuta al agente**: comprueba que quien la puso esté en la `allowlist`, que el PR esté abierto y sea del mismo repo, y que el issue esté abierto. Después quita la etiqueta del PR, comenta "🔁 Revisión recibida" y pone `agent:ready` en el **issue**, así que la tarea pasa por la ejecución normal (cola, límite de agentes y tablero).

En esa ejecución, el `TASK.md` del agente incluye una sección **"Revisión del PR"** con **todo el historial** de la revisión, solo de usuarios permitidos:
- los comentarios de línea agrupados por hilo, con archivo, línea y estado (`resuelto`, `pendiente`, `desactualizado`);
- el texto de cada revisión enviada;
- la conversación del PR.

No entran las revisiones **pendientes** (sin enviar) ni los comentarios del orquestador.

El agente atiende lo pendiente, no rehace los hilos resueltos y **no responde en los hilos**. En la descripción del PR explica qué atendió en esta pasada y qué no; al terminar, el orquestador comenta "✅ Revisión atendida" (o el fallo) en el PR, además del comentario habitual en el issue.

Qué tener en cuenta:
- **Resuelve** los hilos ya atendidos para que el agente no los vuelva a evaluar. Al enviar una revisión, GitHub puede marcar como resueltos todos sus hilos: reabre los que quieras que el agente atienda.
- *Request changes* no sirve: los PRs del agente salen a nombre del dueño de su token, y GitHub no permite pedir cambios en un PR propio.
- **Solo hay otra pasada si hay algo nuevo.** El comentario "✅ Revisión atendida" guarda (oculta) la fecha de lo último de la revisión que recibió el agente. Si pones la etiqueta y no hay ningún comentario publicado ni editado después de esa fecha, *Agent review* quita la etiqueta, comenta "ℹ️ Sin comentarios nuevos" en el PR y no lanza al agente. Las revisiones se fechan al **enviarlas**, no al redactarlas. Es lo habitual si pones la etiqueta mientras el agente trabaja en esa tarea: *Agent review* espera a que el runner quede libre (un job a la vez) y, si la pasada en curso ya vio tus comentarios, no repite.
- También funciona desde el issue: `agent:ready` en el issue reejecuta la tarea siempre (haya o no comentarios nuevos), y el agente igualmente recibe la revisión del PR abierto.

### Ciclo de vida

| Etiqueta | Columna | Significado |
|---|---|---|
| — | Backlog | Tarea en redacción o revisión |
| `agent:ready` | Ready for agent | Lista para el agente (la pones tú, o el orquestador al reencolar o al recibir una revisión del PR). En un PR del agente, pide que atienda la revisión |
| `agent:working` | In progress | El agente está trabajando |
| `agent:review` | In review | Terminó; revisa el PR |
| `agent:failed` | Blocked | Falló, faltan secciones, la rama destino no existe, el PR quedó en borrador o se interrumpió; ver el comentario en el issue |
| `agent:changed` | — | (Opcional, manual) Fuerza el reencolado al terminar la ejecución actual. Los cambios en la tarea se detectan solos |

## Actualizar

1. Instala la versión nueva (los runners deben estar libres; `agent-runner status` lo muestra):
   ```bash
   npm i -g @edcilo/agent-runner@X.Y.Z
   ```
   Los runners usan el CLI nuevo desde la siguiente tarea, sin reiniciarlos.
2. Corre `agent-runner doctor owner/repo` en cada repo. Si dice que los archivos del flujo están desactualizados (plantillas nuevas), vuelve a correr `agent-runner init owner/repo`: abre un PR solo con lo que cambió. Tu `.github/agent-runner.yml` no se toca.

Los workflows reutilizables (`@v1`) se actualizan solos al publicarse una versión. Si necesitan un CLI más nuevo que el instalado, el job falla con código 2 y muestra el comando para actualizar (ver [Versiones](#versiones)).

**Rotar un token:** crea el nuevo con los mismos permisos y vuelve a ejecutar el `gh secret set` correspondiente en cada repo que lo use. `doctor` y el mantenimiento muestran cuándo vence cada uno.

### Cambiar de versión de Node

Cada runner ejecuta el `node` y el `agent-runner` de la terminal desde la que se instaló (su archivo `.path`). Después de instalar otra versión de Node, pasa los runners a ella:

```bash
nvm install 24.24.0 && nvm alias default 24.24.0    # la versión exacta
# abre una terminal nueva, para que el PATH tenga la versión nueva
npm i -g @edcilo/agent-runner@X.Y.Z                  # el CLI, instalado en ese Node
agent-runner runner repath                          # todos los runners: el PATH de esta terminal, servicio reiniciado
agent-runner doctor                                 # "Node de los runners": igual que esta terminal
```

`runner repath` no toca los runners que ya están al día, guarda el archivo anterior en `.path.previous` y omite un runner con un job en curso (vuelve a ejecutarlo después, o usa `--wait`). Ejecútalo como `agent-runner`, no con `npx`: se niega si el `node` o el `agent-runner` del `PATH` no son los que lo ejecutan, o si el `PATH` tiene los directorios que agrega npm. Mientras tanto, `doctor` avisa de un runner con otro Node, y falla si su Node es menor que 24.

## Referencia

### Cómo trabaja el agente

1. Sincroniza una **copia espejo** del repositorio en `~/.agent-runner/<owner>/<repo>/repo` (HTTPS, idéntica a `origin/<rama destino>`). La rama destino es el campo **Rama destino** de la tarea o, si está vacío, `pullRequest.base`; si la tarea indica una rama que no existe, queda *Blocked* sin ejecutar al agente.
2. Toma un **lugar del límite global de agentes** (`AGENT_MAX_CONCURRENT`, 2 por defecto, compartido por todos los repos de la Mac; se cambia en `~/.agent-runner/config.env`). Si no hay, comenta "⏳ En espera de un lugar libre" y reintenta cada 15 s hasta `AGENT_SLOT_WAIT_MINUTES`; si se agota, la tarea falla con `busy` y el mantenimiento la reintenta sola. El lugar es un lock de `lockf` que retiene el kernel: se suelta al detener el sandbox y, si el proceso muere, se libera solo.
3. Prepara el **Docker Sandbox** del repositorio, `agent-<repo>`, en *clone mode* (`sbx create --clone`): el agente trabaja en un clon privado; la copia espejo se monta solo lectura. El sandbox **se reutiliza** entre tareas, y conserva lo ignorado por git (`node_modules`) y las imágenes de su Docker:
   - si ya existe, se **reinicia**: rama base idéntica a `origin`, sin cambios, ramas, hooks ni contenedores de la tarea anterior, y sin el historial ni la memoria de Claude;
   - se **recrea** si no tiene metadatos, pasa de `AGENT_SANDBOX_MAX_AGE_DAYS`, cambió `sandbox.template`, se creó con MCP dinámico (antes de la 1.1.0), el reinicio falla o su disco pasa del 85 %.
4. Registra el **token del agente** solo para ese sandbox (`sbx secret set github --sandbox …`); el proxy de `sbx` lo inyecta y el agente no puede leerlo. La credencial de Claude (suscripción) también la inyecta `sbx`. Aplica las reglas de red del repo (`sandbox.network`) y carga sus servidores MCP (`sandbox.mcp`) en el sandbox; si algo de eso falla, la tarea falla con `setup_failed` antes de ejecutar al agente.
5. Ejecuta `sandbox.setup`, si está configurado (dependencias). Copia `TASK.md` a `/home/agent/task/` y ejecuta **Claude Code** sin interacción (`claude -p` con las reglas del agente, modelo, límite de turnos y timeout). La salida es `stream-json`: cada evento se guarda en el log **a medida que llega**.
6. El agente trabaja en `agent/issue-<n>`, verifica, hace commits como `agent-runner`, hace push y abre o actualiza el PR hacia la rama destino. Actualiza un PR existente con `gh api` (en el sandbox, `gh pr edit` falla por un error de GitHub sobre Projects classic). En una reejecución en la que cambió la rama destino, rebasa su rama y cambia la base del PR. Si el PR tiene revisión, la atiende según la sección "Revisión del PR" de `TASK.md`.
7. El orquestador busca el PR, comprueba que apunte a la rama destino, verifica que el agente **no haya escrito en la rama base ni en ninguna de `protectedBranches`** (capa 3: compara con el SHA que cada una tenía justo antes de ejecutar al agente), comenta el resultado, guarda el **log completo** y el **log de eventos** en `~/.agent-runner/<owner>/<repo>/logs/` y **libera el sandbox** siempre: elimina los contenedores, borra el token y lo detiene (`sbx stop`), conservando su disco.

### Tipos de fallo

| Tipo (`kind`) | Cuándo |
|---|---|
| `usage_limit` | Límite de uso de Claude Max (con la hora de reinicio). El mantenimiento lo reintenta solo |
| `busy` | La Mac tuvo `AGENT_MAX_CONCURRENT` agentes ocupados durante `AGENT_SLOT_WAIT_MINUTES`. El mantenimiento lo reintenta solo |
| `docker_login` | `sbx` no tiene sesión de Docker (`not signed in to Docker`): ejecuta `sbx login` en la Mac. El mantenimiento reintenta la tarea sola cuando `sbx` vuelve a responder |
| `max_turns` · `prompt_too_long` | Límite de turnos o de contexto |
| `api_error` · `execution_error` | Error de la API de Claude o de la ejecución. Con "this login reached its time limit", venció el login de Claude de `sbx`: renuévalo (ver [Docker Sandboxes y la credencial de Claude](#2-docker-sandboxes-y-la-credencial-de-claude)) y vuelve a poner `agent:ready` |
| `timeout` | El agente superó `agent.timeoutMinutes`. El comentario muestra el **último progreso** (su último mensaje y su última acción) |
| `invalid_output` · `no_pr` | Salida no interpretable o el agente terminó sin abrir un PR |
| `draft_pr` | El agente abrió el PR en borrador: la verificación no pasó |
| `wrong_base` | El PR apunta a otra rama que la rama destino de la tarea |
| `setup_failed` | `sandbox.setup` falló o superó 20 min; el agente no se ejecutó |
| `main_push` | ⚠️ El agente escribió directamente en la rama base o en una rama protegida (no se revierte nada automáticamente) |
| `interrupted` | El job se canceló o se agotó, o la Mac se reinició (lo marca `recover`, en el job o en el mantenimiento) |
| `agent_error` · `orchestrator_error` | Error al preparar el sandbox o del propio orquestador |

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
# --workflows owner/name: repo de los workflows reutilizables (por defecto edcilo/agent-runner; para un fork).
# Se guarda en workflows.repo del config; con un config existente, se cambia en ese archivo.
agent-runner init <owner/name> [--dry-run] [--yes] [--allowlist a,b] [--base <rama>] [--protected a,b]
                  [--model <id>] [--setup <cmd>] [--verify <cmd>] [--image <imagen>] [--workflows <owner/name>]
                  [--language <en|es>]

# Sin repo: revisa la Mac (macOS, Node 24+, sesión de gh y sus scopes, Docker Desktop, sbx diagnose, credencial
# de Claude en sbx, que la carpeta de skills de sbx esté vacía, config.env, los repos con runner y el Node que
# usa cada runner).
agent-runner doctor

# Comprueba que un repo esté listo y dice qué falta y cómo arreglarlo (código 1 si algo falla). Mismo token
# que init (GH_TOKEN o la sesión de `gh`). Revisa: los scopes del token, lo de init (en simulación), el config, la rama destino y
# que los archivos del flujo estén al día, .claude/ en agent.protectedPaths, las skills del repo, los secrets, el
# acceso a los workflows de agent-runner y la versión que piden, el runner en la Mac (instalación, servicio
# cargado, SessionCreate=false, herramientas en su .path, y su node y agent-runner comparados con esta
# terminal), el runner en GitHub (online, etiqueta agent), la plantilla propia de sbx si se usa, las reglas de
# red del sandbox contra sandbox.network, y los servidores de sandbox.mcp. Al final lanza agent-diagnose.yml con
# check_token (prueba el token del agente en un sandbox temporal del runner) y espera el resultado; no se
# lanza si hay problemas antes. --skip-sandbox la omite.
agent-runner doctor [<owner/name>] [--skip-sandbox]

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

# agent:ready en un PR del agente (lo usa review.yml): valida y releva la petición al issue de la
# tarea (agent:ready, o agent:changed si el agente está trabajando). No ejecuta al agente, y si la
# última pasada ya atendió toda la revisión, solo lo comenta en el PR (no-new-feedback)
agent-runner review --pr <n> --sender <login>

# Tras un job cancelado o agotado: elimina el sandbox y marca la tarea interrumpida (idempotente)
agent-runner recover --issue <n>

# Mantenimiento (lo usa maintenance.yml): limpieza, tareas atascadas o expiradas,
# reintentos automáticos, aviso de tokens por vencer y de la sesión de Docker caducada
# (termina con 1 si `sbx` no tiene sesión). --dry-run solo muestra qué haría
agent-runner maintain [--dry-run]

# Estado: issues por etiqueta, sandboxes, lugares de agentes (quién ocupa cada uno), últimas ejecuciones,
# uso de Max y vencimiento de tokens
agent-runner status [--json]

# Progreso de la ejecución más reciente de un issue en esta Mac (no necesita token; lee los logs
# locales): estado (preparando, en curso, terminada o interrumpida), tiempo, turnos, tokens, costo
# al terminar, PR y una línea por mensaje (💬) o acción (🔧) del agente, con ✗ si falló. Por
# defecto las últimas 20 líneas; --follow sigue mostrando lo nuevo hasta que termina (Ctrl+C sale
# sin afectar a la tarea); --json no se combina con --follow. Sale con 1 si no hay ejecuciones.
# Una tarea que falla o se cancela durante la preparación (copia espejo o sandbox) no deja log:
# sin --follow se ve la ejecución anterior (o ninguna); --follow avisa que dejó su lugar sin que
# el agente empezara. El motivo está en el comentario del issue
agent-runner progress --issue <n> [--repo owner/name] [--all] [--follow | --json]

# Sandbox reutilizable: lo elimina (la próxima tarea lo crea de nuevo). Se niega si hay una
# tarea en agent:working, salvo con --force
agent-runner sandbox reset [--repo owner/name] [--force]

# Sandboxes del agente con su repositorio y antigüedad (no necesita token)
agent-runner sandbox ls

# Tras cambiar de versión de Node (ejecútalo con el Node nuevo, con agent-runner instalado en él): escribe
# el PATH de esta terminal en el .path de cada runner y reinicia su servicio. Omite los runners con un job
# en curso, salvo con --wait
agent-runner runner repath [--repo owner/name] [--wait]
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
| `agent.protectedPaths` | No | `[".github/", ".claude/"]` (rutas que el agente no modifica salvo que la tarea lo pida; `.github/workflows/` nunca) |
| `sandbox.setup` | No | — (se ejecuta en el sandbox **antes de Claude**, sobre la rama base, tras crearlo o reiniciarlo, con 20 min de límite; si falla, la tarea falla con `setup_failed`. Usa un comando que reutilice lo instalado: `npm install`, no `npm ci`) |
| `sandbox.verify` | No | — (cómo verificar con el Docker del repositorio, p. ej. `docker compose run --rm test`; tiene prioridad sobre `image`) |
| `sandbox.image` | No | — (imagen oficial, p. ej. `node:22`, que el agente usa con `docker run --rm -v "$PWD":/work -w /work <imagen> <comando>` si el repo no tiene Docker) |
| `sandbox.template` | No | — (plantilla propia de `sbx`, solo como optimización) |
| `sandbox.network` | No | — (hosts a los que el sandbox puede llegar además de la política global de `sbx`, p. ej. `["docs.example.com", "*.example.org:8443"]`; se aplican en cada tarea, así que sobreviven a que el sandbox se recree. `[]` los quita) |
| `sandbox.mcp` | No | — (servidores MCP remotos registrados en la Mac con `sbx mcp add`, p. ej. `["context7"]`, que el agente puede usar; los locales se rechazan) |
| `workflows.repo` | No | `edcilo/agent-runner` (repo `owner/name` de los workflows reutilizables que llaman los `agent-*.yml`, p. ej. un fork; `init --workflows` lo escribe y `doctor` compara los archivos con él) |
| `language` | No | `es` si falta la clave (configs anteriores a la i18n); `init` la escribe siempre y pregunta con `en` por defecto. Idioma de lo que ve el repo: Issue Form, comentarios, `MANUAL.md`, descripción del PR |

Sin `verify` ni `image`, el agente ejecuta el código con la imagen oficial del lenguaje del proyecto (`docker run`) y dice en el PR cuál usó, para que la fijes en `sandbox.image`. En ningún caso instala lenguajes dentro del sandbox: si no puede verificar, abre el PR en borrador.

`sandbox.network` y `sandbox.mcp` necesitan agent-runner 1.1.0 o posterior en la Mac: las versiones anteriores rechazan las claves desconocidas, y todas las tareas fallan con un error de configuración. El agente también usa las **skills** propias del repo (`.claude/skills/<nombre>/SKILL.md`), sin configurar nada. Cómo elegir todo esto: [guía de configuración](docs/configuration.md) (en inglés).

### Configuración de la Mac (variables de entorno y `config.env`)

| Variable | Obligatoria | Por defecto |
|---|---|---|
| `GH_TOKEN` | Sí | — (`init` y `doctor` usan la sesión de `gh` si no está definido) |
| `AGENT_LANG` | No | Idioma del CLI en la Mac (`en` o `es`); sin él, el del sistema (`LANG`, `LC_ALL`), y si no hay traducción, `en` |
| `AGENT_REPO` | Sí | — (`owner/name`; en los workflows, `github.repository`) |
| `AGENT_HOME` | No | `~/.agent-runner`. Por repositorio: `<owner>/<repo>/repo` (copia espejo), `work` (`TASK.md`) y `logs` (logs completos, permisos `0600`) |
| `AGENT_SANDBOX_GH_TOKEN` | Con el agente real | — |
| `AGENT_MAX_TURNS` | No | `150` |
| `AGENT_KEEP_SANDBOX` | No | `false` (`1` conserva el sandbox para depurar) |
| `AGENT_RETENTION_DAYS` | No | `30` (logs y `TASK.md` más viejos se borran en el mantenimiento) |
| `AGENT_SANDBOX_MAX_AGE_DAYS` | No | `7` (días tras los que el sandbox reutilizable se recrea) |
| `AGENT_READY_EXPIRY_HOURS` | No | `24` (acepta decimales; `agent:ready` más viejo se vuelve a disparar) |
| `AGENT_USAGE_LIMIT_MAX_RETRIES` | No | `3` (reintentos automáticos por issue tras un límite de uso, y aparte tras `busy` y tras `docker_login`) |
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

Para probar localmente: `GH_TOKEN=$(gh auth token) AGENT_REPO=owner/repo agent-runner show --issue 1`.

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
- Si cambias de versión de Node con nvm, ver [Cambiar de versión de Node](#cambiar-de-versión-de-node).
- El runner ejecuta el paquete instalado en el npm global, no una copia de trabajo: el código de una rama del agente nunca llega al runner sin una versión publicada.

### Workflows

Los workflows viven en este repo como **reutilizables** (`on: workflow_call`, en [`.github/workflows/`](.github/workflows/)). Cada repo tiene unos `agent-*.yml` cortos que declaran el trigger, el `if`, el `concurrency` y los `permissions`, y llaman al reutilizable del repo de workflows (`workflows.repo`, por defecto este) con el tag mayor de la versión del CLI (`@v1`). El job corre en el runner self-hosted del repo que llama.

| Reutilizable | Lo llama | Qué hace |
|---|---|---|
| `run.yml` | `agent-run.yml` (`issues: labeled`, `if` de `agent:ready`, `concurrency` por issue) | `run`, con un step `recover` si el job falla o se cancela. La lista permitida está en `.github/agent-runner.yml`: `run` comprueba el autor y el `sender` antes de cambiar nada. El job tiene 90 min: hasta 30 de espera de un lugar libre, el agente y la limpieza |
| `merged.yml` | `agent-merged.yml` (`pull_request: closed`, PR mergeado desde `agent/issue-*` del mismo repo) | `merged`: cierra el issue en cualquier rama destino. Usa `pull_request`, así que en un repo público un PR desde un fork lo dispararía en la Mac: solo repos privados |
| `review.yml` | `agent-review.yml` (`pull_request: labeled`, `if` de `agent:ready` en un PR desde `agent/issue-*` del mismo repo, `concurrency` por PR) | `review`: releva la revisión del PR al issue de la tarea (ver [Revisión del PR](#revisión-del-pr)). Usa `pull_request`, así que solo repos privados, igual que `merged.yml` |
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
    uses: edcilo/agent-runner/.github/workflows/run.yml@v1
    with:
      issue: ${{ github.event.issue.number }}
      sender: ${{ github.event.sender.login }}
    secrets:
      AGENT_GH_TOKEN: ${{ secrets.AGENT_GH_TOKEN }}
      AGENT_SANDBOX_GH_TOKEN: ${{ secrets.AGENT_SANDBOX_GH_TOKEN }}
```

- **Secrets explícitos**, no `secrets: inherit`: cada reutilizable recibe solo los tokens que usa (`diagnose.yml`, los dos y solo para `check_token`).
- **Versión mínima del CLI:** cada job declara `AGENT_RUNNER_REQUIRES` y llama a `agent-runner --requires "$AGENT_RUNNER_REQUIRES" …`. Si un cambio de los workflows necesita un CLI nuevo, sube ese valor en la misma versión. `tests/workflows.test.ts` comprueba que todas las llamadas lo pasen y que la versión no sea posterior a la de `package.json`.

`run.yml` ejecuta el orquestador con `exec` para que la cancelación del job le llegue directamente.

### Instalación

En la Mac, con una versión fija desde npm. El paquete publicado ya viene compilado (`dist/`), así que la instalación no compila nada:

```bash
npm i -g @edcilo/agent-runner@X.Y.Z
```

`agent-runner` queda en el bin global de npm de nvm, que está en el `PATH` del runner (`.path` en el directorio del runner, que `config.sh` copia de la terminal donde se registró).

## Mantenimiento del paquete

### Versiones

- cada versión tiene un tag exacto (`v1.0.0`) y se publica en npm con esa versión;
- un tag mayor móvil (`v1`) apunta a la última `v1.x.y`. Es el que usan los workflows reutilizables (`@v1`). `v0` se quedó en la última 0.x.

**Publicar una versión** (workflow `release.yml`, en runners de GitHub):
1. sube `version` en `package.json` y `package-lock.json` (`npm version X.Y.Z --no-git-tag-version`);
2. comprueba con `npm test` y `npm run typecheck`, haz commit (`chore: release X.Y.Z`) y súbelo a `main`;
3. crea y sube el tag: `git tag vX.Y.Z && git push origin vX.Y.Z`;
4. *Release* comprueba que el tag coincida con `package.json` y esté en `main`, y corre los tests;
5. aprueba la publicación en Actions (environment `npm`): se publica en npm con trusted publishing (sin token) y provenance, y se mueve el tag mayor (`v1`) si es la versión más nueva de esa serie;
6. con los runners libres (`agent-runner status`), instala en la Mac con `npm i -g @edcilo/agent-runner@X.Y.Z`;
7. si cambiaron las plantillas (`templates/`), corre `agent-runner init` en cada repo (ver [Actualizar](#actualizar)).

**Workflow y CLI se actualizan por separado:** al mover `v1`, los repos usan el workflow nuevo enseguida, pero la Mac sigue con el CLI instalado. Por eso el workflow pasa la versión mínima que necesita (`agent-runner --requires 0.2.0 run …`). Si el CLI es más viejo, falla con código 2 antes de hacer nada y muestra el comando para actualizarlo.

### Desarrollo

```bash
npm test            # vitest
npm run test:watch
npm run typecheck   # tsc --noEmit
npm run dev -- show --issue 1   # ejecuta src/cli.ts con tsx, sin compilar
npm run build && npm link   # opcional: usa esta copia como `agent-runner` global (se deshace con npm i -g @edcilo/agent-runner@X.Y.Z)
```

La estructura del código, cómo trabajar (TDD, los dos idiomas) y cómo proponer cambios están en [CONTRIBUTING.md](CONTRIBUTING.md).
