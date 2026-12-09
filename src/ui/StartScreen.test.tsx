import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { resolve } from "node:path";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const pick = vi.hoisted(() => ({ value: "/project" as string | null, queue: [] as Array<string | null> }));
const zip = vi.hoisted(() => ({ entries: [] as Array<{ path: string; text: string }>, src: "" }));
const prefs = vi.hoisted(() => new Map<string, unknown>());

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn(async () => (pick.queue.length ? pick.queue.shift()! : pick.value)),
}));
vi.mock("../platform/zip", () => ({
  zipRead: vi.fn(async (src: string) => {
    zip.src = src;
    return zip.entries;
  }),
}));
const trashed = vi.hoisted(() => [] as string[]);
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn(async () => {}), revealItemInDir: vi.fn(async () => {}) }));
vi.mock("../platform/tauri-fs", async (orig) => ({
  ...(await orig<typeof import("../platform/tauri-fs")>()),
  trashProject: vi.fn(async (path: string) => void trashed.push(path)),
}));
vi.mock("@tauri-apps/api/path", () => ({ appDataDir: vi.fn(async () => "/appdata"), documentDir: vi.fn(async () => "/docs") }));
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

import App from "../App";
import { journalPath } from "../core/recovery";
import { ProjectSession } from "../core/session";
import { detectProject } from "../formats/detect";
import { MemoryFs, loadFixtureDir } from "../platform/memory-fs";
import { addRecent, getRecent } from "../platform/prefs";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { useApp } from "./store";
import { NOTHING_FOUND } from "./StartScreen";

const FIX = resolve(__dirname, "../test/fixtures") + "/";

async function setup(fs: MemoryFs) {
  await useApp.getState().closeProject();
  useApp.setState({ fs });
  return render(<App />);
}

afterEach(cleanup);

beforeEach(() => {
  prefs.clear();
  trashed.length = 0;
  pick.value = "/project";
  pick.queue = [];
});

describe("StartScreen", () => {
  it("Open shows a detection summary (format, languages, namespaces, key count) before opening", async () => {
    await setup(loadFixtureDir(FIX + "next-nested"));
    await userEvent.click(screen.getByRole("button", { name: "Open project" }));
    const dlg = await screen.findByRole("dialog", { name: "Open project" });
    expect(dlg).toHaveTextContent("next-i18next");
    expect(dlg).toHaveTextContent("English (en), Thai (th)");
    expect(dlg).toHaveTextContent("checkout");
    expect(dlg).toHaveTextContent(/\d+ keys/);
    expect(useApp.getState().session).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(await screen.findByRole("complementary", { name: "Sidebar" })).toBeInTheDocument();
  });

  it("asks for the base language when detect returns baseLocale null", async () => {
    const fs = new MemoryFs({
      "/project/public/locales/en/common.json": '{"a":"A"}',
      "/project/public/locales/th/common.json": '{"a":"ก"}',
    });
    expect((await detectProject(fs, "/project"))?.baseLocale).toBeNull();
    await setup(fs);
    await userEvent.click(screen.getByRole("button", { name: "Open project" }));
    const open = await screen.findByRole("button", { name: "Open" });
    expect(open).toBeDisabled();
    await userEvent.selectOptions(screen.getByLabelText(/base language/i), "th");
    expect(open).toBeEnabled();
    await userEvent.click(open);
    await screen.findByRole("complementary", { name: "Sidebar" });
    expect(useApp.getState().session!.data.baseLocale).toBe("th");
  });

  it('asks where the translations are, then shows "No translations found here" when cancelled', async () => {
    await setup(new MemoryFs({ "/project/readme.txt": "x" }));
    await userEvent.click(screen.getByRole("button", { name: "Open project" }));
    const dlg = await screen.findByRole("dialog", { name: "Find translations" });
    await userEvent.click(within(dlg).getByRole("button", { name: "Cancel" }));
    expect(await screen.findByText(NOTHING_FOUND)).toBeInTheDocument();
    // The message offers the next step, and can be dismissed.
    expect(screen.getByRole("button", { name: "Choose another folder…" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText(NOTHING_FOUND)).toBeNull();
  });

  it("Find translations: a chosen file fills the pattern, two locations open together and reopen by detection", async () => {
    const fs = new MemoryFs({
      "/project/app/features/widget/translation/en.json": '{"a":"A"}',
      "/project/app/features/widget/translation/th.json": '{"a":"ก"}',
      "/project/app/lib/i18n/locales/en/common.json": '{"c":"C"}',
      "/project/app/lib/i18n/locales/th/common.json": '{"c":"ค"}',
    });
    expect(await detectProject(fs, "/project")).toBeNull();
    pick.queue = ["/project", "/project/app/features/widget/translation/en.json"];
    await setup(fs);
    await userEvent.click(screen.getByRole("button", { name: "Open project" }));
    const dlg = await screen.findByRole("dialog", { name: "Find translations" });
    const next = within(dlg).getByRole("button", { name: "Continue…" });
    expect(next).toBeDisabled();
    await userEvent.click(within(dlg).getByRole("button", { name: "Choose a file…" }));
    expect(within(dlg).getByLabelText("Translation location")).toHaveValue("app/{ns}/{locale}.json");
    expect(await within(dlg).findByText(/Found English \(en\), Thai \(th\) · 1 namespace · 1 keys/)).toBeInTheDocument();

    await userEvent.click(within(dlg).getByRole("button", { name: "Add another location" }));
    await userEvent.type(within(dlg).getByLabelText("Translation location 2"), "app/nothing-here");
    expect(await within(dlg).findByText(/No translation files match this/)).toBeInTheDocument();
    await userEvent.clear(within(dlg).getByLabelText("Translation location 2"));
    await userEvent.type(within(dlg).getByLabelText("Translation location 2"), "app/lib/i18n/locales");
    await waitFor(() => expect(within(dlg).getAllByText(/^Found /)).toHaveLength(2));
    await userEvent.click(next);

    const open = await screen.findByRole("dialog", { name: "Open project" });
    await userEvent.selectOptions(within(open).getByLabelText(/base language/i), "en");
    await userEvent.click(within(open).getByRole("button", { name: "Open" }));
    await screen.findByRole("complementary", { name: "Sidebar" });
    expect(useApp.getState().session!.data.namespaces).toEqual(["common", "features/widget/translation"]);
    await waitFor(async () =>
      expect(await detectProject(fs, "/project")).toMatchObject({ localesPath: "app/{ns}/{locale}.json\napp/lib/i18n/locales", locales: ["en", "th"] }),
    );

    // Settings shows the two locations as rows; the saved path is all that opens this project, so it can't be reset.
    await userEvent.click(screen.getByRole("button", { name: "Open settings" }));
    expect(screen.getByLabelText("Translation location 1")).toHaveValue("app/{ns}/{locale}.json");
    expect(screen.getByLabelText("Translation location 2")).toHaveValue("app/lib/i18n/locales");
    expect(screen.queryByRole("button", { name: "Reset to detected" })).toBeNull();
    expect(screen.getByRole("button", { name: "Save locations" })).toBeDisabled();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull());
  });

  it("wizard creates a workspace and opens it", async () => {
    const fs = new MemoryFs();
    await setup(fs);
    await userEvent.click(screen.getByRole("button", { name: "New project" }));
    await userEvent.type(screen.getByLabelText("Project name"), "My App");
    await userEvent.click(screen.getByRole("button", { name: "Next" }));
    await userEvent.click(screen.getByRole("radio", { name: /^en\s*English$/ }));
    await userEvent.type(screen.getByLabelText("Search target languages"), "Thai");
    await userEvent.click(screen.getByRole("checkbox", { name: /^th\s*Thai$/ }));
    await userEvent.click(screen.getByRole("button", { name: "Next" }));
    await userEvent.click(await screen.findByRole("button", { name: "Create" }));
    await screen.findByRole("complementary", { name: "Sidebar" });
    expect(await fs.exists("/docs/Retrans/My App/.retrans/workspace.json")).toBe(true);
    expect(useApp.getState().session!.data.locales).toEqual(["en", "th"]);
  });

  it("Try a sample project makes it in Documents/Retrans, opens it and starts the tour once", async () => {
    const fs = new MemoryFs();
    await setup(fs);
    await userEvent.click(screen.getByRole("button", { name: /Try a sample project/ }));
    await screen.findByRole("complementary", { name: "Sidebar" });
    expect(await fs.exists("/docs/Retrans/Sample project/.retrans/workspace.json")).toBe(true);
    expect(useApp.getState().session!.data.locales).toEqual(["en", "fr", "ja"]);

    // The tour starts by itself (ProjectTour.test.tsx walks its stops); closing it is remembered.
    const tour = await screen.findByRole("dialog", { name: "Tour" });
    await userEvent.click(within(tour).getByRole("button", { name: "Skip" }));
    expect(screen.queryByRole("dialog", { name: "Tour" })).toBeNull();
    await waitFor(() => expect(prefs.get("projectTourSeen")).toBe(true));

    // Opened again: the same folder, as it was, and no tour.
    await useApp.getState().closeProject();
    await userEvent.click(await screen.findByRole("button", { name: /Try a sample project/ }));
    await screen.findByRole("complementary", { name: "Sidebar" });
    expect(screen.queryByRole("dialog", { name: "Tour" })).toBeNull();
  });

  it("the sample project isn't made over a folder with other files", async () => {
    const fs = new MemoryFs({ "/docs/Retrans/Sample project/notes.txt": "mine" });
    await setup(fs);
    await userEvent.click(screen.getByRole("button", { name: /Try a sample project/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("already has other files in it");
    expect(await fs.readText("/docs/Retrans/Sample project/notes.txt")).toBe("mine");
  });

  it("recent projects list opens on click", async () => {
    const fs = loadFixtureDir(FIX + "next-nested");
    await addRecent({ root: "/project", name: "project", format: "next-i18next" });
    await setup(fs);
    await userEvent.click(await screen.findByRole("button", { name: /^project\// }));
    await screen.findByRole("complementary", { name: "Sidebar" });
    expect(useApp.getState().session).not.toBeNull();
  });

  it("recent projects can be searched by name or folder", async () => {
    await addRecent({ root: "/work/axons-cms", name: "axons-cms", format: "next-i18next" });
    await addRecent({ root: "/work/payment-service", name: "payment-service", format: "next-i18next" });
    await setup(loadFixtureDir(FIX + "next-nested"));
    const search = await screen.findByRole("searchbox", { name: "Search recent projects" });
    await userEvent.type(search, "PAY");
    expect(screen.getByRole("button", { name: /^payment-service\// })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^axons-cms\// })).toBeNull();
    await userEvent.clear(search);
    await userEvent.type(search, "work cms");
    expect(screen.getByRole("button", { name: /^axons-cms\// })).toBeInTheDocument();
    await userEvent.type(search, "zzz");
    expect(screen.getByText(/No recent project matches/)).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    expect(search).toHaveValue("");
    expect(screen.getAllByRole("button", { name: /\/work\// })).toHaveLength(2);
  });

  it("has no Settings button of its own: the tab bar's gear is there", async () => {
    await setup(loadFixtureDir(FIX + "next-nested"));
    await screen.findByRole("button", { name: "Open project" });
    expect(screen.queryByRole("button", { name: "Settings" })).toBeNull();
    expect(screen.getByRole("button", { name: "Open settings" })).toBeInTheDocument();
  });

  it("a recent project can be removed from the list without touching its files", async () => {
    const fs = loadFixtureDir(FIX + "next-nested");
    const before = JSON.stringify(fs.snapshot());
    await addRecent({ root: "/other", name: "other", format: "next-i18next" });
    await addRecent({ root: "/project", name: "project", format: "next-i18next" });
    await setup(fs);
    await userEvent.click(await screen.findByRole("button", { name: "Remove project from recent projects" }));
    // A folder Retrans didn't make: only off the list, with a way to find the folder.
    const dlg = await screen.findByRole("dialog", { name: "Remove “project”?" });
    expect(dlg).toHaveTextContent("aren't touched");
    expect(within(dlg).queryByRole("radio")).toBeNull();
    await userEvent.click(within(dlg).getByRole("button", { name: /^Show (in Finder|in Explorer|folder)$/ }));
    expect(revealItemInDir).toHaveBeenCalledWith("/project");
    await userEvent.click(within(dlg).getByRole("button", { name: "Remove from recent" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: /^project\// })).toBeNull());
    expect(screen.getByRole("button", { name: /^other\// })).toBeInTheDocument();
    expect((await getRecent()).map((r) => r.root)).toEqual(["/other"]);
    expect(JSON.stringify(fs.snapshot())).toBe(before);
  });

  it("a folder Retrans made can also go to the Trash, but not while it's open in a tab", async () => {
    const fs = new MemoryFs();
    await setup(fs);
    await userEvent.click(screen.getByRole("button", { name: /Try a sample project/ }));
    await userEvent.click(within(await screen.findByRole("dialog", { name: "Tour" })).getByRole("button", { name: "Skip" }));
    useApp.getState().showStart(); // the "+" button: the sample stays open in its tab
    // Its recent row says it's open in a tab.
    expect(await screen.findByRole("button", { name: /^Sample project Open\// })).toBeInTheDocument();

    const root = "/docs/Retrans/Sample project";
    await userEvent.click(await screen.findByRole("button", { name: "Remove Sample project from recent projects" }));
    let dlg = await screen.findByRole("dialog", { name: "Remove “Sample project”?" });
    expect(within(dlg).getByRole("radio", { name: /Remove from recent projects/ })).toBeChecked();
    expect(within(dlg).getByRole("radio", { name: /Also move the folder/ })).toBeDisabled();
    expect(dlg).toHaveTextContent("close the tab first");
    await userEvent.click(within(dlg).getByRole("button", { name: "Cancel" }));

    await useApp.getState().closeTab(useApp.getState().tabs[0].id);
    await userEvent.click(await screen.findByRole("button", { name: "Remove Sample project from recent projects" }));
    dlg = await screen.findByRole("dialog", { name: "Remove “Sample project”?" });
    expect(dlg).toHaveTextContent(root);
    await userEvent.click(within(dlg).getByRole("radio", { name: /Also move the folder/ }));
    await userEvent.click(within(dlg).getByRole("button", { name: /^Move to / }));
    await waitFor(() => expect(trashed).toEqual([root]));
    expect(screen.queryByRole("button", { name: /^Sample project\// })).toBeNull();
    expect(await getRecent()).toEqual([]);
    expect(prefs.get("createdFolders")).toEqual([]);
  });

  it("removing from recent leaves a folder Retrans made where it is", async () => {
    await setup(new MemoryFs());
    await userEvent.click(screen.getByRole("button", { name: /Try a sample project/ }));
    await userEvent.click(within(await screen.findByRole("dialog", { name: "Tour" })).getByRole("button", { name: "Skip" }));
    await useApp.getState().closeTab(useApp.getState().tabs[0].id);
    await userEvent.click(await screen.findByRole("button", { name: "Remove Sample project from recent projects" }));
    const dlg = await screen.findByRole("dialog", { name: "Remove “Sample project”?" });
    await userEvent.click(within(dlg).getByRole("button", { name: "Remove from recent" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: /^Sample project\// })).toBeNull());
    expect(trashed).toEqual([]);
    expect(await useApp.getState().fs.exists("/docs/Retrans/Sample project/.retrans/workspace.json")).toBe(true);
  });

  it("a recent project whose folder is gone is marked and asks to be removed when clicked", async () => {
    await addRecent({ root: "/gone", name: "gone", format: "next-i18next" });
    await addRecent({ root: "/project", name: "project", format: "next-i18next" });
    await setup(loadFixtureDir(FIX + "next-nested"));
    const gone = await screen.findByRole("button", { name: /^gone\// });
    await waitFor(() => expect(gone).toHaveTextContent("Folder not found"));
    expect(screen.getByRole("button", { name: /^project\// })).not.toHaveTextContent("Folder not found");
    await userEvent.click(gone);
    const dlg = await screen.findByRole("dialog", { name: "Folder not found" });
    expect(dlg).toHaveTextContent("/gone");
    await userEvent.click(within(dlg).getByRole("button", { name: "Remove from recent" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: /^gone\// })).toBeNull());
    expect((await getRecent()).map((r) => r.root)).toEqual(["/project"]);
    expect(useApp.getState().session).toBeNull();
  });

  it("keeping a missing recent project leaves it in the list", async () => {
    await addRecent({ root: "/gone", name: "gone", format: "next-i18next" });
    await setup(loadFixtureDir(FIX + "next-nested"));
    await userEvent.click(await screen.findByRole("button", { name: /^gone\// }));
    const dlg = await screen.findByRole("dialog", { name: "Folder not found" });
    await userEvent.click(within(dlg).getByRole("button", { name: "Keep" }));
    expect(screen.queryByRole("dialog", { name: "Folder not found" })).toBeNull();
    expect(screen.getByRole("button", { name: /^gone\// })).toBeInTheDocument();
    expect((await getRecent()).map((r) => r.root)).toEqual(["/gone"]);
  });

  it("puts back a recovery journal on open without asking", async () => {
    const fs = loadFixtureDir(FIX + "next-nested");
    const d = (await detectProject(fs, "/project"))!;
    const opts = { baseLocale: d.baseLocale!, localesPath: d.localesPath };
    const s = await ProjectSession.open(fs, "/project", d, opts);
    const id = s.data.keyOrder[0];
    s.setText(id, "th", "แก้ไข");
    const j = s.toJournal();
    await fs.writeTextAtomic(journalPath("/appdata", "/project"), JSON.stringify(j));
    await addRecent({ root: "/project", name: "project", format: "next-i18next" });
    await setup(fs);
    await userEvent.click(await screen.findByRole("button", { name: /^project\// }));
    await screen.findByRole("complementary", { name: "Sidebar" });
    expect(screen.queryByText(/Restore unsaved changes/)).toBeNull();
    expect(useApp.getState().session!.value(id, "th")).toEqual({ kind: "text", text: "แก้ไข" });
    expect(useApp.getState().recovery).toBeNull();
  });
});

describe("layout", () => {
  it("the app is one window-high column: nothing pushes it past the window", async () => {
    const { container } = await setup(loadFixtureDir(FIX + "next-nested"));
    const root = container.firstElementChild as HTMLElement;
    expect(root.className).toMatch(/\bh-screen\b.*\bflex-col\b|\bflex-col\b.*\bh-screen\b/);
    const fills = (el: Element | null) => expect(el?.className).toMatch(/\bflex-1\b.*\bmin-h-0\b|\bmin-h-0\b.*\bflex-1\b/);
    fills(root.lastElementChild);
    await userEvent.click(screen.getByRole("button", { name: "Open project" }));
    await userEvent.click(await screen.findByRole("button", { name: "Open" }));
    await screen.findByRole("complementary", { name: "Sidebar" });
    expect(root.firstElementChild).toContainElement(screen.getByRole("tablist")); // the tab bar takes its own row
    fills(root.lastElementChild);
    expect(container.querySelectorAll(".h-screen, .min-h-screen")).toHaveLength(1);
  });
});

describe("StartScreen review fixes", () => {
  it("#6 a recent project with no detected base language opens with the persisted one", async () => {
    const fs = new MemoryFs({
      "/project/public/locales/en/common.json": '{"a":"A"}',
      "/project/public/locales/th/common.json": '{"a":"ก"}',
      "/project/.retrans/state.json": JSON.stringify({ version: 1, project: { baseLocale: "th" }, entries: {} }),
    });
    await addRecent({ root: "/project", name: "project", format: "next-i18next" });
    await setup(fs);
    await userEvent.click(await screen.findByRole("button", { name: /^project\// }));
    await screen.findByRole("complementary", { name: "Sidebar" });
    expect(useApp.getState().session!.data.baseLocale).toBe("th");
  });
});

const pkgEntries = (sourceProjectId = "p") => [
  { path: "public/locales/en/common.json", text: '{"a":"A"}' },
  { path: "public/locales/th/common.json", text: '{"a":"ก"}' },
  {
    path: ".retrans/package.json",
    text: JSON.stringify({
      retransPackage: 1, format: "next-i18next", baseLocale: "en", locales: ["th"], localesPath: "public/locales",
      exportedAt: "2026-11-02T00:00:00.000Z", sourceProjectId, baseline: {},
    }),
  },
];

describe("StartScreen translator package", () => {
  it("re-opening the same zip never overwrites saved work and offers the existing folder", async () => {
    const fs = new MemoryFs({});
    zip.entries = pkgEntries();
    pick.queue = ["/d/shop.zip", "/w"];
    await setup(fs);
    await userEvent.click(screen.getByRole("button", { name: "Open translator package…" }));
    await waitFor(() => expect(useApp.getState().session).not.toBeNull());
    const s = useApp.getState().session!;
    s.setText(s.data.keyOrder[0], "th", "แก้แล้ว");
    expect(await useApp.getState().save()).toBe(true);
    const th = "/w/shop/public/locales/th/common.json";
    expect(await fs.readText(th)).toContain("แก้แล้ว");
    await useApp.getState().closeProject();

    pick.queue = ["/d/shop.zip", "/w"];
    await userEvent.click(await screen.findByRole("button", { name: "Open translator package…" }));
    const dlg = await screen.findByRole("dialog", { name: "Package already open" });
    expect(dlg).toHaveTextContent("This package is already open in /w/shop. Open it?");
    expect(await fs.readText(th)).toContain("แก้แล้ว");
    await userEvent.click(screen.getByRole("button", { name: "Open existing" }));
    await waitFor(() => expect(useApp.getState().session).not.toBeNull());
    const s2 = useApp.getState().session!;
    expect(s2.value(s2.data.keyOrder[0], "th")).toEqual({ kind: "text", text: "แก้แล้ว" });
    expect(await fs.readText(th)).toContain("แก้แล้ว");
  });

  it("refuses a non-empty folder holding another package, writing nothing", async () => {
    const fs = new MemoryFs({ "/w/shop/messages/th.json": '{"a":"x"}' });
    zip.entries = pkgEntries();
    pick.queue = ["/d/shop.zip", "/w"];
    await setup(fs);
    await userEvent.click(screen.getByRole("button", { name: "Open translator package…" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Choose an empty folder.");
    expect(await fs.listFiles("/w/shop", 10)).toEqual(["messages/th.json"]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it('a zip named ".zip" extracts into "retrans-package"', async () => {
    const fs = new MemoryFs({});
    zip.entries = pkgEntries();
    pick.queue = ["/d/.zip", "/w"];
    await setup(fs);
    await userEvent.click(screen.getByRole("button", { name: "Open translator package…" }));
    await waitFor(() => expect(useApp.getState().session).not.toBeNull());
    expect(await fs.exists("/w/retrans-package/public/locales/en/common.json")).toBe(true);
  });

  it("extracts the zip next to the chosen folder and opens it", async () => {
    const fs = new MemoryFs({});
    zip.entries = [
      { path: "public/locales/en/common.json", text: '{"a":"A"}' },
      { path: "public/locales/th/common.json", text: '{"a":"ก"}' },
      {
        path: ".retrans/package.json",
        text: JSON.stringify({
          retransPackage: 1, format: "next-i18next", baseLocale: "en", locales: ["th"], localesPath: "public/locales",
          exportedAt: "2026-11-02T00:00:00.000Z", sourceProjectId: "p", baseline: {},
        }),
      },
    ];
    pick.queue = ["/Users/me/Downloads/shop-translation-2026-11-02.zip", "/Users/me/Work"];
    await setup(fs);
    await userEvent.click(screen.getByRole("button", { name: "Open translator package…" }));
    const root = "/Users/me/Work/shop-translation-2026-11-02";
    await waitFor(() => expect(useApp.getState().session).not.toBeNull());
    expect((await getRecent())[0].root).toBe(root);
    expect(zip.src).toBe("/Users/me/Downloads/shop-translation-2026-11-02.zip");
    expect(await fs.exists(root + "/public/locales/en/common.json")).toBe(true);
    expect(useApp.getState().session!.data.baseLocale).toBe("en");
  });

  it("shows the error and writes nothing for a non-package zip", async () => {
    const fs = new MemoryFs({});
    zip.entries = [{ path: "README.txt", text: "x" }];
    pick.queue = ["/d/foo.zip", "/w"];
    await setup(fs);
    await userEvent.click(screen.getByRole("button", { name: "Open translator package…" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("This file isn't a Retrans package or project.");
    expect(await fs.exists("/w/foo")).toBe(false);
  });
});

describe("opening a folder of Figma Variables files", () => {
  const FIGMA = resolve(__dirname, "../test/fixtures/figma/ALL") + "/";
  const DL = "/Users/someone/Downloads/ALL (1)";
  const figmaFolder = () => {
    const { readFileSync } = process.getBuiltinModule("node:fs");
    return new MemoryFs({
      [`${DL}/ENG.tokens.json`]: readFileSync(`${FIGMA}ENG.tokens.json`, "utf8"),
      [`${DL}/TH.tokens.json`]: readFileSync(`${FIGMA}TH.tokens.json`, "utf8"),
    });
  };

  it("offers to create a workspace there and opens it with the Figma strings", async () => {
    const fs = figmaFolder();
    pick.value = DL;
    await setup(fs);
    await userEvent.click(screen.getByRole("button", { name: "Open project" }));
    const dlg = await screen.findByRole("dialog", { name: "Create a workspace from Figma files" });
    expect(within(dlg).getByLabelText("Language for ENG")).toHaveValue("en");
    expect(within(dlg).getByLabelText("Language for TH")).toHaveValue("th");
    await userEvent.selectOptions(within(dlg).getByLabelText("Base language"), "th");
    await userEvent.click(within(dlg).getByRole("button", { name: "Create workspace" }));
    await screen.findByRole("complementary", { name: "Sidebar" });
    const s = useApp.getState().session!;
    expect(s.workspace?.figma).toMatchObject({ dir: ".", modes: { ENG: "en", TH: "th" } });
    await waitFor(() =>
      expect(s.value("figma::ข้อมูลการรับประกัน", "en")).toEqual({ kind: "text", text: "Warranty info" }),
    );
    expect(s.data.baseLocale).toBe("th");
    // The Figma files themselves are untouched.
    const { readFileSync } = process.getBuiltinModule("node:fs");
    expect(await fs.readText(`${DL}/ENG.tokens.json`)).toBe(readFileSync(`${FIGMA}ENG.tokens.json`, "utf8"));
  });

  it("reopening the folder later opens the workspace directly", async () => {
    const fs = figmaFolder();
    pick.value = DL;
    await setup(fs);
    await userEvent.click(screen.getByRole("button", { name: "Open project" }));
    const dlg = await screen.findByRole("dialog", { name: "Create a workspace from Figma files" });
    await userEvent.click(within(dlg).getByRole("button", { name: "Create workspace" }));
    await screen.findByRole("complementary", { name: "Sidebar" });
    expect(await detectProject(fs, DL)).not.toBeNull();
  });

  it("a folder with neither a project nor Figma files still says so", async () => {
    pick.value = "/empty";
    await setup(new MemoryFs({ "/empty/readme.txt": "hi" }));
    await userEvent.click(screen.getByRole("button", { name: "Open project" }));
    const dlg = await screen.findByRole("dialog", { name: "Find translations" });
    await userEvent.click(within(dlg).getByRole("button", { name: "Cancel" }));
    expect(await screen.findByText(NOTHING_FOUND)).toBeInTheDocument();
  });
});
