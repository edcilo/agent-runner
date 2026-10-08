import { describe, expect, it } from "vitest";
import { createProgram } from "../src/cli.js";

describe("createProgram", () => {
  it("se llama agent-runner", () => {
    expect(createProgram().name()).toBe("agent-runner");
  });

  it("expone la versión del paquete", () => {
    expect(createProgram().version()).toBe("0.1.0");
  });
});
