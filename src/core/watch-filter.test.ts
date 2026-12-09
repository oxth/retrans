import { describe, expect, it } from "vitest";
import { isRelevantChange, isSourceChange } from "./watch-filter";

describe("isRelevantChange (#5)", () => {
  const next = (paths: string[], root = "/p", localesPath = "public/locales") =>
    isRelevantChange(paths, { root, format: "next-i18next", localesPath });
  const para = (paths: string[], localesPath = "messages/{locale}.json") =>
    isRelevantChange(paths, { root: "/p", format: "paraglide", localesPath });

  it("next-i18next: only the locales dir and the state file", () => {
    expect(next(["/p/src/app.tsx"])).toBe(false);
    expect(next(["/p/.next/cache/x.json"])).toBe(false);
    expect(next(["/p/public/localesX/en/a.json"])).toBe(false);
    expect(next(["/p/src/app.tsx", "/p/public/locales/th/common.json"])).toBe(true);
    expect(next(["/p/public/locales"])).toBe(true);
    expect(next(["/p/public"])).toBe(true); // an ancestor moved/removed
    expect(next(["/p/.retrans/state.json"])).toBe(true);
    expect(next(["/p/.retrans/other.json"])).toBe(false);
    expect(next(["/p/project.inlang/settings.json"])).toBe(true);
    expect(next([])).toBe(false);
  });

  it("paraglide: the directory before {locale}, settings.json and state.json", () => {
    expect(para(["/p/messages/de.json"])).toBe(true);
    expect(para(["/p/src/lib/paraglide/messages.js"])).toBe(false);
    expect(para(["/p/project.inlang/settings.json"])).toBe(true);
    expect(para(["/p/i18n/de/msgs.json"], "i18n/{locale}/msgs.json")).toBe(true);
    expect(para(["/p/de.json"], "{locale}.json")).toBe(true);
    expect(para(["/p/src/x.json"], "{locale}.json")).toBe(false); // top-level *.json would match
  });

  it("normalizes Windows paths; drive letters compare case-insensitively", () => {
    const w = (paths: string[]) =>
      isRelevantChange(paths, { root: "C:\\work\\p", format: "next-i18next", localesPath: "public/locales" });
    expect(w(["c:/work/p/public/locales/en/common.json"])).toBe(true);
    expect(w(["C:\\work\\p\\public\\locales\\en\\common.json"])).toBe(true);
    expect(w(["C:/work/p/src/x.ts"])).toBe(false);
    expect(next(["/p//public/locales/en/a.json"], "/p/")).toBe(true);
  });

  it("extra exact paths (workspace meta and baseline) count", () => {
    const ws = (paths: string[]) =>
      isRelevantChange(paths, {
        root: "/p", format: "next-i18next", localesPath: ".retrans/workspace",
        extraPaths: [".retrans/workspace.json", ".retrans/source-baseline.json"],
      });
    expect(ws(["/p/.retrans/workspace.json"])).toBe(true);
    expect(ws(["/p/.retrans/source-baseline.json"])).toBe(true);
    expect(ws(["/p/.retrans/workspace/th/common.json"])).toBe(true);
    expect(ws(["/p/.retrans/other.json"])).toBe(false);
  });
});

describe("isSourceChange (workspace TS source)", () => {
  it("paths under the source dir (or its ancestors) count; for a workspace scope they are relevant", () => {
    expect(isSourceChange(["/p/src/assets/locales/button.tsx"], "/p", "src/assets/locales")).toBe(true);
    expect(isSourceChange(["/p/src/assets"], "/p", "src/assets/locales")).toBe(true);
    expect(isSourceChange(["/p/src/app.tsx"], "/p", "src/assets/locales")).toBe(false);
    expect(isSourceChange(["/p/.retrans/workspace/en/a.json"], "/p", "src/assets/locales")).toBe(false);
    // "." = the root itself, except the workspace's own files
    expect(isSourceChange(["/p/button.tsx"], "/p", ".")).toBe(true);
    expect(isSourceChange(["/p/.retrans/workspace.json"], "/p", ".")).toBe(false);
    const scope = { root: "/p", format: "next-i18next" as const, localesPath: ".retrans/workspace", sourceDir: "src/assets/locales" };
    expect(isRelevantChange(["/p/src/assets/locales/common.ts"], scope)).toBe(true);
    expect(isRelevantChange(["/p/src/app.tsx"], scope)).toBe(false);
  });
});

describe("isRelevantChange, next-i18next [<ns>/]<locale>.json layout", () => {
  it("watches the base folder, or any .json at the root", () => {
    const at = (localesPath: string, p: string) => isRelevantChange([p], { root: "/p", format: "next-i18next", localesPath });
    expect(at("src/i18n/{ns}/{locale}.json", "/p/src/i18n/ui/en.json")).toBe(true);
    expect(at("src/i18n/{ns}/{locale}.json", "/p/src/app.ts")).toBe(false);
    expect(at("{ns}/{locale}.json", "/p/ui/widget/th.json")).toBe(true);
    expect(at("{ns}/{locale}.json", "/p/readme.md")).toBe(false);
  });
});

describe("isRelevantChange, several locations", () => {
  it("counts a change in any listed location, and nothing outside them", () => {
    const at = (p: string) =>
      isRelevantChange([p], { root: "/p", format: "next-i18next", localesPath: "src/{ns}/{locale}.json\nlib/locales" });
    expect(at("/p/src/features/a/translation/en.json")).toBe(true);
    expect(at("/p/lib/locales/th/common.json")).toBe(true);
    expect(at("/p/docs/readme.md")).toBe(false);
  });
});
