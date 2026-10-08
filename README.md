# docker-sandbox-test

Repositorio de prueba para un flujo de trabajo en el que las tareas se registran como Issues en el GitHub Project [Agent Workflow](https://github.com/users/edcilo/projects/1) y un agente (Claude Code), ejecutado en un Docker Sandbox local, las implementa y entrega un Pull Request.

## Cómo crear una tarea

1. Crea un issue con la plantilla **"Tarea para agente"**.
2. Revisa que la descripción esté completa.
3. Agrega la etiqueta `agent:ready` para que el agente la tome.
