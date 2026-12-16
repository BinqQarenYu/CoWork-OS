import { describe, expect, it } from "vitest";

import { groupSettingsSidebarItems, settingsSidebarItems } from "../Settings";

describe("settings sidebar groups", () => {
  it("keeps every group's items together, so each header is followed by its own items", () => {
    const groups = settingsSidebarItems.map((item) => item.group);
    const seen = new Set<string>();
    for (let index = 0; index < groups.length; index += 1) {
      if (index > 0 && groups[index] !== groups[index - 1]) {
        expect(seen.has(groups[index])).toBe(false);
      }
      seen.add(groups[index]);
    }
  });

  it("organizes settings into 5 plain-English sections with Memory in Safety & Privacy and Skills/PC Remote/Blender in Connections", () => {
    const groupOf = (tab: string) => settingsSidebarItems.find((item) => item.tab === tab)?.group;
    const tabsInGroup = (group: string) =>
      settingsSidebarItems.filter((item) => item.group === group).map((item) => item.tab);

    const uniqueGroups = [...new Set(settingsSidebarItems.map((item) => item.group))];
    expect(uniqueGroups).toEqual([
      "General",
      "AI Brain",
      "Connections",
      "Safety & Privacy",
      "Advanced",
    ]);
    expect(groupOf("memory")).toBe("Safety & Privacy");
    expect(tabsInGroup("AI Brain")).toEqual(["aimodels"]);
    expect(tabsInGroup("Connections")).toEqual([
      "addtools",
      "integrations",
      "pcremote",
      "whatsapp",
      "telegram",
      "mcp",
      "skills",
      "browser",
    ]);
  });

  it("keeps first-seen group order and item order inside a group", () => {
    expect(
      groupSettingsSidebarItems([
        { group: "A", id: 1 },
        { group: "B", id: 2 },
        { group: "A", id: 3 },
        { group: "C", id: 4 },
        { group: "B", id: 5 },
      ]).map((item) => item.id),
    ).toEqual([1, 3, 2, 5, 4]);
  });
});
