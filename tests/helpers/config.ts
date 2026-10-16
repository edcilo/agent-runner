import { combineConfig, loadMacConfig, type Config } from "../../src/config/config.js";
import { parseRepoConfig } from "../../src/config/repo-config.js";

/** Config de prueba: variables de la Mac (con GH_TOKEN y AGENT_REPO de docker-sandbox-test) + agent-runner.yml. */
export function testConfig(env: Record<string, string> = {}, repoYaml = "allowlist: [edcilo]\nproject: 1"): Config {
  return combineConfig(
    loadMacConfig({ GH_TOKEN: "t", AGENT_REPO: "edcilo/docker-sandbox-test", ...env }),
    parseRepoConfig(repoYaml),
  );
}
