### Objetivo

Prueba "hola mundo" de la Fase 0: verificar que la etiqueta `agent:ready` ejecuta un job en el self-hosted runner `mac-agent`.

### Contexto

Issue de prueba creado durante la Fase 0 para validar etiquetas, tablero, PAT y runner. No requiere cambios de código.

### Criterios de aceptación

- [ ] El issue aparece en el tablero "Agent Workflow" en la columna *Backlog*.
- [ ] Al poner `agent:ready` se ejecuta el workflow "Agent run" en `mac-agent`.
- [ ] El job comenta "Hola mundo" en este issue.

### Archivos o módulos implicados

_No response_

### Restricciones

- No modificar código.

### Cómo verificar

gh run list --repo edcilo/docker-sandbox-test --workflow "Agent run"

