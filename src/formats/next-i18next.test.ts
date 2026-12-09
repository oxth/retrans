import { describe, expect, it } from "vitest";
import { resolve } from "node:path";
import { loadFixtureDir, MemoryFs } from "../platform/memory-fs";
import { keyId } from "../core/model";
import { nextI18nextAdapter as adapter, suggestPattern } from "./next-i18next";

const fx = (name: string) => loadFixtureDir(resolve(__dirname, "../test/fixtures", name));
const R = "/project";

describe("next-i18next detect", () => {
  it("detect reads defaultLocale and locales from config statically", async () => {
    const r = await adapter.detect(fx("next-nested"), R);
    expect(r).toMatchObject({
      format: "next-i18next",
      baseLocale: "en",
      locales: ["en", "th"],
      namespaces: ["checkout", "common"],
      localesPath: "public/locales",
    });
    expect(r!.keyCount).toBeGreaterThan(0);
  });

  it("detect without config infers locales from folders and returns baseLocale null", async () => {
    const r = await adapter.detect(fx("next-flat-crlf"), R);
    expect(r!.baseLocale).toBeNull();
    expect(r!.locales).toEqual(["en", "th"]);
    expect(r!.namespaces).toEqual(["common"]);
  });

  it("detect returns null for a folder with neither config nor public/locales", async () => {
    expect(await adapter.detect(new MemoryFs({ "/project/readme.md": "x" }), R)).toBeNull();
  });
});

describe("next-i18next load", () => {
  const opts = { baseLocale: "en", localesPath: "public/locales" };

  it("load builds dotted keys, keyOrder follows base file order", async () => {
    const { data } = await adapter.load(fx("next-nested"), R, opts);
    expect(data.locales).toEqual(["en", "th"]);
    expect(data.namespaces).toEqual(["checkout", "common"]);
    expect(data.keyOrder.slice(0, 3)).toEqual([
      keyId("checkout", "pay"),
      keyId("checkout", "total"),
      keyId("common", "title"),
    ]);
    const common = data.keyOrder.filter((k) => k.startsWith("common::"));
    expect(common.indexOf(keyId("common", "nav.home"))).toBeLessThan(common.indexOf(keyId("common", "nav.about")));
    expect(common).toContain(keyId("common", "items_one"));
    expect(common).toContain(keyId("common", "lit.a.b"));
    // orphan (only in th) comes last
    expect(data.keyOrder[data.keyOrder.length - 1]).toBe(keyId("common", "orphan"));
    expect(data.values.get(keyId("common", "title"))!.get("en")).toEqual({ kind: "text", text: "Hello" });
  });

  it('load leaves untranslated th keys absent (not "")', async () => {
    const { data } = await adapter.load(fx("next-nested"), R, opts);
    expect(data.values.get(keyId("common", "nav.about"))!.has("th")).toBe(false);
    expect(data.values.get(keyId("common", "title"))!.has("th")).toBe(true);
  });

  it("flat file shape detected and jsonPath returns [key]", async () => {
    const { files } = await adapter.load(fx("next-flat-crlf"), R, opts);
    const f = files.find((x) => x.locale === "en")!;
    expect(f.shape).toBe("flat");
    expect(f.style).toEqual({ indent: "\t", eol: "\r\n", finalNewline: false });
    expect(adapter.jsonPath(f, "a.title")).toEqual(["a.title"]);
    expect(adapter.jsonPath(f, "new.key")).toEqual(["new.key"]);
  });

  it("edits a literal dotted segment in place", async () => {
    const { files } = await adapter.load(fx("next-nested"), R, opts);
    const f = files.find((x) => x.relPath === "public/locales/en/common.json")!;
    expect(f.shape).toBe("nested");
    expect(adapter.jsonPath(f, "lit.a.b")).toEqual(["lit", "a.b"]);
    expect(adapter.jsonPath(f, "nav.home")).toEqual(["nav", "home"]);
    expect(adapter.jsonPath(f, "brand.new")).toEqual(["brand", "new"]);
  });

  it("literal dotted path is kept for locales lacking the key", async () => {
    const { files } = await adapter.load(fx("next-nested"), R, opts);
    const th = files.find((x) => x.relPath === "public/locales/th/common.json")!;
    expect(adapter.jsonPath(th, "lit.a.b")).toEqual(["lit", "a.b"]);
  });

  it("an ambiguous base file does not decide the project shape", async () => {
    const fs = new MemoryFs({
      "/project/public/locales/en/b.json": '{"pay":"x"}',
      "/project/public/locales/en/a.json": '{"k.l":"x"}',
    });
    const { files } = await adapter.load(fs, R, opts);
    expect(files.find((f) => f.ns === "b")!.shape).toBe("flat");
  });

  it("malformed file is reported and never written", async () => {
    const fs = fx("next-broken");
    const { errors, files, data } = await adapter.load(fs, R, opts);
    expect(errors.map((e) => e.relPath)).toEqual(["public/locales/th/common.json"]);
    expect(files.find((f) => f.relPath === "public/locales/th/common.json")!.readOnly).toBe(true);
    expect(files.find((f) => f.relPath === "public/locales/en/common.json")!.readOnly).toBe(false);
    expect(data.values.get(keyId("common", "title"))!.has("th")).toBe(false);
    expect(data.values.get(keyId("checkout", "pay"))!.get("en")).toBeDefined();
    expect(fs.writes).toEqual([]);
  });

  it("encode returns string for text and raw for complex", () => {
    expect(adapter.encode({ kind: "text", text: "a" })).toBe("a");
    expect(adapter.encode({ kind: "complex", raw: [1] })).toEqual([1]);
  });

  it("non-string leaves load as complex", async () => {
    const fs = new MemoryFs({
      "/project/public/locales/en/c.json": '{"n": 3, "l": ["a"], "s": "x"}',
    });
    const { data } = await adapter.load(fs, R, opts);
    expect(data.values.get(keyId("c", "n"))!.get("en")).toEqual({ kind: "complex", raw: 3 });
    expect(data.values.get(keyId("c", "l"))!.get("en")).toEqual({ kind: "complex", raw: ["a"] });
  });

  it("filePath and newFileStyle", async () => {
    expect(adapter.filePath(opts, "ja", "common")).toBe("public/locales/ja/common.json");
    const { files } = await adapter.load(fx("next-flat-crlf"), R, opts);
    expect(adapter.newFileStyle(files)).toMatchObject({ shape: "flat", style: { indent: "\t", eol: "\r\n" } });
    expect(adapter.newFileStyle([])).toMatchObject({ shape: "nested", style: { indent: "  " } });
  });
});

describe("next-i18next onLocalesChanged", () => {
  it("onLocalesChanged returns snippet and writes nothing", async () => {
    const fs = fx("next-nested");
    const r = await adapter.onLocalesChanged(fs, R, ["en", "th", "ja"]);
    expect(r).toEqual({ configSnippet: "locales: ['en', 'th', 'ja']," });
    expect(fs.writes).toEqual([]);
  });
});

describe("next-i18next [<ns>/]<locale>.json layout", () => {
  const files = {
    "/project/en.json": '{ "a": { "b": "Hi" } }',
    "/project/th.json": '{ "a": { "b": "สวัสดี" } }',
    "/project/ui/widget/en.json": '{ "x": "X" }',
    "/project/ui/widget/th.json": '{ "x": "เอ็กซ์" }',
    "/project/package.json": "{}",
  };

  it("detects locale-named files at the root, folders as namespaces", async () => {
    const r = await adapter.detect(new MemoryFs(files), R);
    expect(r).toMatchObject({ localesPath: "{ns}/{locale}.json", locales: ["en", "th"], namespaces: ["translation", "ui/widget"], keyCount: 2 });
  });

  it("loads cells and maps namespaces back to their files", async () => {
    const opts = { baseLocale: "en", localesPath: "{ns}/{locale}.json" };
    const { data, errors } = await adapter.load(new MemoryFs(files), R, opts);
    expect(errors).toEqual([]);
    expect(data.values.get(keyId("ui/widget", "x"))?.get("th")).toEqual({ kind: "text", text: "เอ็กซ์" });
    expect(adapter.filePath(opts, "th", "translation")).toBe("th.json");
    expect(adapter.filePath(opts, "ja", "ui/widget")).toBe("ui/widget/ja.json");
    expect(adapter.filePath({ baseLocale: "en", localesPath: "src/i18n/{ns}/{locale}.json" }, "en", "home")).toBe("src/i18n/home/en.json");
  });

  it("finds the layout under src/i18n", async () => {
    const r = await adapter.detect(new MemoryFs({ "/project/src/i18n/en.json": '{"k":"v"}', "/project/src/i18n/pt-BR.json": "{}" }), R);
    expect(r).toMatchObject({ localesPath: "src/i18n/{ns}/{locale}.json", locales: ["en", "pt-BR"] });
  });

  it("finds per-feature translation folders under src, skipping JSON that isn't a language", async () => {
    const fs = new MemoryFs({
      "/project/src/features/widget/translation/en.json": '{"a":"A"}',
      "/project/src/features/widget/translation/th.json": '{"a":"ก"}',
      "/project/src/features/iot/translation/ui/widget-sidebar/en.json": '{"b":"B"}',
      "/project/src/config/app.json": "{}",
      "/project/src/data/api.json": "{}",
    });
    const r = await adapter.detect(fs, R);
    expect(r).toMatchObject({ localesPath: "src/{ns}/{locale}.json", locales: ["en", "th"] });
    expect(r!.namespaces).toEqual(["features/iot/translation/ui/widget-sidebar", "features/widget/translation"]);
  });
});

describe("next-i18next custom file patterns", () => {
  it("loads <ns>.<locale>.json and writes new files the same way", async () => {
    const fs = new MemoryFs({
      "/project/locales/home.en.json": '{ "t": "Home" }',
      "/project/locales/home.th.json": '{ "t": "หน้าแรก" }',
      "/project/locales/readme.md": "x",
    });
    const opts = { baseLocale: "en", localesPath: "locales/{ns}.{locale}.json" };
    const { data } = await adapter.load(fs, R, opts);
    expect(data.locales).toEqual(["en", "th"]);
    expect(data.namespaces).toEqual(["home"]);
    expect(data.values.get(keyId("home", "t"))?.get("th")).toEqual({ kind: "text", text: "หน้าแรก" });
    expect(adapter.filePath(opts, "ja", "home")).toBe("locales/home.ja.json");
  });

  it("without {ns}, every file is one namespace", async () => {
    const fs = new MemoryFs({ "/project/i18n/messages_en.json": '{ "a": "A" }', "/project/i18n/messages_th.json": "{}" });
    const opts = { baseLocale: "en", localesPath: "i18n/messages_{locale}.json" };
    const { data } = await adapter.load(fs, R, opts);
    expect(data.namespaces).toEqual(["translation"]);
    expect(adapter.filePath(opts, "th", "translation")).toBe("i18n/messages_th.json");
  });

  it("a plain folder still means <locale>/<ns>.json", () => {
    expect(adapter.filePath({ baseLocale: "en", localesPath: "public/locales" }, "th", "common")).toBe("public/locales/th/common.json");
  });
});

describe("next-i18next several locations", () => {
  const files = {
    "/project/src/a/translation/en.json": '{"x":"X"}',
    "/project/src/a/translation/th.json": '{"x":"เอ็กซ์"}',
    "/project/lib/locales/en/common.json": '{"c":"C"}',
    "/project/lib/locales/th/common.json": '{"c":"ค"}',
  };
  const opts = { baseLocale: "en", localesPath: "src/{ns}/{locale}.json\nlib/locales" };

  it("loads every location; a namespace already read from an earlier one is skipped and reported", async () => {
    const fs = new MemoryFs({ ...files, "/project/src/common/en.json": '{"dup":"D"}' });
    const { data, errors } = await adapter.load(fs, R, opts);
    expect(data.namespaces).toEqual(["a/translation", "common"]);
    expect(data.values.get(keyId("a/translation", "x"))?.get("th")).toEqual({ kind: "text", text: "เอ็กซ์" });
    expect(data.values.has(keyId("common", "c"))).toBe(false);
    expect(data.values.get(keyId("common", "dup"))?.get("en")).toEqual({ kind: "text", text: "D" });
    expect(errors.map((e) => e.relPath)).toEqual(["lib/locales/en/common.json", "lib/locales/th/common.json"]);
    expect(errors[0].message).toContain('Namespace "common" is already read from src/{ns}/{locale}.json');
  });

  it("writes a namespace back to the location it came from; a new one to the first location with {ns}", async () => {
    await adapter.load(new MemoryFs(files), R, opts);
    expect(adapter.filePath(opts, "ja", "common")).toBe("lib/locales/ja/common.json");
    expect(adapter.filePath(opts, "ja", "a/translation")).toBe("src/a/translation/ja.json");
    expect(adapter.filePath(opts, "en", "brand-new")).toBe("src/brand-new/en.json");
  });

  it("remembers where a namespace came from per project, even when two projects share the same path text", async () => {
    const a = { ...opts };
    const b = { ...opts };
    await adapter.load(new MemoryFs(files), R, a); // common lives in lib/locales
    await adapter.load(new MemoryFs({ "/project/src/common/en.json": '{"c":"C"}', "/project/lib/locales/en/x.json": "{}" }), R, b);
    expect(adapter.filePath(a, "ja", "common")).toBe("lib/locales/ja/common.json");
    expect(adapter.filePath(b, "ja", "common")).toBe("src/common/ja.json");
  });

  it("detect falls back to the locales path saved in .retrans/state.json", async () => {
    const saved = "app/{ns}/{locale}.json";
    const fs = new MemoryFs({
      "/project/app/a/en.json": '{"x":"X"}',
      "/project/app/a/th.json": '{"x":"X"}',
      "/project/.retrans/state.json": JSON.stringify({ version: 1, project: { localesPath: saved }, entries: {} }),
    });
    expect(await adapter.detect(fs, R)).toMatchObject({ localesPath: saved, locales: ["en", "th"] });
    expect(await adapter.detect(new MemoryFs({ "/project/app/a/en.json": "{}" }), R)).toBeNull();
  });
});

describe("suggestPattern", () => {
  it.each([
    ["src/features/widget/translation/en.json", "src/{ns}/{locale}.json"],
    ["en.json", "{ns}/{locale}.json"],
    ["src/lib/i18n/locales/th/common.json", "src/lib/i18n/locales/{locale}/{ns}.json"],
    ["i18n/messages_pt-BR.json", "i18n/messages_{locale}.json"],
    ["locales/common.en.json", "locales/common.{locale}.json"],
    ["src/config/app.json", null],
    ["src/en.yaml", null],
  ])("%s -> %s", (rel, want) => expect(suggestPattern(rel)).toBe(want));
});
