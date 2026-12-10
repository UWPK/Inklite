export const academicThemes = [
  { name: "academic.css", label: "Academic", variant: "academic", action: "menu_theme_academic" },
  { name: "academic-numbered.css", label: "Academic (Numbered)", variant: "numbered", action: "menu_theme_academic_numbered" },
  { name: "academic-official.css", label: "Academic (Official)", variant: "official", action: "menu_theme_academic_official" },
] as const;

export type AcademicVariant = (typeof academicThemes)[number]["variant"];

export function isAcademicReferencesHeading(text: string): boolean {
  return /^(?:\d+(?:\.\d+)*[.)、]?\s+)?(?:参考文献|参考资料|references|bibliography|works cited)(?:\s*[（(](?:references|参考文献)[）)])?\s*[:：]?$/i.test(text.trim());
}

export function academicTheme(name: string) {
  return academicThemes.find((theme) => theme.name === name);
}

export function externalThemes(names: string[]): string[] {
  return names.filter((name) => !academicTheme(name.toLowerCase()));
}

export function externalThemeScheme(name: string): "light" | "dark" {
  return /(?:^|[\s_-])(?:dark|black|night|深色|暗色|夜间)(?:[\s_.-]|$)/i.test(name) ? "dark" : "light";
}
