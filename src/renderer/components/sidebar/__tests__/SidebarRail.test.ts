import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SidebarRail } from "../SidebarRail";
import type { SidebarRailProps } from "../SidebarRail";

function renderRail(props: Partial<SidebarRailProps> = {}) {
  return renderToStaticMarkup(
    React.createElement(SidebarRail, {
      activeId: "home",
      onNavigate: () => {},
      onOpenSettings: () => {},
      initialPinnedIds: [],
      ...props,
    }),
  );
}

describe("SidebarRail", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("renders the 4 streamlined destinations (Chat, Outputs, Routines, Connections) with Settings last and no More clutter", () => {
    const markup = renderRail();
    const order = ["Chat", "Outputs", "Routines", "Connections", "Settings"].map((label) =>
      markup.indexOf(`aria-label="${label}"`),
    );

    expect(order.every((index) => index >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(markup).not.toContain('aria-label="More"');
    expect(markup).not.toContain('aria-label="Mission Control"');
    expect(markup).not.toContain('aria-label="Devices"');
  });

  it("marks the active destination as the current page", () => {
    const markup = renderRail({ activeId: "automations" });
    expect(markup).toMatch(
      /class="sidebar-rail-btn active"[^>]*aria-current="page"[^>]*aria-label="Routines"/,
    );
  });

  it("shows an installable update as its own item above Settings", () => {
    const markup = renderRail({ updateAvailable: true, onViewUpdate: () => {} });
    expect(markup).toMatch(
      /class="sidebar-rail-btn sidebar-rail-update"[^>]*aria-label="Update available"[\s\S]*aria-label="Settings"/,
    );
    expect(markup).not.toContain("sidebar-rail-dot");
  });

  it("only flags Settings when the update can't be installed here", () => {
    const markup = renderRail({
      updateAvailable: true,
      updateSupported: false,
      onViewUpdate: () => {},
    });
    expect(markup).not.toContain("sidebar-rail-update");
    expect(markup).toContain('aria-label="Settings, update available"');
    expect(markup).toContain("sidebar-rail-dot");
  });

  it("shows icons only, naming each destination in its tooltip with Ctrl+1–4", () => {
    const markup = renderRail();
    expect(markup).not.toContain("sidebar-rail-label");
    expect(markup).toMatch(/aria-keyshortcuts="Control\+1" data-tooltip="Chat \(Ctrl\+1\)"/);
    expect(markup).toMatch(/aria-keyshortcuts="Control\+2" data-tooltip="Outputs \(Ctrl\+2\)"/);
    expect(markup).toMatch(/aria-keyshortcuts="Control\+3" data-tooltip="Routines \(Ctrl\+3\)"/);
    expect(markup).toMatch(
      /aria-keyshortcuts="Control\+4" data-tooltip="Connections \(Ctrl\+4\)"/,
    );
    expect(markup).not.toMatch(/aria-label="Settings"[^>]*aria-keyshortcuts/);
  });

  it("uses ⌘ on macOS", () => {
    vi.stubGlobal("window", { electronAPI: { getPlatform: () => "darwin" } });
    const markup = renderRail();
    expect(markup).toMatch(/aria-keyshortcuts="Meta\+2" data-tooltip="Outputs \(⌘2\)"/);
  });

  it("follows a saved order, and the shortcuts follow it", () => {
    const markup = renderRail({ initialRailOrder: ["automations", "home"] });
    const order = ["Routines", "Chat", "Outputs", "Connections"].map((label) =>
      markup.indexOf(`aria-label="${label}"`),
    );
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(markup).toMatch(/data-tooltip="Routines \(Ctrl\+1\)"/);
  });

  it("marks Settings as the current page while Settings is open", () => {
    const open = renderRail({ activeId: null, settingsActive: true });
    expect(open).toMatch(
      /class="sidebar-rail-btn active"[^>]*aria-current="page"[^>]*aria-label="Settings"/,
    );
    expect(renderRail()).not.toMatch(/aria-current="page"[^>]*aria-label="Settings"/);
  });

  it("lets destinations be dragged, but not Settings", () => {
    const markup = renderRail();
    expect(markup).toMatch(/draggable="true"[^>]*aria-label="Chat"/);
    expect(markup).not.toMatch(/draggable="true"[^>]*aria-label="Settings"/);
  });
});
