# L1-01: Browser task.create admission trace

Status: Implemented on `gptbranch`. Source-level compatibility check complete. Type check and runtime tests not run.
Reviewed revision: `b9e4f66459487349c622a1bf6f1e3dd2b6fea782`.

## Findings

- Definite rejection of this attempt: an unavailable workspace raises `INVALID_REQUEST` in `createBrowserTaskMethods` before `createTaskIdempotent` is called. This does not rule out an earlier admission under the same key.
- Unknown outcome: `startAdmittedTask` failure occurs after `createTaskIdempotent` returned and is reported as `OUTCOME_UNKNOWN`. A missing admission receipt also maps to `OUTCOME_UNKNOWN`. Preserve the original key and payload and reconcile using `task.admission.get`. A timeout or disconnect while a mutation is pending is also `OUTCOME_UNKNOWN`.
- A key conflict does not establish that no task exists. Keep the key and reconcile; do not generate a fresh key automatically.
- The dispatcher sends `code`, `message`, and `retryable`; the browser transport exposes the code and retryable flag on `WebTransportError`. There is no structured admission phase. The dispatcher can also emit `INVALID_REQUEST` after the handler has run, for example when the serialized result exceeds the response limit. Therefore neither `INVALID_REQUEST` nor `retryable: false` is proof of non-admission. Do not classify by message text.

## Separate implementation microtask

Expose an explicit pre-admission rejection signal for the verified workspace check. Do not change the generic meaning of `INVALID_REQUEST`. Do not let a rejection of a later retry erase an earlier unknown outcome without reconciliation.

Acceptance: with a fresh key and an unavailable workspace, confirm zero admission calls and a structured rejection that permits correcting the draft. With a successful admission followed by start failure or lost reply, confirm the original key and payload are retained and retry does not create a second task. A post-handler response failure must not unlock a fresh submission.

## Implementation (gptbranch)

- `44809513`: adds `NOT_ADMITTED` to `WEB_ERROR_CODES`; updates the missing-workspace backend test. Incomplete alone.
- `2b648d84`: the unavailable-workspace check in `task.create` throws `NOT_ADMITTED`. Other rejections unchanged.
- `e3d9f44c`: `BrowserTaskComposer.submit` releases the key and restores an editable draft only when a fresh-key request receives `NOT_ADMITTED`. Same-key retries keep the key and reconcile.

## Compatibility check for the new error code

Source search for `WebErrorCode` and `WEB_ERROR_CODES` (upstream default-branch index):

- `src/shared/host-api/contracts.ts`: defines the array and derived type.
- `src/renderer-web/transport.ts`: validates incoming error codes with `WEB_ERROR_CODES.includes`, so `NOT_ADMITTED` is accepted because it is in the shared array. `WebTransportError.code` exposes it to the composer.
- `src/host/web/WebApplication.ts`: `WebApplicationError` takes any `WebErrorCode`; no per-code table found.
- `src/shared/host-api/git.ts`: stores a `WebErrorCode`; no per-code handling.

No exhaustive `Record<WebErrorCode, ...>` map or `switch` was found. This is a search result, not a compiler result; `npx tsc --noEmit` remains the confirming check.

## Open items

- Run `npx tsc --noEmit` and `npx vitest run src/host/services/__tests__/browser-task-methods.test.ts`.
- No frontend test covers `BrowserTaskComposer`; fresh-key draft restoration and same-key retention are untested.
- A refused same-key retry still leaves the draft locked (pre-existing behavior).

## Source locations

- `src/host/services/browser-task-methods.ts`: `createBrowserTaskMethods`, `task.create`, `task.admission.get`.
- `src/host/web/WebApplication.ts`: `dispatchRpc`, `asWebError`.
- `src/renderer-web/transport.ts`: `WebTransportError`, `request`, `handleMessage`, `rejectPending`.
- `src/renderer-web/main.tsx`: `BrowserTaskComposer.submit`.
