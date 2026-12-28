// UI language: every visible text is written as tr("English", "Deutsch").

export type LanguageSetting = "auto" | "en" | "de";

let german = false;

/** "auto" follows the display language chosen in Obsidian. */
export function setLanguage(setting: LanguageSetting) {
  german = setting === "de" ||
    (setting === "auto" && (window.localStorage.getItem("language") ?? "").startsWith("de"));
}

export function tr(en: string, de: string): string {
  return german ? de : en;
}
