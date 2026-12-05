import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

// D11: Dependabot propone actualizar las dependencias de npm y las actions fijadas por SHA.
const file = new URL("../.github/dependabot.yml", import.meta.url);

interface Update {
  "package-ecosystem": string;
  directory: string;
  schedule: { interval: string };
  "open-pull-requests-limit"?: number;
  groups?: Record<string, unknown>;
}

describe("Dependabot (.github/dependabot.yml)", () => {
  it("existe y usa la versión 2 del formato", () => {
    expect(existsSync(file)).toBe(true);
    expect(parse(readFileSync(file, "utf8")).version).toBe(2);
  });

  it("revisa npm y las GitHub Actions del repo cada semana, agrupando las actualizaciones", () => {
    const updates = (parse(readFileSync(file, "utf8")) as { updates: Update[] }).updates;
    for (const ecosystem of ["npm", "github-actions"]) {
      const update = updates.find((u) => u["package-ecosystem"] === ecosystem);
      expect(update, ecosystem).toBeDefined();
      expect(update!.directory).toBe("/");
      expect(update!.schedule.interval).toBe("weekly");
      expect(Object.keys(update!.groups ?? {})).not.toHaveLength(0);
    }
  });
});
