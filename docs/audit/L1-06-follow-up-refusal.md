# L1-06: Follow-up refused before delivery

Status: Implemented on `gptbranch` (`3753fdc`). Type check, tests and app run not done.

## Finding

The browser follow-up form kept a fresh request key pending after any error. When the host refused the follow-up outright (for example the workspace lost write permission, or the task left the workspace), every retry with the same key failed the same way and the message stayed locked. Same class of problem as L1-01 for task create.

## Why no backend change

Unlike task create, the follow-up host already has an authoritative check: a durable receipt keyed by a stable message id (`task.followUp.receipt`). `found: false` after the request finished means the message was not admitted. So the browser can decide safely without a new error code.

Backend refusal paths in `browser-follow-up-methods.ts`:

| Path | Code | Before admission? |
|---|---|---|
| `parseFollowUpRequest` / `requireTaskScope` / `validateQuoteSource` / media resolution | `INVALID_REQUEST` | Yes |
| `admitFollowUp`, stale turn, receipt checked and absent | `STALE_STATE` | Confirmed rejection |
| Dispatcher post-handler failure (e.g. oversized reply) | `INVALID_REQUEST` | No, but then the receipt exists |

## Rule implemented (browser only)

Release the key and return the message for editing only when all three hold:

1. The attempt used a fresh key (no earlier attempt can still be in flight).
2. The error code is `STALE_STATE`, `INVALID_REQUEST` or `NOT_ADMITTED`.
3. The receipt lookup made after the error succeeded and returned `found: false`.

Everything else keeps the key: timeouts, `OUTCOME_UNKNOWN`, `CONFLICT`, a failed receipt lookup, and any same-key retry.

## Verify

```
npx tsc --noEmit
```

Manual: remove write permission from the workspace, send a follow-up from the browser; the message should come back editable with the host's error.

## Not changed

- Task create still uses `NOT_ADMITTED` for an unavailable workspace only (L1-01). Its agent-role, media and access-profile rejections are also pre-admission, but the browser composer does not send those fields today.
