# L1-04: Settings sidebar search and deep links

Status: Audit complete. One fix prepared as a patch. Type check, tests and app run not done.
Reviewed: `src/renderer/components/Settings.tsx` on `gptbranch` at `edad04d` (before the L1-03 patch).

## What was checked

- Every `sidebarSearchEntries` key against the `sidebarItems` tabs.
- `findSettingsSidebarSearchEntry` matching and the `SettingsSidebar` click target.
- `handleSidebarItemSelect` for each sub-tab target.
- `initialTab` normalization against the tabs that actually render a panel.

## Findings

1. **Bug (fixed by patch): the `identity` deep link opens the wrong panel.** `SettingsTab` includes `"identity"`, and the Integrations sub-tab state already reads `initialTab === "identity"`. But `normalizedInitialTab` only maps `"git"` and `"connectors"` to `"integrations"`. With `initialTab="identity"`, `activeTab` stays `"identity"`, which has no panel branch, so the content falls through to the final default branch and no sidebar item is highlighted. On a browser host it shows "unavailable" because `BROWSER_SETTINGS_METHODS` has no `identity` entry. No caller passing `"identity"` was found by code search, but the code search index skips `Settings.tsx` itself, so this is a latent path that the type allows.
2. **No issue: search entries and sidebar items line up.** Every search-entry key is a real sidebar tab. Every sub-tab target (`aiModelsSubTab`, `automationsSubTab`, `integrationsSubTab`, `skillsSubTab`, `accessSubTab`, `secondaryChannel`) is handled in `handleSidebarItemSelect`.
3. **Low, not changed: four tabs match by label only.** `whatsapp`, `pcremote`, `telegram` and `slack` have no extra search terms, so searches such as "phone" or "remote control" do not find PC Remote. Adding terms is a product wording choice.
4. **Covered elsewhere: search ignores browser-host availability.** Search can open a tab the browser host cannot serve; the content then shows the existing "unavailable on this browser host" message. For Automations sections this is handled by L1-03.

## Fix

`docs/audit/patches/L1-04-settings.patch` adds `"identity"` to the Integrations normalization list (one line). It was checked with `git apply --check` both before and after the L1-03 patch.

```
git checkout gptbranch
git pull
git apply docs/audit/patches/L1-03-settings.patch
git apply docs/audit/patches/L1-04-settings.patch
git add src/renderer/components/Settings.tsx
git commit -m "fix(settings): wire L1-03 automations gate and L1-04 identity deep link"
git push
```

## Verify

```
npx tsc --noEmit
npx vitest run src/renderer/components/__tests__/settings-sidebar-search.test.ts src/renderer/components/__tests__/AutomationSubtabNavigation.test.ts
```

Manual: open Settings with `initialTab="identity"`; Integrations should be highlighted with the Identity sub-tab open.
