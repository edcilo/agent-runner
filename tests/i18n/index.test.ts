import { afterEach, describe, expect, it } from "vitest";
import { currentLang, localized, parseLang, resolveLang, setLang } from "../../src/i18n/index.js";

describe("resolveLang", () => {
  it("AGENT_LANG manda", () => {
    expect(resolveLang({ AGENT_LANG: "en", LANG: "es_MX.UTF-8" })).toBe("en");
    expect(resolveLang({ AGENT_LANG: "es", LANG: "en_US.UTF-8" })).toBe("es");
    expect(resolveLang({ AGENT_LANG: "ES" })).toBe("es");
  });

  it("sin AGENT_LANG usa el idioma del sistema (LC_ALL, LC_MESSAGES, LANG)", () => {
    expect(resolveLang({ LANG: "es_MX.UTF-8" })).toBe("es");
    expect(resolveLang({ LC_ALL: "es_ES.UTF-8", LANG: "en_US.UTF-8" })).toBe("es");
    expect(resolveLang({ LC_MESSAGES: "en_GB", LANG: "es_MX" })).toBe("en");
  });

  it("si no hay nada reconocible, inglés", () => {
    expect(resolveLang({})).toBe("en");
    expect(resolveLang({ LANG: "C.UTF-8" })).toBe("en");
    expect(resolveLang({ LANG: "fr_FR.UTF-8" })).toBe("en");
    expect(resolveLang({ AGENT_LANG: "fr", LANG: "es_MX" })).toBe("es");
  });
});

describe("parseLang", () => {
  it("acepta en y es sin importar mayúsculas", () => {
    expect(parseLang("EN")).toBe("en");
    expect(parseLang(" es ")).toBe("es");
    expect(parseLang("fr")).toBeUndefined();
  });
});

describe("currentLang y localized", () => {
  afterEach(() => setLang(undefined));

  const msg = localized({ es: { hola: "hola", n: (n: number) => `${n} tareas` }, en: { hola: "hello", n: (n: number) => `${n} tasks` } });

  it("sigue el entorno (los tests corren en español) y setLang lo fija", () => {
    expect(currentLang()).toBe("es");
    expect(msg().hola).toBe("hola");
    setLang("en");
    expect(currentLang()).toBe("en");
    expect(msg().n(2)).toBe("2 tasks");
  });
});
