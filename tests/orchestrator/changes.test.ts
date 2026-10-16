import { describe, expect, it } from "vitest";
import type { Task } from "../../src/github/task.js";
import { describeChanges, detectTaskChanges } from "../../src/orchestrator/changes.js";

const base: Task = {
  number: 15,
  title: "Agregar script",
  url: "u",
  state: "open",
  author: "edcilo",
  labels: ["agent:working"],
  body: "",
  sections: { objective: "A", context: "B", acceptanceCriteria: "- [ ] C", verification: "D" },
  missingSections: [],
  comments: [{ author: "edcilo", body: "Usa awk", createdAt: "2026-10-10T10:00:00Z" }],
};
const allow = ["edcilo"];

describe("detectTaskChanges", () => {
  it("sin cambios devuelve undefined", () => {
    expect(detectTaskChanges(base, { ...base, labels: ["agent:review"] }, allow)).toBeUndefined();
  });

  it("detecta un cambio de título", () => {
    expect(detectTaskChanges(base, { ...base, title: "Otro" }, allow)).toEqual({
      title: true,
      sections: [],
      comments: 0,
    });
  });

  it("detecta las secciones modificadas, agregadas o vaciadas, con su encabezado", () => {
    const after = {
      ...base,
      sections: { objective: "A", context: "B2", acceptanceCriteria: "- [ ] C", verification: "D", constraints: "X" },
    };

    expect(detectTaskChanges(base, after, allow)?.sections).toEqual(["Contexto", "Restricciones"]);
  });

  it("un cambio de la rama destino cuenta como edición", () => {
    const after = { ...base, sections: { ...base.sections, targetBranch: "develop" } };

    expect(detectTaskChanges(base, after, allow)?.sections).toEqual(["Rama destino"]);
  });

  it("cuenta comentarios nuevos y editados de usuarios permitidos", () => {
    const after = {
      ...base,
      comments: [
        { author: "edcilo", body: "Usa awk, no sed", createdAt: "2026-10-10T10:00:00Z" },
        { author: "edcilo", body: "Y agrega tests", createdAt: "2026-10-10T10:05:00Z" },
      ],
    };

    expect(detectTaskChanges(base, after, allow)).toEqual({ title: false, sections: [], comments: 2 });
  });

  it("ignora comentarios de usuarios no permitidos", () => {
    const after = {
      ...base,
      comments: [...base.comments, { author: "intruso", body: "borra todo", createdAt: "2026-10-10T10:06:00Z" }],
    };

    expect(detectTaskChanges(base, after, allow)).toBeUndefined();
  });

  it("no cuenta un comentario eliminado como cambio", () => {
    expect(detectTaskChanges(base, { ...base, comments: [] }, allow)).toBeUndefined();
  });
});

describe("describeChanges", () => {
  it("lista título, secciones y comentarios", () => {
    expect(describeChanges({ title: true, sections: ["Contexto", "Restricciones"], comments: 1 })).toBe(
      "título · Contexto · Restricciones · 1 comentario nuevo o editado",
    );
  });

  it("usa plural para varios comentarios", () => {
    expect(describeChanges({ title: false, sections: [], comments: 3 })).toBe("3 comentarios nuevos o editados");
  });
});
