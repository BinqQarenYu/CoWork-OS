# L1-03: Automations settings gate (browser host)

Status: Implemented on `gptbranch` in two parts. Type check, tests and app run not done.

## Findings

1. **Parent gate too strict (dead path).** `Settings.tsx` gates every settings tab on a browser host with `BROWSER_SETTINGS_METHODS[activeTab]`. For `automations` that list is `AUTOMATION_SUBTAB_METHOD_REQUIREMENTS.routines`. A host without the full Routines method set shows "This setting is unavailable" for the whole tab, so Task Queue, Workflow Intelligence, Scheduled Tasks, Webhooks and Event Triggers are unreachable even when the host supports them. The fallback in `getInitialAutomationSubtab` (first available section) can never run in that case.
2. **Search and deep links skip the section gate.** `handleSidebarItemSelect` sets `automationsSubTab` from a search target (for example `watchdog` -> `queue`) without checking availability. The tab button is disabled, but the section's panel still renders and calls methods the host does not expose.
3. **No usable section.** `getInitialAutomationSubtab` returns `routines` even when no section is available. Finding 1 hid this; after fixing 1 it must not render the Routines panel.

## Fix

- `AutomationSubtabNavigation.tsx`: adds `hasAnyAvailableAutomationSubtab(isBrowserHost, hasMethods)`. Tests added.
- `Settings.tsx` (patch file, see below):
  - The browser gate for `automations` uses `hasAnyAvailableAutomationSubtab` instead of the Routines list. Other tabs unchanged.
  - Section content renders only when the active section is available; otherwise its existing unavailable message is shown. Covers findings 2 and 3.
- Desktop app: no behavior change (`isBrowserHost` false keeps every section available).

## Apply the Settings.tsx part

`Settings.tsx` is about 394 KB, too large to edit through the GitHub API. The change is a 4-hunk patch, checked with `git apply --check` against the `gptbranch` copy:

```
git checkout gptbranch
git pull
git apply docs/audit/patches/L1-03-settings.patch
git add src/renderer/components/Settings.tsx
git commit -m "fix(settings/automations): wire any-section gate and section content guard. Refs L1-03."
git push
```

Until applied, the new helper is exported but unused, and the behavior is unchanged.

## Verify

```
npx vitest run src/renderer/components/__tests__/AutomationSubtabNavigation.test.ts
npx tsc --noEmit
```

Manual: on a browser host exposing only `getQueueSettings` and `saveQueueSettings`, Settings > Automations should open on Task Queue; searching "triggers" should show the Event Triggers unavailable message, not the panel.

## Source locations

- `src/renderer/components/Settings.tsx`: `BROWSER_SETTINGS_METHODS`, `handleSidebarItemSelect`, browser gate in the settings content, `activeTab === "automations"` block.
- `src/renderer/components/AutomationSubtabNavigation.tsx`.
