import { useState } from "react";
import type { DetectResult } from "../formats/adapter";
import { detectAt } from "../formats/next-i18next";
import { btnGhost, btnPrimary, Dialog } from "./Dialog";
import { joinLocations, LocationsEditor, useLocationChecks } from "./LocationsEditor";
import { useApp } from "./store";

interface Props {
  root: string;
  onCancel(): void;
  /** The files the locations found; localesPath holds them one per line. */
  onFound(detected: DetectResult): void;
}

/** Shown when opening a folder finds no translations: the user says where they are. */
export function LocateDialog({ root, onCancel, onFound }: Props) {
  const fs = useApp((s) => s.fs);
  const [locations, setLocations] = useState<string[]>([""]);
  const checks = useLocationChecks(fs, root, locations);
  const [combining, setCombining] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const found = locations.filter((l, i) => l.trim() && checks[i]?.kind === "found");
  const checking = checks.some((c) => c.kind === "checking");
  const next = async () => {
    setCombining(true);
    setError(null);
    try {
      const d = await detectAt(fs, root, joinLocations(found));
      if (!d) throw new Error("These locations no longer match any files. Check them and try again.");
      onFound({ ...d, located: true });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setCombining(false);
    }
  };

  return (
    <Dialog title="Find translations" onClose={onCancel} wide>
      <p className="-mt-2 break-all font-mono text-xs text-muted">{root}</p>
      <p className="mt-3 mb-4 text-sm text-fg-2">
        Retrans didn't find translations in this folder by itself. Tell it where they are: choose one translation file, or type a folder or pattern.
      </p>
      <LocationsEditor root={root} locations={locations} checks={checks} onChange={setLocations} />
      {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
      <div className="mt-6 flex justify-end gap-2">
        <button type="button" onClick={onCancel} className={btnGhost}>Cancel</button>
        <button
          type="button"
          onClick={() => void next()}
          disabled={found.length === 0 || checking || combining}
          aria-busy={combining || undefined}
          className={btnPrimary}
        >
          {combining ? "Reading…" : "Continue…"}
        </button>
      </div>
    </Dialog>
  );
}
