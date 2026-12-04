import { describe, expect, it } from "vitest";
import { DOCKER_LOGIN_TITLES, dockerLoginIssue, dockerLoginResolvedComment } from "../../src/github/docker-login.js";

const raw = '"sbx ls" terminó con código 1: error: not signed in to Docker';

describe("dockerLoginIssue", () => {
  it("usa el título fijo con el que se deduplica", () => {
    expect(dockerLoginIssue(raw).title).toBe("Iniciar sesión en Docker (`sbx login`)");
    expect(DOCKER_LOGIN_TITLES).toContain(dockerLoginIssue(raw).title);
  });

  it("explica qué pasó, qué hacer en la Mac y que se cierra solo", () => {
    const { body } = dockerLoginIssue(raw);

    expect(body).toContain("La sesión de Docker de `sbx` caducó");
    expect(body).toContain(raw);
    expect(body).toContain("```sh\nsbx login\n```");
    expect(body).toContain("Mac del runner");
    expect(body).toContain("sbx ls");
    expect(body).toMatch(/cierra este issue solo/);
    expect(body).toMatch(/reintenta/);
  });

  it("el cuerpo es estable con el mismo error (no se edita cada hora)", () => {
    expect(dockerLoginIssue(raw).body).toBe(dockerLoginIssue(raw).body);
  });
});

describe("dockerLoginResolvedComment", () => {
  it("avisa que la sesión volvió y que se reintentan las tareas", () => {
    const comment = dockerLoginResolvedComment();

    expect(comment).toContain("`sbx` vuelve a responder");
    expect(comment).toMatch(/reintenta/);
  });
});
