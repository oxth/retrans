import { type CSSProperties, useEffect, useRef, useState } from "react";

/**
 * Drag to reorder, the way browsers do tabs: a lifted copy of the item follows the pointer freely, the item's
 * own place becomes a gap, the others glide aside so the gap is always where it will land, and on release the
 * copy settles into the gap before the order changes. Escape cancels and the copy slides back.
 *
 * Pointer events, not HTML drag and drop, which the webview's own file-drop handling can swallow. Items carry
 * `data-reorder-id` and sit in one element with `data-reorder-list`; `index` is an item's place among them.
 */

/** How long the glide and the settle take; nothing moves when the system asks for reduced motion. */
const GLIDE_MS = 200;
const EASE = "cubic-bezier(0.2, 0, 0, 1)";

interface Box { start: number; size: number; cross: number }

interface Drag {
  id: string;
  from: number;
  to: number;
  boxes: Box[];
  /** The dragged item's length along the axis plus the gap after it: how far the others move. */
  room: number;
}

const reducedMotion = () =>
  typeof window === "undefined" || typeof window.matchMedia !== "function" || window.matchMedia("(prefers-reduced-motion: reduce)").matches;

export function useDragReorder({ axis, onDrop, threshold = 4 }: {
  axis: "x" | "y";
  /** The item lands at `to` (its index among the items once it's taken out). */
  onDrop: (id: string, to: number) => void;
  /** Pixels a press must move before it's a drag (so a click stays a click). */
  threshold?: number;
}) {
  const [drag, setDrag] = useState<Drag | null>(null);
  const live = useRef<Drag | null>(null);
  const stop = useRef<(() => void) | null>(null);
  const onDropRef = useRef(onDrop);
  onDropRef.current = onDrop;
  useEffect(() => () => stop.current?.(), []);

  const startDrag = (e: React.PointerEvent<HTMLElement>, id: string) => {
    if (e.button !== 0 || live.current) return;
    const list = e.currentTarget.closest<HTMLElement>("[data-reorder-list]");
    if (!list) return;
    const els = [...list.querySelectorAll<HTMLElement>("[data-reorder-id]")];
    const from = els.findIndex((el) => el.dataset.reorderId === id);
    if (from < 0 || els.length < 2) return;
    const rects = els.map((el) => el.getBoundingClientRect());
    const boxes: Box[] = rects.map((r) =>
      axis === "x" ? { start: r.left, size: r.width, cross: r.top } : { start: r.top, size: r.height, cross: r.left },
    );
    // The space between items, so the others move by exactly one item.
    const next = boxes[from + 1] ?? boxes[from - 1];
    const gap = next ? Math.max(0, Math.abs(next.start - boxes[from].start) - (next.start > boxes[from].start ? boxes[from].size : next.size)) : 0;
    const me = rects[from];
    const grab = { x: e.clientX - me.left, y: e.clientY - me.top };
    const startX = e.clientX;
    const startY = e.clientY;
    const smooth = !reducedMotion();
    let ghost: HTMLElement | null = null;

    const place = (x: number, y: number) => {
      if (!ghost) return;
      ghost.style.left = `${x}px`;
      ghost.style.top = `${y}px`;
    };
    const lift = () => {
      // A copy of the item, lifted above everything and following the pointer.
      ghost = els[from].cloneNode(true) as HTMLElement;
      ghost.removeAttribute("data-reorder-id");
      ghost.setAttribute("aria-hidden", "true");
      Object.assign(ghost.style, {
        position: "fixed",
        margin: "0",
        width: `${me.width}px`,
        height: `${me.height}px`,
        zIndex: "1000",
        pointerEvents: "none",
        transform: "scale(1.03)",
        // A solid card even for an item that has no background of its own (an inactive tab).
        background: "var(--c-surface)",
        boxShadow: "0 0 0 1px var(--c-line), var(--shadow-pop)",
        transition: smooth ? `transform ${GLIDE_MS}ms ${EASE}` : "none",
        cursor: "grabbing",
        opacity: "0.97",
      } satisfies Partial<CSSStyleDeclaration>);
      document.body.append(ghost);
      document.body.style.cursor = "grabbing";
    };

    const move = (ev: PointerEvent) => {
      let d = live.current;
      if (!d) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < threshold) return;
        lift();
        d = { id, from, to: from, boxes, room: boxes[from].size + gap };
      }
      const x = ev.clientX - grab.x;
      const y = ev.clientY - grab.y;
      place(x, y);
      // It lands after every other item whose middle the copy's middle has passed (along the axis only).
      const middle = (axis === "x" ? x : y) + boxes[from].size / 2;
      const to = boxes.filter((b, i) => i !== from && b.start + b.size / 2 < middle).length;
      if (d.to !== to || !live.current) {
        live.current = { ...d, to };
        setDrag(live.current);
      }
    };

    const finish = (commit: boolean) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", key, true);
      stop.current = null;
      const d = live.current;
      document.body.style.cursor = "";
      if (!d || !ghost) {
        live.current = null;
        setDrag(null);
        return;
      }
      const to = commit ? d.to : d.from;
      // Where the gap is: the item's own place, moved by the items it passed.
      const target =
        to > d.from ? boxes[to].start + boxes[to].size - boxes[d.from].size : to < d.from ? boxes[to].start : boxes[d.from].start;
      const end = () => {
        ghost?.remove();
        live.current = null;
        setDrag(null);
        if (commit && d.to !== d.from) onDropRef.current(d.id, d.to);
      };
      if (!smooth) return end();
      const g = ghost;
      g.style.transition = `left ${GLIDE_MS}ms ${EASE}, top ${GLIDE_MS}ms ${EASE}, transform ${GLIDE_MS}ms ${EASE}, box-shadow ${GLIDE_MS}ms ${EASE}`;
      g.style.transform = "scale(1)";
      g.style.boxShadow = "none";
      if (axis === "x") place(target, boxes[d.from].cross);
      else place(boxes[d.from].cross, target);
      setTimeout(end, GLIDE_MS);
    };
    const up = () => finish(true);
    const cancel = () => finish(false);
    const key = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape" || !live.current) return;
      ev.preventDefault();
      ev.stopPropagation();
      finish(false);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", key, true);
    stop.current = () => finish(false);
  };

  /** An item's style while a drag is on: its own place is an empty gap, the others glide aside. */
  const itemStyle = (index: number): CSSProperties | undefined => {
    if (!drag || index < 0) return undefined;
    if (index === drag.from) return { opacity: 0 };
    let shift = 0;
    if (drag.from < drag.to && index > drag.from && index <= drag.to) shift = -drag.room;
    if (drag.from > drag.to && index >= drag.to && index < drag.from) shift = drag.room;
    return {
      transform: shift ? (axis === "x" ? `translateX(${shift}px)` : `translateY(${shift}px)`) : undefined,
      transition: reducedMotion() ? undefined : `transform ${GLIDE_MS}ms ${EASE}`,
    };
  };

  return { startDrag, itemStyle, dragging: drag?.id ?? null };
}
