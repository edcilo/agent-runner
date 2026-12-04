/**
 * Idiomas del CLI y de lo que ve el repo. Cada módulo declara sus mensajes con `localized`: el
 * catálogo `en` tiene la misma forma que `es`, así que a un idioma no le puede faltar un mensaje.
 */

export const LANGUAGES = ["en", "es"] as const;
export type Lang = (typeof LANGUAGES)[number];

export function parseLang(value: string | undefined): Lang | undefined {
  const lang = value?.trim().toLowerCase();
  return LANGUAGES.find((candidate) => candidate === lang);
}

/** `es_MX.UTF-8` → es; `C.UTF-8` o un idioma sin traducción → undefined. */
const systemLang = (locale: string | undefined) => parseLang(locale?.split(/[_.@-]/)[0]);

/**
 * Idioma del CLI: `AGENT_LANG` (en|es); si no es válido o no está, el del sistema (`LC_ALL`,
 * `LC_MESSAGES`, `LANG`, en ese orden); si no hay uno con traducción, inglés.
 */
export function resolveLang(env: Record<string, string | undefined> = process.env): Lang {
  const explicit = parseLang(env.AGENT_LANG);
  if (explicit) return explicit;
  const locale = env.LC_ALL || env.LC_MESSAGES || env.LANG;
  return systemLang(locale) ?? "en";
}

let override: Lang | undefined;

/** Fija el idioma (p. ej. el del repo en los comandos de Actions); undefined vuelve al del entorno. */
export function setLang(lang: Lang | undefined): void {
  override = lang;
}

export function currentLang(): Lang {
  return override ?? resolveLang();
}

/**
 * Devuelve el catálogo del idioma actual cada vez que se llama, o el de `lang` si se indica (p. ej.
 * `init` escribe en el idioma del repo mientras muestra su salida en el de la Mac).
 */
export function localized<T>(catalogs: { es: T; en: NoInfer<T> }): (lang?: Lang) => T {
  return (lang) => catalogs[lang ?? currentLang()];
}
