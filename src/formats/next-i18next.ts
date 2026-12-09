import { DEFAULT_STYLE, detectStyle, parseJson } from "../core/json-text";
import { expandPluralKeys } from "../core/plurals";
import { type CellMap, type KeyId, keyId, type MessageValue, type ProjectData } from "../core/model";
import { type Fs, FsError, joinPath, normalizePath } from "../platform/fs";
import { parseState, STATE_PATH } from "../core/state-file";
import type {
  DetectResult,
  FileError,
  FormatAdapter,
  LoadedFile,
  LoadResult,
  ProjectOptions,
} from "./adapter";

const DEFAULT_LOCALES_PATH = "public/locales";
const CONFIG_NAMES = [
  "next-i18next.config.js",
  "next-i18next.config.cjs",
  "next-i18next.config.mjs",
  "next-i18next.config.ts",
];

interface StaticConfig {
  defaultLocale: string | null;
  locales: string[];
  localePath: string | null;
}

/** Static (regex-only) config parsing. The config is never evaluated. */
async function readConfig(fs: Fs, root: string): Promise<StaticConfig | null> {
  for (const name of CONFIG_NAMES) {
    const p = joinPath(root, name);
    if (!(await fs.exists(p))) continue;
    let text: string;
    try {
      text = await fs.readText(p);
    } catch {
      continue;
    }
    const dl = /defaultLocale:\s*['"]([^'"]+)/.exec(text);
    const ls = /locales:\s*\[([^\]]*)\]/.exec(text);
    const lp = /localePath:\s*['"]([^'"]+)['"]/.exec(text);
    const locales = ls ? [...ls[1].matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1]) : [];
    const rel = lp ? lp[1].replace(/^\.\//, "").replace(/\/+$/, "") : null;
    return { defaultLocale: dl ? dl[1] : null, locales, localePath: rel || null };
  }
  return null;
}

/**
 * localesPath is a folder (next-i18next's `<dir>/<locale>/<ns>.json`) or a pattern with "{locale}"
 * and optionally "{ns}", e.g. "src/i18n/{ns}/{locale}.json" or "locales/{ns}.{locale}.json".
 * A whole "{ns}/" segment may span folders ("ui/widget/en.json" -> ns "ui/widget") or be empty
 * (-> ROOT_NS); without "{ns}" every file is ROOT_NS.
 */
export const ROOT_NS = "translation"; // i18next's default namespace name
const MAX_DEPTH = 6;
const LOCALE_RE = /^[a-z]{2,3}([-_][A-Za-z0-9]{2,8})*$/;
/** Tried in order when nothing else matched; the root last since it walks the most. */
const DETECT_PATTERNS = ["locales", "src/locales", "src/i18n", "i18n", "public/locales", "translations", "src", ""].map((d) =>
  joinPath(d, "{ns}", "{locale}.json"),
);

const languageNames = new Intl.DisplayNames(["en"], { type: "language" });
/** Intl names the language, so "app.json" or "api.json" in a deep walk isn't taken for a locale. */
function isKnownLanguage(locale: string): boolean {
  const base = locale.split(/[-_]/)[0];
  try {
    return languageNames.of(base) !== base;
  } catch {
    return false;
  }
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export interface Layout {
  pattern: string;
  dir: string; // static folder before the first placeholder ("" = root)
  depth: number; // listFiles depth below dir
  re: RegExp; // matches a path relative to dir
  groups: ("locale" | "ns")[];
  strictLocale: boolean; // {locale} is in the file name, so it must look like a locale code
}

export function layoutOf(localesPath: string): Layout {
  const pattern = localesPath.includes("{locale}") ? localesPath : `${localesPath.replace(/\/+$/, "")}/{locale}/{ns}.json`;
  const segs = pattern.replace(/^\.?\//, "").split("/");
  const first = Math.max(0, segs.findIndex((x) => x.includes("{")));
  const rest = segs.slice(first).join("/");
  const groups: ("locale" | "ns")[] = [];
  const src = rest
    .split(/(\{ns\}\/|\{ns\}|\{locale\})/)
    .map((part) => {
      if (part === "{ns}/") return groups.push("ns"), "(?:(.+)/)?";
      if (part === "{ns}" || part === "{locale}") return groups.push(part === "{ns}" ? "ns" : "locale"), "([^/]+)";
      return escapeRe(part);
    })
    .join("");
  return {
    pattern,
    dir: joinPath(...segs.slice(0, first)),
    depth: rest.includes("{ns}/") ? MAX_DEPTH : segs.length - first,
    re: new RegExp(`^${src}$`),
    groups,
    strictLocale: segs[segs.length - 1].includes("{locale}"),
  };
}

/** {locale, ns} for a path relative to the layout's dir, or null when it isn't a locale file. */
function matchEntry(l: Layout, rel: string): { locale: string; ns: string } | null {
  const m = l.re.exec(rel);
  if (!m) return null;
  let locale = "";
  let ns = ROOT_NS;
  l.groups.forEach((g, i) => {
    const v = m[i + 1];
    if (g === "locale") locale ||= v;
    else if (v) ns = v;
  });
  if (!locale || (l.strictLocale && !LOCALE_RE.test(locale))) return null;
  // A {ns}/ walk (e.g. "src/{ns}/{locale}.json") meets every JSON file in the tree.
  if (l.strictLocale && l.depth === MAX_DEPTH && !isKnownLanguage(locale)) return null;
  if (rel.split("/").some((p) => p.startsWith(".") || p === "node_modules")) return null;
  return { locale, ns };
}

/** A locales path may list several locations (folders or patterns), one per line. */
export function locationsOf(localesPath: string): string[] {
  const locs = localesPath.split("\n").map((l) => l.trim()).filter(Boolean);
  return locs.length > 1 ? locs : [locs[0] ?? localesPath];
}

/**
 * Per open project (its session keeps one ProjectOptions for every load and write): namespace ->
 * the location its files were read from, set by load() when the locales path lists several.
 */
const owners = new WeakMap<ProjectOptions, Map<string, string>>();

function patternPath(localesPath: string, locale: string, ns: string, owner?: Map<string, string>): string {
  const locs = locationsOf(localesPath);
  // A namespace not read yet (new or renamed) goes to the first location with {ns} (a plain folder has one).
  const loc = locs.length === 1
    ? locs[0]
    : (owner?.get(ns) ?? locs.find((l) => layoutOf(l).groups.includes("ns")) ?? locs[0]);
  const { pattern } = layoutOf(loc);
  const p = ns === ROOT_NS ? pattern.split("{ns}/").join("") : pattern;
  return joinPath(p.split("{ns}").join(ns).split("{locale}").join(locale));
}

interface Entry {
  locale: string;
  ns: string;
  relPath: string; // relative to root
}

/**
 * Files of every location. A file two locations both match is read once; a namespace already
 * read from an earlier location is skipped and reported, so two files never fill the same cells.
 */
async function listEntries(
  fs: Fs, root: string, localesPath: string,
): Promise<{ entries: Entry[]; clashes: FileError[]; owner?: Map<string, string> }> {
  const locs = locationsOf(localesPath);
  if (locs.length === 1) return { entries: await listLocation(fs, root, locs[0]), clashes: [] };
  const entries: Entry[] = [];
  const clashes: FileError[] = [];
  const owner = new Map<string, string>();
  const seen = new Set<string>();
  for (const loc of locs) {
    for (const e of await listLocation(fs, root, loc)) {
      if (seen.has(e.relPath)) continue;
      seen.add(e.relPath);
      const first = owner.get(e.ns);
      if (first !== undefined && first !== loc) {
        clashes.push({ relPath: e.relPath, message: `Namespace "${e.ns}" is already read from ${first}, so this file is skipped.` });
        continue;
      }
      owner.set(e.ns, loc);
      entries.push(e);
    }
  }
  return { entries, clashes, owner };
}

async function listLocation(fs: Fs, root: string, location: string): Promise<Entry[]> {
  const l = layoutOf(location);
  let files: string[];
  try {
    files = await fs.listFiles(joinPath(root, l.dir), l.depth);
  } catch (err) {
    if (err instanceof FsError && err.code === "NotFound") return [];
    throw err;
  }
  const out: Entry[] = [];
  for (const f of files) {
    const hit = matchEntry(l, f);
    if (hit) out.push({ ...hit, relPath: joinPath(l.dir, f) });
  }
  return out;
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

/** Walk a parsed tree; dotted key -> {path, value}. First occurrence of a dotted key wins. */
function flatten(tree: unknown): Map<string, { path: string[]; value: unknown }> {
  const out = new Map<string, { path: string[]; value: unknown }>();
  const walk = (node: unknown, seg: string[]) => {
    if (isObj(node)) {
      for (const [k, v] of Object.entries(node)) walk(v, [...seg, k]);
      return;
    }
    if (seg.length === 0) return;
    const key = seg.join(".");
    if (!out.has(key)) out.set(key, { path: seg, value: node });
  };
  walk(tree, []);
  return out;
}

/** undefined when the file is ambiguous (e.g. only undotted top-level strings). */
function detectShape(tree: unknown): "nested" | "flat" | undefined {
  if (!isObj(tree)) return undefined;
  const entries = Object.entries(tree);
  if (entries.some(([, v]) => isObj(v))) return "nested";
  if (entries.some(([k]) => k.includes("."))) return "flat";
  return undefined;
}

function toValue(v: unknown): MessageValue {
  return typeof v === "string" ? { kind: "text", text: v } : { kind: "complex", raw: v };
}

const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

async function detect(fs: Fs, root: string): Promise<DetectResult | null> {
  const cfg = await readConfig(fs, root);
  const found = await detectAt(fs, root, cfg?.localePath ?? DEFAULT_LOCALES_PATH, cfg);
  if (found || cfg) return found;
  for (const pattern of DETECT_PATTERNS) {
    // The root is only walked when it has a <locale>.json of its own, so a code repo isn't scanned.
    const top = layoutOf("{locale}.json");
    if (!layoutOf(pattern).dir && !(await fs.listFiles(root, 1).catch(() => [])).some((f) => matchEntry(top, f))) continue;
    const d = await detectAt(fs, root, pattern);
    if (d) return d;
  }
  // Where the user pointed Retrans when nothing was detected (Find translations, Settings).
  const saved = parseState(await fs.readText(joinPath(root, STATE_PATH)).catch(() => null)).state.project.localesPath;
  return saved ? detectAt(fs, root, saved) : null;
}

/**
 * A locales path guessed from one translation file (root-relative), or null when no part of its
 * path names a language. "src/a/translation/en.json" -> "src/{ns}/{locale}.json",
 * "i18n/en/common.json" -> "i18n/{locale}/{ns}.json", "lang/messages_en.json" -> "lang/messages_{locale}.json".
 */
export function suggestPattern(relPath: string): string | null {
  const segs = normalizePath(relPath).replace(/^\/+/, "").split("/");
  const file = segs.pop() ?? "";
  if (!file.endsWith(".json")) return null;
  const name = file.slice(0, -".json".length);
  const isLocale = (s: string) => LOCALE_RE.test(s) && isKnownLanguage(s);
  // The whole first folder, so sibling features' translation folders are found too.
  if (isLocale(name)) return joinPath(segs[0] ?? "", "{ns}", "{locale}.json");
  if (segs.length && isLocale(segs[segs.length - 1])) return joinPath(...segs.slice(0, -1), "{locale}", "{ns}.json");
  const parts = name.split(/([._])/);
  const i = parts.findIndex(isLocale);
  if (i < 0) return null;
  parts[i] = "{locale}";
  return joinPath(...segs, `${parts.join("")}.json`);
}

/**
 * Detection over the layout `localesPath` describes (a folder or a pattern, see layoutOf) (root-relative). Without a
 * config, null when no files are found. Locales sorted by name; baseLocale only from the config.
 */
export async function detectAt(
  fs: Fs, root: string, localesPath: string, cfg: StaticConfig | null = null,
): Promise<DetectResult | null> {
  const { entries } = await listEntries(fs, root, localesPath);
  if (entries.length === 0 && !cfg) return null;

  const folderLocales = [...new Set(entries.map((e) => e.locale))].sort(byName);
  const locales = folderLocales.length > 0 ? folderLocales : (cfg?.locales ?? []);
  if (locales.length === 0) return null;
  const namespaces = [...new Set(entries.map((e) => e.ns))].sort(byName);
  const baseLocale = cfg?.defaultLocale && locales.includes(cfg.defaultLocale) ? cfg.defaultLocale : null;

  const perLocale = new Map<string, Set<string>>();
  for (const e of entries) {
    let text: string;
    try {
      text = await fs.readText(joinPath(root, e.relPath));
    } catch {
      continue;
    }
    const { value, error } = parseJson(text);
    if (error) continue;
    let set = perLocale.get(e.locale);
    if (!set) perLocale.set(e.locale, (set = new Set()));
    for (const k of flatten(value).keys()) set.add(keyId(e.ns, k));
  }
  const keyCount = baseLocale
    ? (perLocale.get(baseLocale)?.size ?? 0)
    : Math.max(0, ...[...perLocale.values()].map((s) => s.size));

  return { format: "next-i18next", baseLocale, locales, namespaces, localesPath, keyCount };
}

async function load(fs: Fs, root: string, opts: ProjectOptions): Promise<LoadResult> {
  const { baseLocale, localesPath } = opts;
  const { entries, clashes, owner } = await listEntries(fs, root, localesPath);
  if (owner) owners.set(opts, owner);
  else owners.delete(opts);
  const locales = [
    baseLocale,
    ...[...new Set(entries.map((e) => e.locale))].filter((l) => l !== baseLocale).sort(byName),
  ];
  const namespaces = [...new Set(entries.map((e) => e.ns))].sort(byName);

  // Base locale first, then by locale, then ns.
  const rank = (l: string) => locales.indexOf(l);
  entries.sort((a, b) => rank(a.locale) - rank(b.locale) || byName(a.ns, b.ns));

  const files: LoadedFile[] = [];
  const errors: FileError[] = [...clashes];
  const values: CellMap = new Map();
  const baseOrder: KeyId[] = [];
  const baseSeen = new Set<KeyId>();
  const otherOrder: KeyId[] = [];
  const otherSeen = new Set<KeyId>();
  const baseShape = new Map<string, "nested" | "flat">(); // ns -> shape
  const baseFiles = new Map<string, LoadedFile>();
  let firstBaseShape: "nested" | "flat" | undefined;

  for (const e of entries) {
    const abs = joinPath(root, e.relPath);
    let text = "";
    try {
      text = await fs.readText(abs);
    } catch (err) {
      errors.push({ relPath: e.relPath, message: err instanceof FsError ? err.message : String(err) });
      files.push({
        relPath: e.relPath, locale: e.locale, ns: e.ns, text, style: DEFAULT_STYLE,
        readOnly: true, shape: "nested", segIndex: new Map(),
      });
      continue;
    }
    const style = detectStyle(text);
    const { value, error } = parseJson(text);
    if (error || !isObj(value)) {
      errors.push({ relPath: e.relPath, message: error ?? "top-level value is not an object" });
      files.push({
        relPath: e.relPath, locale: e.locale, ns: e.ns, text, style,
        readOnly: true, shape: "nested", segIndex: new Map(),
      });
      continue;
    }
    const isBase = e.locale === baseLocale;
    const strict = detectShape(value);
    const shape = strict ?? baseShape.get(e.ns) ?? firstBaseShape ?? "nested";
    if (isBase) {
      baseShape.set(e.ns, shape);
      if (strict) firstBaseShape ??= strict;
    }
    const segIndex = new Map<string, string[]>();
    const baseFile = baseFiles.get(e.ns);
    if (!isBase && baseFile && !baseFile.readOnly && baseFile.shape === "nested" && shape === "nested") {
      for (const [k, p] of baseFile.segIndex) segIndex.set(k, p);
    }
    for (const [key, { path, value: leaf }] of flatten(value)) {
      segIndex.set(key, path);
      const id = keyId(e.ns, key);
      let cell = values.get(id);
      if (!cell) values.set(id, (cell = new Map()));
      cell.set(e.locale, toValue(leaf));
      if (isBase) {
        if (!baseSeen.has(id)) {
          baseSeen.add(id);
          baseOrder.push(id);
        }
      } else if (!baseSeen.has(id) && !otherSeen.has(id)) {
        otherSeen.add(id);
        otherOrder.push(id);
      }
    }
    const lf: LoadedFile = { relPath: e.relPath, locale: e.locale, ns: e.ns, text, style, readOnly: false, shape, segIndex };
    if (isBase) baseFiles.set(e.ns, lf);
    files.push(lf);
  }

  const data: ProjectData = {
    format: "next-i18next",
    root: normalizePath(root),
    baseLocale,
    locales,
    namespaces,
    keyOrder: [...baseOrder, ...otherOrder],
    values,
  };
  data.keyOrder = expandPluralKeys(data);
  return { data, files, errors };
}

/** The copyable `locales` line shown instead of editing next-i18next.config.*. */
export function localesSnippet(locales: string[]): string {
  return `locales: [${locales.map((l) => `'${l}'`).join(", ")}],`;
}

export const nextI18nextAdapter: FormatAdapter = {
  format: "next-i18next",
  detect,
  load,
  filePath: (opts, locale, ns) => patternPath(opts.localesPath, locale, ns, owners.get(opts)),
  renameNamespace(opts, from, to) {
    const owner = owners.get(opts);
    const loc = owner?.get(from);
    if (!owner || loc === undefined) return () => {};
    // `from` stays recorded, so renaming back goes to the same place.
    const prev = owner.get(to);
    owner.set(to, loc);
    return () => (prev === undefined ? owner.delete(to) : owner.set(to, prev));
  },
  jsonPath(file, key) {
    return file.segIndex.get(key) ?? (file.shape === "flat" ? [key] : key.split("."));
  },
  encode: (v) => (v.kind === "text" ? v.text : v.raw),
  /** `files` from load() are ordered base locale first, so the first parsed file is the base's. */
  newFileStyle(files) {
    const f = files.find((x) => !x.readOnly);
    return f ? { style: f.style, shape: f.shape } : { style: DEFAULT_STYLE, shape: "nested" };
  },
  async onLocalesChanged(_fs, _root, locales) {
    return { configSnippet: localesSnippet(locales) };
  },
};
