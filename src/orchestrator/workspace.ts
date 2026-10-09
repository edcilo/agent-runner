import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

export interface Workspace {
  /** Escribe el TASK.md del issue y devuelve su ruta absoluta. */
  writeTaskFile(issueNumber: number, content: string): Promise<string>;
}

export function createWorkspace(baseDir: string): Workspace {
  const base = resolve(baseDir);
  return {
    async writeTaskFile(issueNumber, content) {
      const dir = join(base, `issue-${issueNumber}`);
      await mkdir(dir, { recursive: true });
      const path = join(dir, "TASK.md");
      await writeFile(path, content, "utf8");
      return path;
    },
  };
}
