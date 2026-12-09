import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { open as pickFile } from "@tauri-apps/plugin-dialog";
import type { DetectResult } from "../formats/adapter";
import { detectAt, suggestPattern } from "../formats/next-i18next";
import type { Fs } from "../platform/fs";
import { btnGhost, btnSecondary, inputCls } from "./Dialog";
import { useDragReorder } from "./drag-reorder";
import { Icon } from "./Icon";
import { languageWithCode } from "./locales";

export type Check =
  | { kind: "empty" }
  | { kind: "checking" }
  | { kind: "found"; d: DetectResult }
  | { kind: "none" }
  | { kind: "error"; message: string };

/** What each location matches under `root`, re-checked 300 ms after the last edit. */
export function useLocationChecks(fs: Fs, root: string, locations: string[]): Check[] {
  const [checks, setChecks] = useState<Check[]>(() => locations.map(() => ({ kind: "empty" })));
  useEffect(() => {
    setChecks(locations.map((l) => (l.trim() ? { kind: "checking" } : { kind: "empty" })));
    let live = true;
    const t = setTimeout(async () => {
      const next = await Promise.all(
        locations.map(async (l): Promise<Check> => {
          if (!l.trim()) return { kind: "empty" };
          try {
            const d = await detectAt(fs, root, l.trim());
            return d ? { kind: "found", d } : { kind: "none" };
          } catch (e) {
            return { kind: "error", message: e instanceof Error ? e.message : String(e) };
          }
        }),
      );
      if (live) setChecks(next);
    }, 300);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [fs, root, locations]);
  return checks;
}

/** The locales path from the rows: filled ones, in order, once each, one per line. */
export const joinLocations = (locations: string[]): string =>
  [...new Set(locations.map((l) => l.trim()).filter(Boolean))].join("\n");

/** A locales path as rows to edit (always at least one). */
export const splitLocations = (localesPath: string): string[] => {
  const rows = localesPath.split("\n").map((l) => l.trim()).filter(Boolean);
  return rows.length ? rows : [""];
};

interface Props {
  root: string;
  locations: string[];
  checks: Check[];
  onChange(locations: string[]): void;
}

/**
 * One row per translation location: a folder or pattern field, "Choose a file…" to fill it from a
 * translation file, and what it matches right under it. Order matters (the first location wins a
 * namespace found in two), so rows move by dragging the grip, or with ↑ / ↓ while it has focus.
 */
export function LocationsEditor({ root, locations, checks, onChange }: Props) {
  const base = useId();
  const [pickNote, setPickNote] = useState<{ row: number; text: string } | null>(null);
  const setAt = (i: number, value: string) => onChange(locations.map((l, j) => (j === i ? value : l)));
  const list = useRef<HTMLUListElement>(null);
  const [said, setSaid] = useState("");
  const moveTo = (from: number, to: number) => {
    const next = locations.filter((_, j) => j !== from);
    next.splice(Math.max(0, Math.min(to, next.length)), 0, locations[from]);
    setPickNote(null);
    onChange(next);
  };
  const reorder = useDragReorder({ axis: "y", threshold: 2, onDrop: (id, to) => moveTo(Number(id), to) });
  const move = (i: number, delta: -1 | 1) => {
    const to = i + delta;
    if (to < 0 || to >= locations.length) return;
    moveTo(i, to);
    setSaid(`Moved to position ${to + 1} of ${locations.length}.`);
    focusGrip.current = to;
  };
  // Rows are keyed by position: focus follows the row that moved, right after the render, so a held
  // or repeated key moves the same row again.
  const focusGrip = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (focusGrip.current === null) return;
    list.current?.querySelectorAll<HTMLElement>("[data-grip]")[focusGrip.current]?.focus();
    focusGrip.current = null;
  });

  const choose = async (i: number) => {
    setPickNote(null);
    const p = await pickFile({ defaultPath: root, filters: [{ name: "Translation file", extensions: ["json"] }] });
    if (typeof p !== "string") return;
    const file = p.replace(/\\/g, "/");
    const prefix = root.replace(/\/+$/, "") + "/";
    if (!file.startsWith(prefix)) {
      setPickNote({ row: i, text: `Choose a file inside ${root}.` });
      return;
    }
    const rel = file.slice(prefix.length);
    const pattern = suggestPattern(rel);
    if (pattern) setAt(i, pattern);
    else setPickNote({ row: i, text: `Couldn't tell the language from ${rel}. Type a pattern with {locale} where the language code goes.` });
  };

  return (
    <div>
      <p aria-live="polite" className="sr-only">{said}</p>
      <ul ref={list} className="space-y-4" data-reorder-list>
        {locations.map((loc, i) => {
          const id = `${base}-${i}`;
          const c = checks[i] ?? { kind: "empty" };
          const many = locations.length > 1;
          return (
            <li key={i} {...(many ? { "data-reorder-id": String(i) } : {})} style={reorder.itemStyle(i)} className="rounded-md">
              <label htmlFor={id} className={`text-sm font-medium ${many ? "ml-8" : ""}`}>
                {many ? `Translation location ${i + 1}` : "Translation location"}
              </label>
              <div className="mt-1 flex items-center gap-2">
                {many && (
                  <button
                    type="button"
                    data-grip
                    aria-label={`Reorder location ${i + 1}, position ${i + 1} of ${locations.length}. Use the up and down arrow keys.`}
                    title="Drag to reorder"
                    className={`flex w-6 shrink-0 touch-none justify-center rounded p-1 text-faint hover:bg-hover hover:text-fg ${reorder.dragging === String(i) ? "cursor-grabbing" : "cursor-grab"}`}
                    onPointerDown={(e) => reorder.startDrag(e, String(i))}
                    onKeyDown={(e) => {
                      if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
                      e.preventDefault();
                      move(i, e.key === "ArrowUp" ? -1 : 1);
                    }}
                  >
                    <Icon name="grip" size={14} />
                  </button>
                )}
                <input
                  id={id}
                  className={`${inputCls} font-mono`}
                  value={loc}
                  onChange={(e) => setAt(i, e.target.value)}
                  placeholder="src/{ns}/{locale}.json"
                  spellCheck={false}
                  autoComplete="off"
                  aria-describedby={`${id}-status`}
                />
                <button type="button" className={`${btnSecondary} shrink-0`} onClick={() => void choose(i)}>
                  Choose a file…
                </button>
                {locations.length > 1 && (
                  <button
                    type="button"
                    className={`${btnGhost} shrink-0`}
                    aria-label={`Remove location ${i + 1}`}
                    onClick={() => {
                      setPickNote(null);
                      onChange(locations.filter((_, j) => j !== i));
                    }}
                  >
                    Remove
                  </button>
                )}
              </div>
              <p id={`${id}-status`} aria-live="polite" className={`mt-1 text-xs ${many ? "ml-8" : ""}`}>
                {pickNote?.row === i ? <span className="text-danger">{pickNote.text}</span> : <Status check={c} />}
              </p>
            </li>
          );
        })}
      </ul>
      <button type="button" className={`${btnGhost} mt-2 -ml-3`} onClick={() => onChange([...locations, ""])}>
        Add another location
      </button>
      <p className="mt-3 text-xs text-muted">
        <code className="font-mono">{"{locale}"}</code> is the language code, <code className="font-mono">{"{ns}"}</code> the namespace (it may span folders). A plain folder means <code className="font-mono">folder/en/common.json</code>. A namespace found in two locations is read from the one higher in the list; drag to change the order.
      </p>
    </div>
  );
}

function Status({ check }: { check: Check }) {
  switch (check.kind) {
    case "empty":
      return <span className="text-muted">Examples: <span className="font-mono">src/{"{ns}"}/{"{locale}"}.json</span>, <span className="font-mono">public/locales</span>, <span className="font-mono">i18n/messages_{"{locale}"}.json</span></span>;
    case "checking":
      return <span className="text-muted">Checking…</span>;
    case "none":
      return <span className="text-warn">No translation files match this. Check the folder names, or choose a file.</span>;
    case "error":
      return <span className="text-danger">Couldn't read this location: {check.message}</span>;
    case "found": {
      const { locales, namespaces, keyCount } = check.d;
      const ns = namespaces.length === 1 ? "1 namespace" : `${namespaces.length} namespaces`;
      return <span className="text-ok">Found {locales.map(languageWithCode).join(", ")} · {ns} · {keyCount} keys</span>;
    }
  }
}
