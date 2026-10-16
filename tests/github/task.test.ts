import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { AGENT_COMMENT_MARKER, isValidBranchName, parseIssueBody } from "../../src/github/task.js";

const issue1Body = readFileSync(new URL("../fixtures/issue-1-body.md", import.meta.url), "utf8");

describe("parseIssueBody", () => {
  it("extrae las secciones del Issue Form del issue #1", () => {
    const { sections, missing } = parseIssueBody(issue1Body);

    expect(missing).toEqual([]);
    expect(sections.objective).toBe(
      'Prueba "hola mundo" de la Fase 0: verificar que la etiqueta `agent:ready` ejecuta un job en el self-hosted runner `mac-agent`.',
    );
    expect(sections.context).toMatch(/^Issue de prueba creado durante la Fase 0/);
    expect(sections.acceptanceCriteria).toBe(
      [
        '- [ ] El issue aparece en el tablero "Agent Workflow" en la columna *Backlog*.',
        '- [ ] Al poner `agent:ready` se ejecuta el workflow "Agent run" en `mac-agent`.',
        '- [ ] El job comenta "Hola mundo" en este issue.',
      ].join("\n"),
    );
    expect(sections.constraints).toBe("- No modificar código.");
    expect(sections.verification).toBe(
      'gh run list --repo edcilo/docker-sandbox-test --workflow "Agent run"',
    );
  });

  it("trata _No response_ como sección vacía", () => {
    expect(parseIssueBody(issue1Body).sections.files).toBeUndefined();
  });

  it("reporta las secciones obligatorias que faltan", () => {
    const { missing } = parseIssueBody("### Objetivo\n\nHacer algo\n");

    expect(missing).toEqual(["Contexto", "Criterios de aceptación", "Cómo verificar"]);
  });

  it("reporta como faltante una sección obligatoria vacía", () => {
    const body = "### Objetivo\n\n_No response_\n\n### Contexto\n\nX\n\n### Criterios de aceptación\n\n- [ ] \n\n### Cómo verificar\n\nnpm test";

    expect(parseIssueBody(body).missing).toEqual(["Objetivo", "Criterios de aceptación"]);
  });

  it("no reporta como faltantes las secciones opcionales", () => {
    const body = "### Objetivo\n\nA\n\n### Contexto\n\nB\n\n### Criterios de aceptación\n\n- [ ] C\n\n### Cómo verificar\n\nD";

    const { sections, missing } = parseIssueBody(body);
    expect(missing).toEqual([]);
    expect(sections.files).toBeUndefined();
    expect(sections.constraints).toBeUndefined();
  });

  it("lee la rama destino opcional, sin espacios ni comillas invertidas", () => {
    const body = (value: string) => `### Objetivo\n\nA\n\n### Rama destino\n\n${value}\n`;

    expect(parseIssueBody(body("develop")).sections.targetBranch).toBe("develop");
    expect(parseIssueBody(body("  `release/1.2`  ")).sections.targetBranch).toBe("release/1.2");
    expect(parseIssueBody(body("_No response_")).sections.targetBranch).toBeUndefined();
    expect(parseIssueBody(body("_No response_")).missing).not.toContain("Rama destino");
  });

  it("conserva encabezados ### desconocidos como parte del contenido", () => {
    const body = "### Contexto\n\nAntecedentes\n\n### Nota interna\n\nDetalle\n\n### Objetivo\n\nA";

    const { sections } = parseIssueBody(body);
    expect(sections.context).toBe("Antecedentes\n\n### Nota interna\n\nDetalle");
    expect(sections.objective).toBe("A");
  });

  it("ignora encabezados dentro de bloques de código", () => {
    const body = "### Contexto\n\n```md\n### Objetivo\nfalso\n```\n\n### Objetivo\n\nReal";

    const { sections } = parseIssueBody(body);
    expect(sections.context).toBe("```md\n### Objetivo\nfalso\n```");
    expect(sections.objective).toBe("Real");
  });

  it("normaliza saltos de línea CRLF", () => {
    const { sections } = parseIssueBody("### Objetivo\r\n\r\nLínea 1\r\nLínea 2\r\n");

    expect(sections.objective).toBe("Línea 1\nLínea 2");
  });

  it("devuelve todas las obligatorias como faltantes con un cuerpo vacío o nulo", () => {
    expect(parseIssueBody(null).missing).toHaveLength(4);
    expect(parseIssueBody("").missing).toHaveLength(4);
  });
});

describe("isValidBranchName", () => {
  it.each(["main", "develop", "release/1.2", "feature/x_y-z", "v2.0"])("acepta %s", (name) => {
    expect(isValidBranchName(name)).toBe(true);
  });

  it.each(["", "-x", "/x", "x/", "a..b", "a b", "x.lock", "a//b", "rama;rm", "dos\nlíneas", "a@{b", "x".repeat(256)])(
    "rechaza %j",
    (name) => {
      expect(isValidBranchName(name)).toBe(false);
    },
  );
});

describe("AGENT_COMMENT_MARKER", () => {
  it("es un comentario HTML invisible en GitHub", () => {
    expect(AGENT_COMMENT_MARKER).toMatch(/^<!--.*-->$/);
  });
});
