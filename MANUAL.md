# Manual: cómo crear una tarea para el agente

Paso a paso para pedirle una tarea al agente (Claude Code) desde el tablero [Agent Workflow](https://github.com/users/edcilo/projects/1) y recibirla como Pull Request.

> **Requisitos:** ser un usuario permitido (`edcilo`). Que la Mac esté encendida con la sesión iniciada, porque el runner corre como servicio de tu usuario. Si la Mac está apagada, la tarea espera en cola y se procesa al volver (ver [Si algo sale mal](#7-si-algo-sale-mal)).

## Resumen rápido

1. **New issue** → plantilla **"Tarea para agente"** → llenar los campos → **Create**.
2. Revisar la tarea (tarjeta en *Backlog*).
3. (Opcional) Etiqueta `model:sonnet` para una tarea sencilla.
4. Etiqueta **`agent:ready`** → el agente trabaja (*In progress*).
5. Comentario con el PR (*In review*) → revisar → **Squash and merge** → *Done*.

---

## 1. Crear el issue

**Desde la web (recomendado):**
1. Abre el repositorio [`edcilo/docker-sandbox-test`](https://github.com/edcilo/docker-sandbox-test) → pestaña **Issues** → **New issue**.
2. Elige la plantilla **"Tarea para agente"**.
3. Llena los campos (ver la sección 2) y pulsa **Create**.

El issue se agrega solo al tablero, en la columna **Backlog**. Todavía no se dispara nada.

> Desde el tablero también puedes crear un *draft* y luego usar **Convert to issue**, pero así no tienes la plantilla y las secciones hay que escribirlas a mano (ver [Sin la plantilla](#sin-la-plantilla)).

**Desde la terminal:**

```bash
gh issue create --repo edcilo/docker-sandbox-test --project "Agent Workflow" \
  --title "Agregar generador de slugs en playground" --body-file tarea.md
```

Con `gh` hay que pasar `--project` explícitamente, y `tarea.md` debe usar los mismos encabezados que la plantilla (ver [Sin la plantilla](#sin-la-plantilla)).

## 2. Llenar los campos

El agente **solo sabe lo que escribas aquí** y lo que haya en el código del repositorio. No puede preguntarte nada mientras trabaja.

| Campo | Obligatorio | Qué escribir |
|---|---|---|
| **Título** | Sí | Una acción concreta: "Agregar…", "Corregir…", "Cambiar…". |
| **Objetivo** | Sí | Qué se debe lograr, en una o dos frases. |
| **Contexto** | Sí | Por qué se necesita, antecedentes, enlaces o decisiones previas. |
| **Criterios de aceptación** | Sí | Condiciones **verificables**, una por línea (`- [ ] …`). Con ellas el agente decide si terminó. |
| **Archivos o módulos implicados** | No | Rutas o módulos que probablemente haya que tocar. Le ahorran tiempo de exploración. |
| **Restricciones** | No | Lo que **no** debe hacer: dependencias nuevas, carpetas fuera de alcance, etc. |
| **Cómo verificar** | Sí | Comandos que comprueban el resultado (tests, scripts). El agente los ejecuta antes de abrir el PR. |
| **Rama destino** | No | Rama a la que irá el PR, si no es la configurada (`pullRequest.base`). Debe existir. Cambiarla mientras el agente trabaja reencola la tarea, y en la reejecución el agente mueve su rama y el PR a la nueva base. |

**Consejos para una buena tarea**
- **Criterios con ejemplos concretos de entrada y salida:** "`slug.sh "Hola Mundo"` imprime `hola-mundo`" es mejor que "convierte bien el texto".
- **Pide los tests en los criterios:** por ejemplo, "Existe `slug.test.sh` y termina con código 0".
- **Una tarea, un PR.** Si la tarea es grande, divídela en varios issues: el agente tiene un límite de 45 min por ejecución.
- **No pidas cambios en `.github/workflows/`:** el token del agente no puede modificarlos y el push fallaría. Las rutas de `agent.protectedPaths` (en este repositorio, el orquestador: `src/`, `tests/` y `docs/agent-workflow/`) solo las toca si la tarea lo pide explícitamente, y tendrías que revisar esos cambios con especial cuidado.
- **Si "Cómo verificar" no pasa,** el agente abre el PR **en borrador** y la tarea queda como fallida (*Blocked*).

### Ejemplo completo (issue #15)

```markdown
Título: Agregar generador de slugs en playground

Objetivo
  Agregar `playground/slug.sh`, que convierta el texto recibido como primer argumento
  en un slug: minúsculas, sin acentos y con espacios convertidos en guiones.

Contexto
  Utilidad de ejemplo para `playground/`, pensada para generar nombres de archivo a partir de títulos.

Criterios de aceptación
  - [ ] `sh playground/slug.sh "Hola Mundo"` imprime `hola-mundo`.
  - [ ] Los acentos se eliminan: `sh playground/slug.sh "Canción Ñandú"` imprime `cancion-nandu`.
  - [ ] Los guiones repetidos se colapsan y se quitan los del inicio y el final.
  - [ ] Sin argumento: mensaje de uso en stderr y código 1.
  - [ ] Existe `playground/slug.test.sh`, que verifica estos casos y termina con código 0.

Archivos o módulos implicados
  - playground/slug.sh
  - playground/slug.test.sh

Restricciones
  - No modificar nada fuera de `playground/`.
  - Solo POSIX `sh` y utilidades estándar.

Cómo verificar
  sh playground/slug.test.sh
```

### Sin la plantilla

Si creas el issue desde `gh` o desde un *draft*, el orquestador lee secciones `### Objetivo`, `### Contexto`, `### Criterios de aceptación`, `### Archivos o módulos implicados`, `### Restricciones` y `### Cómo verificar`. Si falta una obligatoria, la tarea queda en *Blocked* con un comentario que dice cuál falta.

## 3. Revisar antes de lanzarla

Con la tarjeta en *Backlog*, relee la tarea: ¿alguien sin contexto podría hacerla solo con lo que dice?

Para ver exactamente lo que recibirá el agente (opcional, en la Mac):

```bash
GH_TOKEN=$(gh auth token) AGENT_REPO=edcilo/docker-sandbox-test agent-runner show --issue <n>
```

Muestra el resumen de la tarea, si le falta alguna sección obligatoria y el `TASK.md` que se le entregará al agente.

## 4. (Opcional) Elegir el modelo

| Etiqueta | Modelo | Cuándo |
|---|---|---|
| *(ninguna)* o `model:opus` | Claude Opus 5.5 | Por defecto; tareas con diseño o varios archivos. |
| `model:sonnet` | Claude Sonnet 5.5 | Tareas sencillas y acotadas; consume menos del límite de uso. |

Ponla **antes** de `agent:ready`.

## 5. Lanzar la tarea: `agent:ready`

En el issue, en **Labels**, agrega **`agent:ready`**. En unos segundos el orquestador la toma:

| Momento | Etiqueta | Columna | Qué ves en el issue |
|---|---|---|---|
| Tomada | `agent:working` | *In progress* | Comentario "🤖 Tarea tomada por el agente" con el enlace al run de Actions |
| Terminada bien | `agent:review` | *In review* | Comentario con el **PR**, el resumen del agente y el consumo (turnos, duración, costo equivalente) |
| Falló | `agent:failed` | *Blocked* | Comentario con el **motivo**, **qué hacer** y enlaces a la rama o al PR si los dejó |

Una tarea sencilla tarda de 1 a 3 minutos. Puedes seguirla en vivo en la pestaña **Actions** → *Agent run*.

**¿Quieres cambiar algo mientras trabaja?** Edita el título o la descripción, o agrega un comentario con instrucciones. Al terminar, el orquestador detecta el cambio, comenta qué cambió y **lanza una segunda pasada** sobre la misma rama y el mismo PR. No hace falta volver a poner `agent:ready`.

## 6. Revisar y mergear el PR

1. Abre el PR del comentario (rama `agent/issue-<n>`, con `Closes #<n>`).
2. Revisa el código y la descripción. El agente explica qué hizo y cómo lo verificó.
3. **¿Faltan cambios?**
   - **Lo más directo:** agrega en el **issue** un comentario con lo que falta y vuelve a poner `agent:ready`. El agente retoma la misma rama y actualiza el mismo PR.
   - Los comentarios en el PR **no** los lee el agente.
4. **¿Está bien?** **Squash and merge**. Automáticamente:
   - el issue se cierra y la tarjeta pasa a *Done*, también si el PR va a otra rama que la por defecto (`develop`): *Agent merged* lo cierra con el comentario "Mergeado en `<rama>`";
   - la rama se borra;
   - *Agent close* quita las etiquetas `agent:*`.

## 7. Si algo sale mal

El comentario de fallo siempre trae el **motivo** y **qué hacer**. Los casos más comunes:

| Motivo | Qué hacer |
|---|---|
| **Faltan secciones** | Completa las secciones indicadas y vuelve a poner `agent:ready`. |
| **Falló la preparación del entorno** (`setup_failed`) | Revisa la salida en el comentario y `sandbox.setup` en `.github/agent-runner.yml`. Si el sandbox quedó en mal estado, `agent-runner sandbox reset`. Vuelve a poner `agent:ready`. |
| **El repositorio es público** | El agente solo trabaja en repositorios privados. Haz privado el repo y vuelve a poner `agent:ready`. |
| **Rama destino inexistente o inválida** | Corrige el campo **Rama destino** (o déjalo vacío) y vuelve a poner `agent:ready`. |
| **El PR apunta a otra rama** (`wrong_base`) | Cambia la base del PR (`gh pr edit <n> --base <rama>`) o vuelve a poner `agent:ready` para que el agente lo corrija. |
| **PR en borrador** (la verificación no pasó) | Revisa el PR. Corrige o aclara la tarea y vuelve a poner `agent:ready` (retoma la rama). |
| **Tiempo agotado** (`timeout`) | El comentario muestra el **último progreso**. Divide la tarea (o aumenta `agent.timeoutMinutes` en `.github/agent-runner.yml`) y vuelve a poner `agent:ready`. |
| **Límite de uso de Claude** | **Nada:** el mantenimiento la reintenta sola cuando se reinicia el límite (hasta 3 veces). |
| **⏳ En espera de un lugar libre** | **Nada:** la Mac ya tiene el máximo de agentes trabajando (2, sumando todos los repos). La tarea empieza en cuanto se libere uno. Si en 30 min no hay lugar, falla con `busy` y el mantenimiento la reintenta sola (hasta 3 veces). `agent-runner status` muestra quién ocupa cada lugar. |
| **Interrumpida** (job cancelado o Mac reiniciada) | Vuelve a poner `agent:ready`. |
| **Sin PR** | Revisa el resumen del agente en el comentario y aclara la tarea. |
| ⚠️ **Push a una rama protegida** (`main` u otra de `protectedBranches`) | Revisa los commits listados y revierte los que no correspondan. Nada se revierte ni se reintenta solo. |

**Mac apagada:** la tarea espera en la cola de GitHub. Si pasan más de 24 h, el job expira, pero el mantenimiento (cada hora) la vuelve a lanzar sola cuando la Mac vuelve.

**¿Qué está pasando ahora?** En la Mac:

```bash
GH_TOKEN=$(gh auth token) AGENT_REPO=edcilo/docker-sandbox-test agent-runner status
```

Muestra las tareas por estado, los sandboxes, las últimas ejecuciones, el uso de Claude Max y el vencimiento de los tokens.

**Cancelar una tarea en curso:** Actions → el run de *Agent run* → **Cancel workflow**. La tarea queda en *Blocked* como interrumpida.

---

Más detalle técnico: [README](README.md) y [`docs/agent-workflow/flujo-de-trabajo.md`](docs/agent-workflow/flujo-de-trabajo.md).
