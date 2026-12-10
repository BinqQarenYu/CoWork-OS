# L1-05: Request-key handling across browser actions

Status: Audit complete. One fix committed (`361c20a`). Type check, tests and app run not done.
Scope: every browser (`src/renderer-web`) action that sends a mutation with an operation key: task create, follow-up, cancellation, approvals and input requests.

## Decision record

Policy when the browser cannot store a request key (sessionStorage disabled or full):

| Action | Behavior | Why |
|---|---|---|
| Task create (L1-02) | Send, warn the user | Primary work action. Blocking would disable task creation in storage-restricted browsers. Duplicate risk only arises if the page reloads before the reply, and the user is told this. |
| Follow-up (L1-05, fixed) | Send, warn the user | Same reasoning as task create. Previously silent. |
| Cancellation | Block (existing) | Already implemented deliberately with explicit messages. Not changed. |
| Approvals / input requests | Send silently (existing) | Each response carries `expectedVersion` (and a revision hash for approvals), so a replay with a new key cannot apply twice. Low risk; not changed. |

## Findings

1. **Fixed: follow-up ignored storage failure.** `writeFollowUpDraft` swallowed errors. It now returns whether the write succeeded, and the follow-up form shows the same warning as the task composer. Commit `361c20a` (13 lines added, 5 removed).
2. **Inconsistent but intentional: cancellation blocks.** Documented above; left as is.
3. **Low: governance writes the key in an effect.** `TaskGovernance` saves the attempt through `useEffect` after `setAttempt`, so a reload in the same instant could lose it. Version checks on the host prevent double application. Not changed.
4. **Checked, not a bug: `crypto.randomUUID` without fallback.** `transport.ts`, `main.tsx`, `TaskFollowUp.tsx`, `TaskGovernance.tsx`, `TaskArtifacts.tsx` and `WorkspaceTerminal.tsx` call `crypto.randomUUID()`, which exists only in secure contexts. The host requires trusted HTTPS proxy metadata for remote mode (see `WebApplication.test.ts`), and local mode is localhost, which browsers treat as secure. So every supported way of opening the browser app has `randomUUID`. `TaskCancellation` has a fallback anyway; harmless.

## Verify

```
npx tsc --noEmit
```

Manual: in a browser with sessionStorage blocked, send a follow-up; the warning should appear and the follow-up should still be delivered.

## Source locations

- `src/renderer-web/TaskFollowUp.tsx`: `submit`, `writeFollowUpDraft`.
- `src/renderer-web/TaskCancellation.tsx`: `cancelOrReconcile`, `writePendingCancellation`.
- `src/renderer-web/TaskGovernance.tsx`: `respondApproval`, `respondInput`, `writeAttempt`.
- `src/host/web/WebApplication.ts`: remote-mode HTTPS requirement.
