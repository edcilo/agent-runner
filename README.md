# docker-sandbox-test

Repositorio de prueba para un flujo de trabajo en el que las tareas se registran como Issues en el GitHub Project [Agent Workflow](https://github.com/users/edcilo/projects/1) y un agente (Claude Code), ejecutado en un Docker Sandbox local, las implementa y entrega un Pull Request.

El diseño completo está en [`docs/agent-workflow/flujo-de-trabajo.md`](docs/agent-workflow/flujo-de-trabajo.md) y el avance por fases en [`docs/agent-workflow/`](docs/agent-workflow/).

## Cómo crear una tarea

1. Crea un issue con la plantilla **"Tarea para agente"**.
2. Revisa que la descripción esté completa (puedes previsualizarla con `agent-runner show --issue <n>`).
3. Agrega la etiqueta `agent:ready` para que el agente la tome.

### Ciclo de vida

| Etiqueta | Columna | Significado |
|---|---|---|
| — | Backlog | Tarea en redacción o revisión |
| `agent:ready` | Ready for agent | Lista para el agente (la pones tú, o el orquestador al reencolar) |
| `agent:working` | In progress | El agente está trabajando |
| `agent:review` | In review | Terminó; revisa el PR |
| `agent:failed` | Blocked | Falló o faltan secciones; ver el comentario en el issue |
| `agent:changed` | — | El issue se editó durante la ejecución; se reencola al terminar |

## Orquestador `agent-runner`

CLI en TypeScript que invoca el workflow [`agent-run.yml`](.github/workflows/agent-run.yml) en el self-hosted runner `mac-agent` cuando un issue recibe `agent:ready`. Lee la tarea, cambia etiquetas, mueve la tarjeta, genera `TASK.md`, ejecuta el agente y comenta el resultado.

> **Fase 1:** el agente está simulado (`--simulate success|failure`). El sandbox con Claude Code llega en la Fase 2.

### Requisitos

- Node.js ≥ 24 (instalado con nvm) y npm.
- Un token de GitHub con scopes `repo` y `project` (ver [Credenciales](docs/agent-workflow/flujo-de-trabajo.md#7-credenciales-y-seguridad)).

### Instalación

```bash
npm install
npm run build
npm link          # deja `agent-runner` en el bin global de npm (incluido en el PATH del runner)
```

Tras cambiar el código basta `npm run build`; el link apunta a este directorio.

### Comandos

```bash
# Solo lectura: resumen de la tarea y el TASK.md que recibiría el agente
agent-runner show --issue <n>

# Procesa un issue con agent:ready
agent-runner run --issue <n> --simulate success|failure [--sender <login>]
```

Los mensajes de progreso van a stderr (`[agent-runner] …`) y el resultado (JSON) a stdout.

| Código de salida | Cuándo |
|---|---|
| `0` | Terminó bien (`succeeded`) o no había nada que hacer (`skipped`) |
| `1` | La tarea falló (`failed`) o está incompleta (`invalid`) |
| `2` | Error de configuración, de uso o inesperado |

### Configuración (variables de entorno)

| Variable | Obligatoria | Por defecto |
|---|---|---|
| `GH_TOKEN` | Sí | — |
| `AGENT_REPO` | No | `edcilo/docker-sandbox-test` |
| `AGENT_PROJECT_OWNER` | No | Dueño de `AGENT_REPO` |
| `AGENT_PROJECT_NUMBER` | No | `1` |
| `AGENT_ALLOWLIST` | No | `edcilo` (separada por comas) |
| `AGENT_WORK_DIR` | No | `.agent-work` (en el runner: `~/.agent-runner/work`) |

Solo se lee `GH_TOKEN`, nunca `GITHUB_TOKEN`. Los errores de configuración nunca muestran el valor recibido.

Para probar localmente: `GH_TOKEN=$(gh auth token) agent-runner show --issue 1`.

### Desarrollo

```bash
npm test            # vitest
npm run test:watch
npm run typecheck   # tsc --noEmit
npm run dev -- show --issue 1   # ejecuta src/cli.ts con tsx, sin compilar
```

Estructura:

```
src/
  cli.ts                 # comandos run/show y códigos de salida
  services.ts            # composición: arma octokit y los módulos desde la configuración
  config/config.ts       # variables de entorno, etiquetas y columnas
  github/
    task.ts              # parseo de las secciones del Issue Form
    issues.ts            # lectura del issue y sus comentarios
    labels.ts            # etiquetas agent:* (estados excluyentes y banderas)
    board.ts             # columnas del Project (GraphQL)
    comments.ts          # plantillas de comentarios
  orchestrator/
    run.ts               # máquina de estados de una ejecución
    task-file.ts         # genera TASK.md
    show.ts              # salida de `show`
    agent.ts             # interfaz del agente (simulado en la Fase 1)
    workspace.ts         # escritura de TASK.md en disco
tests/                   # mismos nombres que src/, con dobles en memoria (sin red)
```

### Operación del runner

| Acción | Comando (desde `~/actions-runner`) |
|---|---|
| Estado | `./svc.sh status` |
| Detener / arrancar | `./svc.sh stop` / `./svc.sh start` |
| Logs en vivo | `tail -f ~/Library/Logs/actions.runner.edcilo-docker-sandbox-test.mac-agent/stdout.log` |

- Si cambias de versión de Node con nvm, repite `npm link` y actualiza la ruta del bin en `~/actions-runner/.path`.
- No compiles en este directorio el código de una rama del agente: el runner ejecuta lo que haya en `dist/`. Revisa y compila solo desde `main`.
