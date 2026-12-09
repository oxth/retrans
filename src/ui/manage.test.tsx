/** Key/language management, saving, conflicts. Same jsdom virtualizer stubs as views.test.tsx. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { resolve } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const prefs = vi.hoisted(() => new Map<string, unknown>());
const win = vi.hoisted(() => ({
  handler: null as null | ((e: { preventDefault(): void }) => void),
  destroy: vi.fn(async () => {}),
  exit: vi.fn(async () => {}),
}));
vi.mock("@tauri-apps/plugin-process", () => ({ exit: win.exit }));
vi.mock("@tauri-apps/api/path", () => ({ appDataDir: vi.fn(async () => "/appdata") }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    onCloseRequested: async (h: (e: { preventDefault(): void }) => void) => {
      win.handler = h;
      return () => {};
    },
    destroy: win.destroy,
  }),
}));
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(async () => ({
    get: async (k: string) => prefs.get(k),
    set: async (k: string, v: unknown) => void prefs.set(k, v),
    save: async () => {},
  })),
}));
vi.mock("../platform/watch", () => ({ watchDir: vi.fn(async () => async () => {}) }));
// No Tauri runtime in tests: stub the update check and the native MT calls App makes on mount.
vi.mock("../platform/updates", () => ({ checkForUpdate: vi.fn(async () => null) }));
vi.mock("../platform/mt", () => ({
  mtNative: {
    modelsDir: vi.fn(async () => "/models"),
    status: vi.fn(async () => []),
    startDownload: vi.fn(async () => {}),
    pause: vi.fn(async () => {}),
    cancel: vi.fn(async () => {}),
    deleteModel: vi.fn(async () => {}),
    unload: vi.fn(async () => {}),
    onDownload: vi.fn(async () => () => {}),
  },
  tauriEngine: { generate: vi.fn(), cancel: vi.fn() },
  pickGgufFile: vi.fn(async () => null),
}));

import { journalPath } from "../core/recovery";
import type { ProjectSession } from "../core/session";
import { detectProject } from "../formats/detect";
import { MemoryFs, loadFixtureDir } from "../platform/memory-fs";
import App from "../App";
import { AppShell } from "./AppShell";
import { UnsavedPrompt } from "./UnsavedPrompt";
import { useApp } from "./store";

const FIX = resolve(__dirname, "../test/fixtures") + "/";
const TH = "/project/public/locales/th/common.json";

beforeAll(() => {
  const isRow = (el: Element) => el.hasAttribute("data-index");
  const rect = (el: Element) => (isRow(el) ? { w: 1000, h: 40 } : { w: 1000, h: 1000 });
  HTMLElement.prototype.getBoundingClientRect = function () {
    const { w, h } = rect(this);
    return { x: 0, y: 0, top: 0, left: 0, right: w, bottom: h, width: w, height: h, toJSON() {} } as DOMRect;
  };
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get() { return rect(this).h; } });
  Object.defineProperty(Element.prototype, "clientHeight", { configurable: true, get() { return rect(this).h; } });
  Object.defineProperty(Element.prototype, "clientWidth", { configurable: true, get() { return rect(this).w; } });
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", { configurable: true, get() { return rect(this).w; } });
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
});

async function open(fs: MemoryFs, shell: "shell" | "app" = "shell"): Promise<ProjectSession> {
  await useApp.getState().closeProject();
  useApp.setState({ fs });
  const d = (await detectProject(fs, "/project"))!;
  await useApp.getState().openProject("/project", d, { baseLocale: d.baseLocale ?? "en", localesPath: d.localesPath });
  render(
    shell === "app" ? (
      <App />
    ) : (
      <>
        <AppShell />
        <UnsavedPrompt />
      </>
    ),
  );
  return useApp.getState().session!;
}
const nested = () => loadFixtureDir(FIX + "next-nested");
const rowEl = (id: string) => document.querySelector(`[data-row="${id}"]`) as HTMLElement | null;

beforeEach(() => {
  prefs.clear();
  win.handler = null;
  win.destroy.mockClear();
  win.exit.mockClear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("keys", () => {
  it("Add key: switching Single / Plural keeps what was typed", async () => {
    await open(nested());
    await userEvent.click(screen.getByRole("button", { name: "Add key" }));
    const dlg = screen.getByRole("dialog", { name: "Add key" });
    const kind = within(within(dlg).getByRole("radiogroup", { name: "Text type" }));
    await userEvent.type(within(dlg).getByLabelText("Base text"), "Items");
    await userEvent.click(kind.getByRole("radio", { name: "Plural" }));
    expect(within(dlg).getByLabelText("Base text, Other form")).toHaveValue("Items");
    expect(within(dlg).getByLabelText("Base text, One form")).toHaveValue("");
    await userEvent.type(within(dlg).getByLabelText("Base text, Other form"), "!");
    await userEvent.click(kind.getByRole("radio", { name: "Single" }));
    expect(within(dlg).getByLabelText("Base text")).toHaveValue("Items!");
  });

  it("Add key with Plural asks for each form of the base language and explains how it's used", async () => {
    const s = await open(nested());
    await userEvent.click(screen.getByRole("button", { name: "Add key" }));
    const dlg = screen.getByRole("dialog", { name: "Add key" });
    await userEvent.type(within(dlg).getByLabelText("Key"), "cart.items");
    await userEvent.click(within(within(dlg).getByRole("radiogroup", { name: "Text type" })).getByRole("radio", { name: "Plural" }));
    expect(within(dlg).queryByLabelText("Base text")).toBeNull();
    expect(dlg).toHaveTextContent("One · 1");
    expect(dlg).toHaveTextContent("Other · 0, 2, 3, …");
    expect(dlg).toHaveTextContent('t("cart.items", { count })');
    await userEvent.type(within(dlg).getByLabelText("Base text, One form"), "{{{{count}} item"); // `{` is doubled for userEvent
    await userEvent.click(within(dlg).getByRole("button", { name: "Add" }));
    expect(within(dlg).getByRole("alert")).toHaveTextContent("Fill in every form (One, Other).");
    await userEvent.type(within(dlg).getByLabelText("Base text, Other form"), "{{{{count}} items");
    await userEvent.click(within(dlg).getByRole("button", { name: "Add" }));
    expect(s.value("checkout::cart.items_one", "en")).toEqual({ kind: "text", text: "{{count}} item" }); // the first namespace
    expect(s.value("checkout::cart.items_other", "en")).toEqual({ kind: "text", text: "{{count}} items" });
  });

  it("add key dialog shows prefix collision error", async () => {
    const s = await open(nested());
    await userEvent.click(screen.getByRole("button", { name: "Add key" }));
    const dlg = screen.getByRole("dialog", { name: "Add key" });
    await userEvent.selectOptions(within(dlg).getByLabelText("Namespace"), "common");
    await userEvent.type(within(dlg).getByLabelText("Key"), "nav.home.sub");
    await userEvent.type(within(dlg).getByLabelText("Base text"), "Sub");
    await userEvent.click(within(dlg).getByRole("button", { name: "Add" }));
    expect(await within(dlg).findByText(/Conflicts with existing key nav\.home/)).toBeInTheDocument();
    expect(s.data.keyOrder).not.toContain("common::nav.home.sub");

    await userEvent.clear(within(dlg).getByLabelText("Key"));
    await userEvent.type(within(dlg).getByLabelText("Key"), "title");
    await userEvent.click(within(dlg).getByRole("button", { name: "Add" }));
    expect(await within(dlg).findByText("Key already exists")).toBeInTheDocument();

    await userEvent.clear(within(dlg).getByLabelText("Key"));
    await userEvent.type(within(dlg).getByLabelText("Key"), "brand.new");
    await userEvent.click(within(dlg).getByRole("button", { name: "Add" }));
    expect(screen.queryByRole("dialog", { name: "Add key" })).toBeNull();
    expect(s.value("common::brand.new", "en")).toEqual({ kind: "text", text: "Sub" });
    await waitFor(() => expect(rowEl("common::brand.new")).not.toBeNull());
  });

  it("rename and delete update the views", async () => {
    const s = await open(nested());
    await userEvent.click(within(rowEl("common::only_en")!).getByRole("button", { name: "Actions for only_en" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Rename" }));
    const dlg = screen.getByRole("dialog", { name: "Rename key" });
    await userEvent.clear(within(dlg).getByLabelText("New key"));
    await userEvent.type(within(dlg).getByLabelText("New key"), "nav.home.x");
    await userEvent.click(within(dlg).getByRole("button", { name: "Rename" }));
    expect(await within(dlg).findByText(/Conflicts with existing key nav\.home/)).toBeInTheDocument();
    await userEvent.clear(within(dlg).getByLabelText("New key"));
    await userEvent.type(within(dlg).getByLabelText("New key"), "renamed");
    await userEvent.click(within(dlg).getByRole("button", { name: "Rename" }));
    await waitFor(() => expect(rowEl("common::renamed")).not.toBeNull());
    expect(rowEl("common::only_en")).toBeNull();
    expect(s.value("common::renamed", "en")).toEqual({ kind: "text", text: "English only" });

    await userEvent.click(within(rowEl("common::title")!).getByRole("button", { name: "Actions for title" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
    const del = screen.getByRole("dialog", { name: "Delete key" });
    expect(del).toHaveTextContent("2 languages");
    await userEvent.click(within(del).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(rowEl("common::title")).toBeNull());
    expect(s.data.keyOrder).not.toContain("common::title");
  });

  it("renaming a plural row renames the whole group", async () => {
    const s = await open(nested());
    await userEvent.click(within(rowEl("common::items_one")!).getByRole("button", { name: "Actions for items_one" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Rename" }));
    const dlg = screen.getByRole("dialog", { name: "Rename key" });
    const input = within(dlg).getByLabelText("New key");
    expect(input).toHaveValue("items");
    await userEvent.clear(input);
    await userEvent.type(input, "things");
    await userEvent.click(within(dlg).getByRole("button", { name: "Rename" }));
    await waitFor(() => expect(rowEl("common::things_other")).not.toBeNull());
    expect(s.data.keyOrder).toContain("common::things_one");
    expect(s.data.keyOrder).not.toContain("common::items_one");
  });
});

describe("languages", () => {
  it("languages can be put in any order after the base: the columns follow, the order is saved, Sort A–Z undoes it", async () => {
    const s = await open(nested());
    act(() => s.addLanguage("de"));
    expect(s.displayLocales()).toEqual(["en", "de", "th"]);
    await userEvent.click(screen.getByRole("button", { name: "Languages" }));
    // Keyboard: the grip has focus, ↑ / ↓ move it (↑ at the top does nothing), and the move is announced.
    const grip = screen.getByRole("button", { name: /^Reorder German \(de\), position 2 of 3/ });
    grip.focus();
    await userEvent.keyboard("{ArrowUp}");
    expect(s.displayLocales()).toEqual(["en", "de", "th"]);
    await userEvent.keyboard("{ArrowDown}");
    expect(screen.getByText("German (de) moved to position 3 of 3.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Reorder German \(de\), position 3 of 3/ })).toHaveFocus();
    expect(s.displayLocales()).toEqual(["en", "th", "de"]);
    expect(s.state.project.localeOrder).toEqual(["th", "de"]);
    // A language added later goes at the end; the base never moves.
    act(() => s.addLanguage("ja"));
    expect(s.displayLocales()).toEqual(["en", "th", "de", "ja"]);
    expect(screen.queryByRole("button", { name: /^Reorder English/ })).toBeNull();
    // The Translations view shows them in that order.
    await userEvent.click(screen.getByRole("button", { name: "Translations" }));
    const row = document.querySelector<HTMLElement>("[data-row]")!;
    expect([...row.querySelectorAll<HTMLElement>("[data-locale]")].map((c) => c.dataset.locale)).toEqual(["en", "th", "de", "ja"]);
    // Back on Languages, Sort A–Z goes back to the usual order.
    await userEvent.click(screen.getByRole("button", { name: "Languages" }));
    await userEvent.click(screen.getByRole("button", { name: "Sort A–Z" }));
    expect(s.state.project.localeOrder).toBeUndefined();
    expect(s.displayLocales()).toEqual(["en", "de", "ja", "th"]);
  });

  it("a language can be dragged by its grip to a new place", async () => {
    const s = await open(nested());
    act(() => s.addLanguage("de"));
    act(() => s.addLanguage("ja")); // order: en (base), de, ja, th
    await userEvent.click(screen.getByRole("button", { name: "Languages" }));
    // jsdom has no layout: each draggable row is 40 px tall, one under the other.
    const rows = [...document.querySelectorAll<HTMLElement>("[data-lang-row]")];
    rows.forEach((el, i) => {
      el.getBoundingClientRect = () => ({ top: i * 40, height: 40, left: 0, width: 600, right: 600, bottom: i * 40 + 40, x: 0, y: i * 40, toJSON() {} }) as DOMRect;
    });
    const grip = rows[0].querySelector<HTMLElement>('[title="Drag to reorder"]')!; // de
    fireEvent.pointerDown(grip, { button: 0, clientY: 20 });
    fireEvent.pointerMove(window, { clientY: 105 }); // de's middle at 105: past ja (60) and th (100)
    // de's place is an empty gap and a lifted copy follows the pointer; ja and th glide up into the gap.
    expect(rows[0].style.opacity).toBe("0");
    expect(rows[1].style.transform).toBe("translateY(-40px)");
    expect(rows[2].style.transform).toBe("translateY(-40px)");
    fireEvent.pointerUp(window);
    expect(s.displayLocales()).toEqual(["en", "ja", "th", "de"]);
    expect(s.state.project.localeOrder).toEqual(["ja", "th", "de"]);
  });

  it("adding a next-i18next language shows the copyable snippet", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const s = await open(nested());
    await userEvent.click(screen.getByRole("button", { name: "Languages" }));
    expect(screen.queryByRole("button", { name: "Remove en" })).toBeNull(); // the base can't be removed: no button
    await userEvent.click(screen.getByRole("button", { name: "Add language" }));
    const dlg = screen.getByRole("dialog", { name: "Add language" });
    await userEvent.type(within(dlg).getByLabelText("Language"), "fr");
    await userEvent.click(within(dlg).getByRole("radio", { name: /^fr(?!-)/ }));
    await userEvent.click(within(dlg).getByRole("button", { name: "Add" }));
    expect(s.data.locales).toContain("fr");
    expect(await screen.findByText("Update your next-i18next config:")).toBeInTheDocument();
    expect(screen.getByTestId("config-snippet").textContent).toMatch(/'fr'/);
    await userEvent.click(screen.getByRole("button", { name: "Copy" }));
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining("fr"));

    await userEvent.click(screen.getByRole("button", { name: "Remove fr" }));
    await userEvent.click(within(screen.getByRole("dialog", { name: "Remove language" })).getByRole("button", { name: "Remove" }));
    expect(s.data.locales).not.toContain("fr");
  });

  it("a language can be added from the Translations view: Languages menu → Add language…, with the config line in the dialog", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const s = await open(nested());
    await userEvent.click(screen.getByRole("button", { name: "Visible languages" }));
    await userEvent.click(screen.getByRole("button", { name: "Add language…" }));
    const dlg = screen.getByRole("dialog", { name: "Add language" });
    await userEvent.type(within(dlg).getByLabelText("Language"), "fr");
    await userEvent.click(within(dlg).getByRole("radio", { name: /^fr(?!-)/ }));
    await userEvent.click(within(dlg).getByRole("button", { name: "Add" }));
    expect(s.data.locales).toContain("fr");
    // Still on Translations: the dialog says what to change in the config, with Copy.
    expect(within(dlg).getByRole("status")).toHaveTextContent(/Added French \(fr\)/);
    expect(within(dlg).getByText(/'fr'/)).toBeInTheDocument();
    await userEvent.click(within(dlg).getByRole("button", { name: "Copy" }));
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining("fr"));
    await userEvent.click(within(dlg).getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("dialog", { name: "Add language" })).toBeNull();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Translations");
    // The new language shows straight away, with every cell missing.
    expect(document.querySelectorAll('[data-locale="fr"][data-cell="missing"]').length).toBeGreaterThan(0);
  });

  it("namespaces: explained, listed with their key counts and files, and one can be added (Enter works)", async () => {
    const s = await open(nested());
    await userEvent.click(screen.getByRole("button", { name: "Languages" }));
    const section = screen.getByRole("region", { name: "Namespaces" });
    expect(section).toHaveTextContent(/one JSON file per language/);
    const list = within(section).getByRole("list", { name: "Namespaces" });
    const common = s.data.keyOrder.filter((id) => id.startsWith("common::")).length;
    expect(list).toHaveTextContent(`common`);
    expect(list).toHaveTextContent(`${common} keys`);
    expect(list).toHaveTextContent("public/locales/<language>/common.json");
    await userEvent.click(screen.getByRole("button", { name: "Add namespace" })); // empty: disabled, nothing added
    expect(s.data.namespaces).not.toContain("");
    await userEvent.type(screen.getByLabelText("New namespace"), "footer{Enter}");
    expect(s.data.namespaces).toContain("footer");
    expect(within(list).getByText("No keys yet")).toBeInTheDocument();
  });

  it("a namespace can be renamed in place (with a warning about code) and deleted after confirming", async () => {
    const s = await open(nested());
    await userEvent.click(screen.getByRole("button", { name: "Languages" }));
    await userEvent.click(screen.getByRole("button", { name: "Rename checkout" }));
    expect(within(screen.getByRole("list", { name: "Namespaces" })).getByText(/useTranslation\("checkout"\)/)).toBeInTheDocument();
    const box = screen.getByLabelText("New name for checkout");
    await userEvent.clear(box);
    await userEvent.type(box, "payment{Enter}");
    expect(s.data.namespaces).toEqual(["common", "payment"]);
    expect(s.data.keyOrder).toContain("payment::pay");

    await userEvent.click(screen.getByRole("button", { name: "Delete payment" }));
    const dlg = screen.getByRole("dialog", { name: "Delete namespace" });
    expect(dlg).toHaveTextContent(/and its 2 keys/);
    await userEvent.click(within(dlg).getByRole("button", { name: "Cancel" }));
    expect(s.data.namespaces).toContain("payment");
    await userEvent.click(screen.getByRole("button", { name: "Delete payment" }));
    await userEvent.click(within(screen.getByRole("dialog", { name: "Delete namespace" })).getByRole("button", { name: "Delete" }));
    expect(s.data.namespaces).toEqual(["common"]);
    // The last one stays: deleting it explains why.
    await userEvent.click(screen.getByRole("button", { name: "Delete common" }));
    await userEvent.click(within(screen.getByRole("dialog", { name: "Delete namespace" })).getByRole("button", { name: "Delete" }));
    expect(screen.getByRole("alert")).toHaveTextContent(/at least one/);
    expect(s.data.namespaces).toEqual(["common"]);
  });
});

describe("saving", () => {
  it("Cmd+S saves and clears the unsaved dot", async () => {
    const fs = nested();
    const s = await open(fs);
    expect(screen.queryByText("Unsaved")).toBeNull();
    act(() => s.setText("common::title", "th", "ใหม่"));
    expect(screen.getByText("Unsaved")).toBeInTheDocument();
    await userEvent.keyboard("{Meta>}s{/Meta}");
    await waitFor(() => expect(screen.queryByText("Unsaved")).toBeNull());
    expect(JSON.parse(await fs.readText(TH)).title).toBe("ใหม่");
  });

  it("Cmd+S with nothing dirty is a no-op", async () => {
    const fs = nested();
    await open(fs);
    fs.writes.length = 0;
    await userEvent.keyboard("{Meta>}s{/Meta}");
    expect(fs.writes).toEqual([]);
  });

  it("stale save opens ConflictDialog and resolving then saving writes both changes", async () => {
    const fs = nested();
    const s = await open(fs);
    act(() => {
      s.setText("common::title", "th", "MINE");
      s.setText("common::nav.about", "th", "ABOUT-MINE");
    });
    await fs.writeTextAtomic(
      TH,
      JSON.stringify({ title: "THEIRS", nav: { home: "หน้าแรก" }, orphan: "เศษ", extra: "EXTRA" }, null, 2) + "\n",
    );
    await userEvent.keyboard("{Meta>}s{/Meta}");
    const dlg = await screen.findByRole("dialog", { name: "Resolve conflicts" });
    expect(within(dlg).getByText("MINE")).toBeInTheDocument();
    expect(within(dlg).getByText("THEIRS")).toBeInTheDocument();
    await userEvent.click(within(dlg).getByRole("button", { name: "Keep every left-hand version" }));
    expect(screen.queryByRole("dialog", { name: "Resolve conflicts" })).toBeNull();
    expect(useApp.getState().conflicts).toEqual([]);
    await userEvent.keyboard("{Meta>}s{/Meta}");
    await waitFor(() => expect(screen.queryByText("Unsaved")).toBeNull());
    const out = JSON.parse(await fs.readText(TH));
    expect(out.title).toBe("MINE");
    expect(out.nav.about).toBe("ABOUT-MINE");
    expect(out.extra).toBe("EXTRA");
  });

  it("per-conflict Theirs resolves just that one", async () => {
    const fs = nested();
    const s = await open(fs);
    act(() => s.setText("common::title", "th", "MINE"));
    // "Theirs" takes the current disk value, so the conflict has to be a real one.
    const orig = JSON.parse(await fs.readText(TH));
    await fs.writeTextAtomic(TH, JSON.stringify({ ...orig, title: "THEIRS" }, null, 2) + "\n");
    await act(async () => void (await useApp.getState().save()));
    const dlg = await screen.findByRole("dialog", { name: "Resolve conflicts" });
    await userEvent.click(within(dlg).getByRole("button", { name: /^Keep version (on disk|in the source files|from Figma)$/ }));
    expect(s.value("common::title", "th")).toEqual({ kind: "text", text: "THEIRS" });
    expect(useApp.getState().conflicts).toEqual([]);
  });

  it("read-only write errors surface in the error banner", async () => {
    const fs = nested();
    const s = await open(fs);
    act(() => s.setText("common::title", "th", "X"));
    vi.spyOn(fs, "writeTextAtomic").mockRejectedValue(new Error("disk full"));
    await userEvent.keyboard("{Meta>}s{/Meta}");
    expect(await screen.findByRole("alert")).toHaveTextContent(/disk full/);
  });
});

describe("journal and closing", () => {
  it("writes a debounced journal while dirty and clears it after saving", async () => {
    const fs = nested();
    const s = await open(fs);
    const path = journalPath("/appdata", "/project");
    vi.useFakeTimers({ shouldAdvanceTime: false });
    act(() => s.setText("common::title", "th", "J1"));
    act(() => s.setText("common::title", "th", "J2"));
    await vi.advanceTimersByTimeAsync(900);
    expect(await fs.exists(path)).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    expect(await fs.exists(path)).toBe(true);
    expect(await fs.readText(path)).toContain("J2");
    vi.useRealTimers();
    await act(() => useApp.getState().save());
    expect(await fs.exists(path)).toBe(false);
  });

  const blockSave = () =>
    act(() => useApp.setState({ conflicts: [{ id: "common::title", locale: "th", mine: { kind: "text", text: "W" } }] }));

  it("closing the project right after an edit saves it and closes without asking", async () => {
    const fs = nested();
    const s = await open(fs);
    act(() => s.setText("common::title", "th", "Z"));
    await act(async () => void useApp.getState().requestClose("project"));
    await waitFor(() => expect(useApp.getState().session).toBeNull());
    expect(screen.queryByRole("dialog", { name: "Unsaved changes" })).toBeNull();
    expect(JSON.parse(await fs.readText(TH)).title).toBe("Z");
  });

  it("closing the project with changes that can't be saved asks Save / Discard / Cancel", async () => {
    const fs = nested();
    const s = await open(fs);
    act(() => s.setText("common::title", "th", "Z"));
    blockSave();
    await act(async () => void useApp.getState().requestClose("project"));
    const dlg = await screen.findByRole("dialog", { name: "Unsaved changes" });
    await userEvent.click(within(dlg).getByRole("button", { name: "Cancel" }));
    expect(useApp.getState().session).toBe(s);
    await act(async () => void useApp.getState().requestClose("project"));
    await userEvent.click(within(await screen.findByRole("dialog", { name: "Unsaved changes" })).getByRole("button", { name: "Don't save" }));
    await waitFor(() => expect(useApp.getState().session).toBeNull());
    expect(JSON.parse(await fs.readText(TH)).title).toBe("สวัสดี");
  });

  it("window close right after an edit saves it and quits without asking", async () => {
    const fs = nested();
    const s = await open(fs, "app");
    await waitFor(() => expect(win.handler).not.toBeNull());
    const clean = { preventDefault: vi.fn() };
    win.handler!(clean);
    expect(clean.preventDefault).not.toHaveBeenCalled();
    act(() => s.setText("common::title", "th", "W"));
    const e = { preventDefault: vi.fn() };
    win.handler!(e);
    expect(e.preventDefault).toHaveBeenCalled();
    await waitFor(() => expect(win.exit).toHaveBeenCalledWith(0));
    expect(screen.queryByRole("dialog", { name: "Unsaved changes" })).toBeNull();
    expect(JSON.parse(await fs.readText(TH)).title).toBe("W");
  });

  it("window close: Discard on changes that can't be saved clears the journal and quits", async () => {
    const fs = nested();
    const s = await open(fs, "app");
    await waitFor(() => expect(win.handler).not.toBeNull());
    const path = journalPath("/appdata", "/project");
    await fs.writeTextAtomic(path, "{}");
    act(() => s.setText("common::title", "th", "W"));
    blockSave();
    win.handler!({ preventDefault() {} });
    await userEvent.click(within(await screen.findByRole("dialog", { name: "Unsaved changes" })).getByRole("button", { name: "Don't save" }));
    await waitFor(() => expect(win.exit).toHaveBeenCalledWith(0));
    expect(await fs.exists(path)).toBe(false);
    expect(JSON.parse(await fs.readText(TH)).title).toBe("สวัสดี");
  });
});

describe("settings and load errors", () => {
  it("settings: locales path override marks state dirty", async () => {
    const s = await open(nested(), "app");
    await userEvent.click(screen.getByRole("button", { name: "Open settings" }));
    expect(screen.getByText(/Takes effect when you reopen the project/)).toBeInTheDocument();
    const save = screen.getByRole("button", { name: "Save locations" });
    expect(save).toBeDisabled(); // nothing changed yet
    await userEvent.clear(screen.getByLabelText("Translation location"));
    await userEvent.type(screen.getByLabelText("Translation location"), "public/locales/{{locale}/{{ns}.json");
    await waitFor(() => expect(save).toBeEnabled());
    await userEvent.click(save);
    expect(s.state.project.localesPath).toBe("public/locales/{locale}/{ns}.json");
    expect(s.isDirty()).toBe(true);
  });

  it("project Settings opens on the project's section, with app-wide options alongside", async () => {
    await open(nested(), "app");
    await userEvent.click(screen.getByRole("button", { name: "Open settings" }));
    const dlg = screen.getByRole("dialog", { name: "Settings" });
    expect(within(dlg).getByLabelText("Translation location")).toBeInTheDocument();
    expect(within(dlg).queryByRole("radiogroup", { name: "Default view" })).toBeNull();
    expect(within(dlg).getByRole("button", { name: "Machine translation" })).toBeInTheDocument();
  });

  it("load error banner lists the malformed file", async () => {
    const s = await open(loadFixtureDir(FIX + "next-broken"));
    expect(s.errors.length).toBeGreaterThan(0);
    const banner = screen.getByTestId("load-errors");
    expect(banner).toHaveTextContent(new RegExp(`${s.errors.length} files? couldn't be read and (are|is) read-only`));
    await userEvent.click(within(banner).getByRole("button", { name: /details/i }));
    expect(within(banner).getByText(new RegExp(s.errors[0].relPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))).toBeInTheDocument();
  });
});

describe("review fixes (UI)", () => {
  it("#1 an empty string on disk renders as a red Missing cell", async () => {
    const fs = new MemoryFs({
      "/project/public/locales/en/common.json": '{"a":"A","b":"B"}\n',
      "/project/public/locales/th/common.json": '{"a":"","b":"บี"}\n',
    });
    await open(fs);
    const cell = rowEl("common::a")!.querySelector('[data-cell="missing"][data-locale="th"]');
    expect(cell).not.toBeNull();
    expect(cell).toHaveTextContent(/empty/i);
  });

  it("#3 Cmd+S does nothing while a modal dialog is open", async () => {
    const fs = nested();
    const s = await open(fs);
    act(() => s.setText("common::title", "th", "W"));
    await userEvent.click(screen.getByRole("button", { name: "Add key" }));
    await screen.findByRole("dialog");
    fs.writes.length = 0;
    await userEvent.keyboard("{Meta>}s{/Meta}");
    await new Promise((r) => setTimeout(r, 20));
    expect(fs.writes).toEqual([]);
  });

  it("#3 the close prompt's Save refuses while conflicts are unresolved", async () => {
    const fs = nested();
    const s = await open(fs);
    act(() => s.setText("common::title", "th", "W"));
    act(() => useApp.setState({ conflicts: [{ id: "common::title", locale: "th", mine: { kind: "text", text: "W" } }] }));
    await useApp.getState().requestClose("window");
    fs.writes.length = 0;
    await act(() => useApp.getState().answerClosePrompt("save"));
    expect(win.exit).not.toHaveBeenCalled();
    expect(fs.writes).toEqual([]);
    expect(useApp.getState().error).toMatch(/Resolve conflicts before saving/);
  });

  it("#6 settings: a location that matches no files can't be saved; Reset to detected removes an override", async () => {
    const s = await open(nested(), "app");
    await userEvent.click(screen.getByRole("button", { name: "Open settings" }));
    const save = screen.getByRole("button", { name: "Save locations" });
    await userEvent.clear(screen.getByLabelText("Translation location"));
    await userEvent.type(screen.getByLabelText("Translation location"), "public/i18n");
    expect(await screen.findByText(/No translation files match this/)).toBeInTheDocument();
    expect(save).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Add another location" }));
    await userEvent.clear(screen.getByLabelText("Translation location 1"));
    await userEvent.type(screen.getByLabelText("Translation location 1"), "public/locales");
    await userEvent.click(screen.getByRole("button", { name: "Remove location 2" }));
    expect(save).toBeDisabled(); // back to the detected path: nothing to save
    await userEvent.type(screen.getByLabelText("Translation location"), "/{{locale}/{{ns}.json");
    await waitFor(() => expect(save).toBeEnabled());
    await userEvent.click(save);
    expect(s.state.project.localesPath).toBe("public/locales/{locale}/{ns}.json");
    await userEvent.click(screen.getByRole("button", { name: "Reset to detected" }));
    expect(s.state.project.localesPath).toBeUndefined();
    expect(screen.getByLabelText("Translation location")).toHaveValue("public/locales");
    expect(s.isDirty()).toBe(false);
  });
});
