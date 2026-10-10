import { describe, expect, it } from "vitest";
import { metaComment, parseMeta } from "../../src/github/meta.js";

describe("metaComment / parseMeta", () => {
  it("serializa y lee los metadatos como comentario HTML invisible", () => {
    const line = metaComment({ kind: "usage_limit", retryAt: 1791654600000 });

    expect(line).toBe('<!-- agent-runner:meta {"kind":"usage_limit","retryAt":1791654600000} -->');
    expect(parseMeta(`<!-- agent-runner -->\n${line}\n❌ texto`)).toEqual({ kind: "usage_limit", retryAt: 1791654600000 });
  });

  it("devuelve undefined si no hay metadatos o no son válidos", () => {
    expect(parseMeta("<!-- agent-runner -->\nsin metadatos")).toBeUndefined();
    expect(parseMeta("<!-- agent-runner:meta {roto} -->")).toBeUndefined();
    expect(parseMeta('<!-- agent-runner:meta {"sin":"kind"} -->')).toBeUndefined();
  });
});
