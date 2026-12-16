import { afterEach, describe, expect, it, vi } from "vitest";

import {
  DEFAULT_PINNED_SIDEBAR_DESTINATIONS,
  SIDEBAR_RAIL_STORAGE_KEY,
  getActiveSidebarDestination,
  getSidebarDestination,
  getSidebarRailLayout,
  getSidebarRailShortcutTargets,
  isCustomSidebarRailOrder,
  isSidebarDestinationAvailable,
  moveSidebarDestination,
  readPinnedSidebarDestinations,
  readSidebarRailOrder,
  shiftSidebarDestination,
  togglePinnedSidebarDestination,
  writePinnedSidebarDestinations,
  writeSidebarRailOrder,
} from "../sidebar-destinations";

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  };
}

const ids = (items: Array<{ id: string }>) => items.map((item) => item.id);

const desktopContext = { isCalm: false, isBrowserHost: false };
const calmContext = { isCalm: true, isBrowserHost: false };

describe("getActiveSidebarDestination", () => {
  it("maps core app views to the streamlined rail destinations", () => {
    const active = (view: string) => getActiveSidebarDestination(view, "sessions", calmContext);
    expect(active("main")).toBe("home");
    expect(active("home")).toBe("home");
    expect(active("library")).toBe("library");
    expect(active("automations")).toBe("automations");
    expect(active("settings")).toBeNull();
    // Hidden/legacy views do not highlight a hidden destination.
    expect(active("missionControl")).toBeNull();
    expect(active("work")).toBeNull();
    expect(getActiveSidebarDestination("git", "sessions", desktopContext)).toBeNull();
  });

  it("keeps Agents highlighted while the panel shows the bot roster", () => {
    expect(getActiveSidebarDestination("main", "bots", calmContext)).toBe("agents");
    expect(getActiveSidebarDestination("agents", "bots", calmContext)).toBe("agents");
    expect(getActiveSidebarDestination("automations", "bots", calmContext)).toBe("automations");
  });
});

describe("getSidebarRailLayout", () => {
  it("uses the same streamlined 4-item rail regardless of theme flags", () => {
    const desktop = getSidebarRailLayout(desktopContext, []);
    const calm = getSidebarRailLayout(calmContext, []);
    expect(ids(desktop.rail)).toEqual(["home", "library", "automations", "addTools"]);
    expect(ids(calm.rail)).toEqual(["home", "library", "automations", "addTools"]);
    expect(ids(desktop.more)).toEqual([]);
    expect(ids(calm.more)).toEqual([]);
  });

  it("drops hidden legacy destinations from pinned items", () => {
    const layout = getSidebarRailLayout(calmContext, ["missionControl", "build", "devices"]);
    expect(ids(layout.pinned)).toEqual([]);
  });

  it("hides Git Changes on the desktop app", () => {
    const layout = getSidebarRailLayout(desktopContext, []);
    expect(ids(layout.rail)).not.toContain("gitChanges");
  });

  it("applies a saved order and keeps unnamed items in default order after it", () => {
    const layout = getSidebarRailLayout(calmContext, [], ["automations", "library"]);
    expect(ids(layout.rail)).toEqual(["automations", "library", "home", "addTools"]);
  });
});

describe("rail shortcuts and reordering", () => {
  it("numbers the 4 visible rail destinations cleanly", () => {
    const layout = getSidebarRailLayout(calmContext, ["devices", "missionControl"]);
    const targets = getSidebarRailShortcutTargets(layout);
    expect(ids(targets)).toEqual(["home", "library", "automations", "addTools"]);
  });

  it("moves an item before or after another", () => {
    const list = ["home", "library", "automations", "addTools"] as const;
    expect(moveSidebarDestination([...list], "automations", "library", "before")).toEqual([
      "home",
      "automations",
      "library",
      "addTools",
    ]);
    expect(moveSidebarDestination([...list], "home", "automations", "after")).toEqual([
      "library",
      "automations",
      "home",
      "addTools",
    ]);
    expect(moveSidebarDestination([...list], "home", "missionControl", "after")).toEqual([...list]);
  });

  it("treats an order matching the default as not custom", () => {
    expect(isCustomSidebarRailOrder(calmContext, [])).toBe(false);
    expect(isCustomSidebarRailOrder(calmContext, ["home", "library", "automations"])).toBe(false);
    expect(isCustomSidebarRailOrder(calmContext, ["library", "home"])).toBe(true);
  });

  it("shifts an item one place and stops at the ends", () => {
    const list = ["home", "library", "automations"] as const;
    expect(shiftSidebarDestination([...list], "library", -1)).toEqual([
      "library",
      "home",
      "automations",
    ]);
    expect(shiftSidebarDestination([...list], "library", 1)).toEqual([
      "home",
      "automations",
      "library",
    ]);
    expect(shiftSidebarDestination([...list], "home", -1)).toEqual([...list]);
    expect(shiftSidebarDestination([...list], "automations", 1)).toEqual([...list]);
  });
});

describe("rail pin persistence", () => {
  it("starts with empty default pins", () => {
    expect(DEFAULT_PINNED_SIDEBAR_DESTINATIONS).toEqual([]);
    expect(readPinnedSidebarDestinations(memoryStorage())).toEqual([]);
  });

  it("keeps an explicit empty pin list", () => {
    const storage = memoryStorage();
    writePinnedSidebarDestinations([], storage);
    expect(readPinnedSidebarDestinations(storage)).toEqual([]);
  });

  it("round-trips pins and ignores unknown, fixed, and duplicate ids", () => {
    const storage = memoryStorage({
      [SIDEBAR_RAIL_STORAGE_KEY]: JSON.stringify({
        pinned: ["devices", "home", "nope", "devices", 7, "missionControl"],
      }),
    });
    expect(readPinnedSidebarDestinations(storage)).toEqual(["devices", "missionControl"]);
  });

  it("falls back to the defaults when storage holds invalid data", () => {
    const storage = memoryStorage({ [SIDEBAR_RAIL_STORAGE_KEY]: "{not json" });
    expect(readPinnedSidebarDestinations(storage)).toEqual([
      ...DEFAULT_PINNED_SIDEBAR_DESTINATIONS,
    ]);
  });

  it("stores the rail order beside the pins without either resetting the other", () => {
    const storage = memoryStorage();
    writeSidebarRailOrder(["library", "home", "missionControl"], storage);
    writePinnedSidebarDestinations(["missionControl"], storage);
    expect(readSidebarRailOrder(storage)).toEqual(["library", "home"]);
    expect(readPinnedSidebarDestinations(storage)).toEqual(["missionControl"]);

    writeSidebarRailOrder([], storage);
    expect(readSidebarRailOrder(storage)).toEqual([]);
    expect(readPinnedSidebarDestinations(storage)).toEqual(["missionControl"]);
  });

  it("reads pins saved before the order existed", () => {
    const storage = memoryStorage({
      [SIDEBAR_RAIL_STORAGE_KEY]: JSON.stringify({ pinned: ["missionControl"] }),
    });
    expect(readPinnedSidebarDestinations(storage)).toEqual(["missionControl"]);
    expect(readSidebarRailOrder(storage)).toEqual([]);
  });

  it("toggles a pin on and off", () => {
    expect(togglePinnedSidebarDestination(["devices"], "missionControl")).toEqual([
      "devices",
      "missionControl",
    ]);
    expect(togglePinnedSidebarDestination(["devices", "missionControl"], "devices")).toEqual([
      "missionControl",
    ]);
  });
});

describe("isSidebarDestinationAvailable", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("allows every destination on the desktop app", () => {
    expect(isSidebarDestinationAvailable(getSidebarDestination("automations"))).toBe(true);
  });

  it("requires the host methods in a browser session", () => {
    vi.stubGlobal("window", {
      coworkBrowserHost: true,
      coworkBrowserHostInfo: { desktopMethods: { listRoutines: true } },
    });
    expect(isSidebarDestinationAvailable(getSidebarDestination("automations"))).toBe(true);
    expect(isSidebarDestinationAvailable(getSidebarDestination("inbox"))).toBe(false);
    expect(isSidebarDestinationAvailable(getSidebarDestination("build"))).toBe(true);
  });
});
