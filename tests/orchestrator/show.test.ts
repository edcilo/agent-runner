import { describe, expect, it } from "vitest";
import { renderShow } from "../../src/orchestrator/show.js";
import type { Task } from "../../src/github/task.js";

const task: Task = {
  number: 12,
  title: "Agregar endpoint /health",
  url: "https://github.com/edcilo/docker-sandbox-test/issues/12",
  state: "open",
  author: "edcilo",
  labels: ["agent:ready", "bug"],
  body: "",
  sections: { objective: "A" },
  missingSections: ["Contexto", "Cómo verificar"],
  comments: [
    { author: "edcilo", body: "ok", createdAt: "t1" },
    { author: "intruso", body: "no", createdAt: "t2" },
  ],
};

describe("renderShow", () => {
  const output = renderShow(task, ["edcilo"]);

  it("resume el issue", () => {
    expect(output).toContain("#12 · Agregar endpoint /health · open · @edcilo");
    expect(output).toContain("Etiquetas: agent:ready, bug");
  });

  it("lista las secciones faltantes", () => {
    expect(output).toContain("Secciones faltantes: Contexto, Cómo verificar");
  });

  it("indica cuántos comentarios se excluyen por no estar permitidos", () => {
    expect(output).toContain("Comentarios incluidos: 1 · excluidos (usuario no permitido): 1");
  });

  it("incluye el TASK.md que recibiría el agente", () => {
    expect(output).toContain("--- TASK.md ---\n# Tarea #12: Agregar endpoint /health");
  });

  it("indica cuando no falta ninguna sección ni hay etiquetas", () => {
    const complete = renderShow({ ...task, labels: [], missingSections: [] }, ["edcilo"]);

    expect(complete).toContain("Secciones faltantes: ninguna");
    expect(complete).toContain("Etiquetas: (ninguna)");
  });
});
