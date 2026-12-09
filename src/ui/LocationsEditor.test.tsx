import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(async () => null) }));

import { LocationsEditor } from "./LocationsEditor";

let latest: string[] = [];
function Harness({ initial }: { initial: string[] }) {
  const [locations, setLocations] = useState(initial);
  latest = locations;
  return <LocationsEditor root="/project" locations={locations} checks={[]} onChange={setLocations} />;
}

afterEach(cleanup);

describe("LocationsEditor reorder", () => {
  it("has no grip while there is only one location", () => {
    render(<Harness initial={["public/locales"]} />);
    expect(screen.queryByTitle("Drag to reorder")).toBeNull();
  });

  it("a location can be dragged by its grip to a new place", () => {
    render(<Harness initial={["a", "b", "c"]} />);
    // jsdom has no layout: each row is 60 px tall, one under the other.
    const rows = [...document.querySelectorAll<HTMLElement>("[data-reorder-id]")];
    rows.forEach((el, i) => {
      el.getBoundingClientRect = () => ({ top: i * 60, height: 60, left: 0, width: 600, right: 600, bottom: i * 60 + 60, x: 0, y: i * 60, toJSON() {} }) as DOMRect;
    });
    fireEvent.pointerDown(screen.getAllByTitle("Drag to reorder")[0], { button: 0, clientY: 30 });
    fireEvent.pointerMove(window, { clientY: 160 }); // a's middle at 160: past b (90) and c (150)
    expect(rows[0].style.opacity).toBe("0");
    expect(rows[1].style.transform).toBe("translateY(-60px)");
    fireEvent.pointerUp(window);
    expect(latest).toEqual(["b", "c", "a"]);
  });

  it("↑ / ↓ on a grip move the location, say where it went, and keep focus on it", async () => {
    render(<Harness initial={["a", "b", "c"]} />);
    screen.getAllByTitle("Drag to reorder")[2].focus();
    await userEvent.keyboard("{ArrowUp}");
    expect(latest).toEqual(["a", "c", "b"]);
    expect(screen.getByText("Moved to position 2 of 3.")).toBeInTheDocument();
    await waitFor(() => expect(document.activeElement).toBe(screen.getAllByTitle("Drag to reorder")[1]));
    await userEvent.keyboard("{ArrowUp}{ArrowUp}"); // the second press is past the top: nothing happens
    expect(latest).toEqual(["c", "a", "b"]);
    expect(screen.getByLabelText("Translation location 1")).toHaveValue("c");
  });
});
