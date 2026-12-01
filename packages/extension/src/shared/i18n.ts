import type { Locale } from "./types.ts";

export function resolveLocale(host?: unknown, preference?: unknown): Locale {
  const raw =
    typeof preference === "string" && preference && preference !== "auto"
      ? preference
      : host;
  const tag =
    typeof raw === "string"
      ? raw.trim().replaceAll("_", "-").toLowerCase()
      : "";
  if (tag.startsWith("zh")) return "zh-CN";
  return "en";
}

export function translate(locale: Locale, english: string, chinese: string): string {
  return locale === "zh-CN" ? chinese : english;
}
