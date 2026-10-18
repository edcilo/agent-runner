import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * `init`, runner y secrets: genera el script que instala el runner self-hosted del repo (o migra el
 * de `~/actions-runner`) para que la persona lo ejecute, y dice qué secrets faltan. No cambia la Mac.
 */

export type RunnerArch = "osx-arm64" | "osx-x64";

export interface RunnerRelease {
  version: string;
  sha256: Record<RunnerArch, string>;
}

/** Versión y sha256 de las notas de la versión oficial (`<!-- BEGIN SHA osx-arm64 -->…<!-- END SHA … -->`). */
export function parseRunnerRelease(tag: string, body: string): RunnerRelease {
  const sha = (arch: RunnerArch) => {
    const match = new RegExp(`<!-- BEGIN SHA ${arch} -->([0-9a-f]+)<!-- END SHA ${arch} -->`).exec(body);
    if (!match?.[1]) throw new Error(`Las notas de actions/runner ${tag} no traen el sha256 de ${arch}`);
    return match[1];
  };
  return { version: tag.replace(/^v/, ""), sha256: { "osx-arm64": sha("osx-arm64"), "osx-x64": sha("osx-x64") } };
}

export type RunnerPlan = { kind: "install" } | { kind: "migrate"; legacyDir: string } | { kind: "installed" };

export function planRunner(input: {
  repo: string;
  home: string;
  /** Hay un runner configurado en `<home>/<owner>/<repo>/runner`. */
  installed: boolean;
  /** Runner de antes de la Fase 6 (`~/actions-runner`), si existe. */
  legacy: { dir: string; gitHubUrl: string } | undefined;
}): RunnerPlan {
  if (input.installed) return { kind: "installed" };
  if (input.legacy?.gitHubUrl === `https://github.com/${input.repo}`) return { kind: "migrate", legacyDir: input.legacy.dir };
  return { kind: "install" };
}

const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;

/** Script de instalación (o migración). Solo usa `gh` ya autenticado; el token no aparece en argumentos ni en pantalla. */
export function renderRunnerScript({
  repo,
  release,
  plan,
  plistTemplate,
}: {
  repo: string;
  release: RunnerRelease;
  plan: { kind: "install" } | { kind: "migrate"; legacyDir: string };
  plistTemplate: string;
}): string {
  const migrate =
    plan.kind === "migrate"
      ? `
# 0. Baja del runner anterior (${plan.legacyDir}): sin job en curso, se desinstala el servicio y se
#    quita su registro en GitHub. Solo si sigue configurado (.runner), para poder repetir el script.
#    El directorio queda sin uso; bórralo cuando confirmes que todo funciona.
LEGACY_DIR=${quote(plan.legacyDir)}
if [ -f "$LEGACY_DIR/.runner" ]; then
  busy=$(gh api "repos/$REPO/actions/runners" --jq '[.runners[] | select(.name == "mac-agent") | .busy] | any')
  if [ "$busy" != "false" ]; then
    echo "El runner mac-agent de $REPO está ejecutando un job (o no se pudo consultar); espera a que termine." >&2
    exit 1
  fi
  (
    cd "$LEGACY_DIR"
    ./svc.sh stop || true
    ./svc.sh uninstall || true
    TOKEN=$(gh api -X POST "repos/$REPO/actions/runners/remove-token" --jq .token)
    ACTIONS_RUNNER_INPUT_TOKEN="$TOKEN" ./config.sh remove
  )
fi
`
      : "";

  return `#!/bin/sh
# Generado por \`agent-runner init ${repo}\`. ${plan.kind === "migrate" ? `Migra el runner self-hosted del repo de ${plan.legacyDir} a` : "Instala el runner self-hosted del repo en"}
# ~/.agent-runner/${repo}/runner, como servicio de launchd (SessionCreate=false).
# Ejecútalo desde tu terminal, no desde un job: config.sh guarda en .path el PATH de esta terminal.
set -eu

REPO=${quote(repo)}
VERSION=${quote(release.version)}
RUNNER_DIR="$HOME/.agent-runner/${repo}/runner"
DIST="$HOME/.agent-runner/runner-dist/$VERSION"

case "$(uname -m)" in
  arm64) ARCH=osx-arm64; SHA=${quote(release.sha256["osx-arm64"])} ;;
  x86_64) ARCH=osx-x64; SHA=${quote(release.sha256["osx-x64"])} ;;
  *) echo "Arquitectura no soportada: $(uname -m)" >&2; exit 1 ;;
esac

# El runner usa el PATH de esta terminal: deben estar las herramientas del flujo.
for bin in gh curl shasum agent-runner sbx docker; do
  command -v "$bin" >/dev/null || { echo "Falta $bin en el PATH de esta terminal." >&2; exit 1; }
done

if [ -f "$RUNNER_DIR/.runner" ]; then
  echo "El runner de $REPO ya está instalado en $RUNNER_DIR."
  exit 0
fi
${migrate}
# 1. Binarios: una descarga por versión, verificada con su sha256, y un clon con cp -c (en APFS no ocupa disco).
if [ ! -x "$DIST/config.sh" ]; then
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  curl -fsSL -o "$tmp/runner.tar.gz" \\
    "https://github.com/actions/runner/releases/download/v$VERSION/actions-runner-$ARCH-$VERSION.tar.gz"
  echo "$SHA  $tmp/runner.tar.gz" | shasum -a 256 -c -
  mkdir -p "$tmp/dist"
  tar -xzf "$tmp/runner.tar.gz" -C "$tmp/dist"
  mkdir -p "$(dirname "$DIST")"
  mv "$tmp/dist" "$DIST"
fi
# Una instalación anterior a medias (sin .runner) se descarta: cp -R copiaría dentro de ella.
if [ -e "$RUNNER_DIR" ]; then
  echo "Se descarta la instalación incompleta de $RUNNER_DIR."
  rm -rf "$RUNNER_DIR"
fi
mkdir -p "$(dirname "$RUNNER_DIR")"
cp -c -R "$DIST" "$RUNNER_DIR"

# 2. Registro: el token se pide en el momento (dura 1 h) y va por el entorno, nunca como argumento.
cd "$RUNNER_DIR"
TOKEN=$(gh api -X POST "repos/$REPO/actions/runners/registration-token" --jq .token)
ACTIONS_RUNNER_INPUT_TOKEN="$TOKEN" ./config.sh --unattended --url "https://github.com/$REPO" \\
  --name mac-agent --labels agent --work _work --replace
unset TOKEN

# 3. Servicio de launchd con la plantilla del paquete: SessionCreate=false da acceso al llavero (sbx).
cat > .agent-runner.plist.template <<'PLIST'
${plistTemplate.trimEnd()}
PLIST
GITHUB_ACTIONS_RUNNER_SERVICE_TEMPLATE="$RUNNER_DIR/.agent-runner.plist.template" ./svc.sh install
./svc.sh start
if [ "$(plutil -extract SessionCreate raw "$(cat .service)")" != "false" ]; then
  echo "SessionCreate no quedó en false en $(cat .service)." >&2
  exit 1
fi
./svc.sh status

echo
echo "Listo: runner de $REPO en $RUNNER_DIR. Comprueba todo con: agent-runner doctor $REPO"
`;
}

const SECRETS = [
  {
    name: "AGENT_GH_TOKEN",
    help: "PAT clásico del orquestador, con los scopes repo y project (puede ser el mismo para todos los repos).",
  },
  {
    name: "AGENT_SANDBOX_GH_TOKEN",
    help:
      "PAT fine-grained del agente, solo para este repo: Contents y Pull requests en Read and write, sin Workflows, " +
      "con vencimiento. Créalo en https://github.com/settings/personal-access-tokens/new",
  },
];

/** Pasos para los secrets que faltan. `gh secret set` sin `--body` pide el valor sin mostrarlo. */
export function secretSteps(repo: string, existing: readonly string[]): string {
  const missing = SECRETS.filter((secret) => !existing.includes(secret.name));
  if (missing.length === 0) return "";
  return [
    "Secrets que faltan (gh pide el valor sin mostrarlo; nunca lo pases como argumento):",
    ...missing.flatMap((secret) => [`  # ${secret.help}`, `  gh secret set ${secret.name} --repo ${repo}`]),
  ].join("\n");
}

export interface InitRunnerDeps {
  /** `~/.agent-runner` (AGENT_HOME). */
  home: string;
  /** Runner de antes de la Fase 6. */
  legacyDir: string;
  release(): Promise<RunnerRelease>;
  readFile(path: string): Promise<string | undefined>;
  /** Escribe el script con permisos de ejecución solo para el usuario. */
  writeScript(path: string, content: string): Promise<void>;
  secretNames(): Promise<string[]>;
  plistTemplate(): string;
}

export interface InitRunnerResult {
  repo: string;
  plan: RunnerPlan;
  /** Ruta del script escrito; undefined si no hacía falta o con --dry-run. */
  script: string | undefined;
  dryRun: boolean;
  secrets: string;
}

/** `.runner` lo escribe el runner en UTF-8 con BOM. */
function parseRunnerFile(text: string): { gitHubUrl?: string } {
  try {
    return JSON.parse(text.replace(/^﻿/, "")) as { gitHubUrl?: string };
  } catch {
    return {};
  }
}

export async function initRunner(deps: InitRunnerDeps, repo: string, { dryRun }: { dryRun: boolean }): Promise<InitRunnerResult> {
  const root = join(deps.home, ...repo.split("/"));
  const installed = (await deps.readFile(join(root, "runner", ".runner"))) !== undefined;
  const legacyText = await deps.readFile(join(deps.legacyDir, ".runner"));
  const legacyUrl = legacyText === undefined ? undefined : parseRunnerFile(legacyText).gitHubUrl;
  const plan = planRunner({
    repo,
    home: deps.home,
    installed,
    legacy: legacyUrl ? { dir: deps.legacyDir, gitHubUrl: legacyUrl } : undefined,
  });

  let script: string | undefined;
  if (plan.kind !== "installed" && !dryRun) {
    script = join(root, plan.kind === "migrate" ? "migrate-runner.sh" : "install-runner.sh");
    await deps.writeScript(
      script,
      renderRunnerScript({ repo, release: await deps.release(), plan, plistTemplate: deps.plistTemplate() }),
    );
  }
  return { repo, plan, script, dryRun, secrets: secretSteps(repo, await deps.secretNames()) };
}

export function formatInitRunner(result: InitRunnerResult): string {
  const lines: string[] = [];
  if (result.plan.kind === "installed") {
    lines.push(`Runner: ya está instalado en ~/.agent-runner/${result.repo}/runner.`);
  } else {
    const what =
      result.plan.kind === "migrate"
        ? `migrar el runner de ${result.plan.legacyDir} a ~/.agent-runner/${result.repo}/runner`
        : `instalar el runner en ~/.agent-runner/${result.repo}/runner`;
    if (result.script) {
      lines.push(`Runner: ${what}. Revisa el script y ejecútalo desde tu terminal:`, `  sh ${result.script}`);
    } else {
      lines.push(`Runner: ${what} (con --dry-run no se escribe el script).`);
    }
  }
  if (result.secrets) lines.push("", result.secrets);
  return lines.join("\n");
}

const PLIST_TEMPLATE = new URL("../../templates/runner/actions.runner.plist.template", import.meta.url);
export const readPlistTemplate = () => readFileSync(PLIST_TEMPLATE, "utf8");
