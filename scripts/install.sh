#!/bin/sh
# Instala agent-runner en el bin global de npm desde un tag del repo privado.
# Uso: install.sh <X.Y.Z>
#
# No se usa `npm i -g git+ssh://…`: en una instalación global, npm prepara la dependencia git
# sin sus devDependencies y el script `prepare` falla (no hay `tsc`). Aquí se clona el tag,
# se compila, se empaqueta con `npm pack` y se instala el .tgz (una copia, no un symlink).
set -eu

# Todo va en main, que se llama en la última línea: si la descarga se cortó, no se ejecuta nada a
# medias y este trap avisa en lugar de salir con 0 sin instalar.
trap 'echo "install.sh está incompleto (¿se cortó la descarga?). Vuelve a ejecutarlo." >&2; exit 1' EXIT

main() {
  trap - EXIT
  version="${1:-}"
  version="${version#v}"
  if ! printf '%s' "$version" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$'; then
    echo "Uso: install.sh <X.Y.Z>" >&2
    exit 2
  fi
  repo="${AGENT_RUNNER_GIT:-git@github.com:edcilo/agent-runner.git}"

  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT

  git -c advice.detachedHead=false clone --quiet --depth 1 --branch "v$version" "$repo" "$tmp/src"
  cd "$tmp/src"
  npm ci --no-audit --no-fund --loglevel=error
  npm pack --silent --pack-destination "$tmp" >/dev/null
  npm i -g --no-audit --no-fund --loglevel=error "$tmp"/agent-runner-*.tgz

  installed="$(agent-runner --version)"
  if [ "$installed" != "$version" ]; then
    echo "Se esperaba agent-runner $version, pero \`agent-runner --version\` dice $installed (¿otro en el PATH?)." >&2
    exit 1
  fi
  echo "agent-runner $installed instalado en $(command -v agent-runner)"
}

main "$@"
