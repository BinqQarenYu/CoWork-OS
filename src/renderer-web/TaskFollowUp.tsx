import { useEffect, useRef, useState } from "react";
import type { WebSessionBootstrap } from "../shared/host-api/contracts";
import { BrowserHostTransport, WebTransportError } from "./transport";

type PendingFollowUp = { key: string; message: string };
type FollowUpDraft = { message: string; pending: PendingFollowUp | null };
type FollowUpReceipt = {
  found: boolean;
  state: "admitted" | "pending" | "unavailable";
};

const UNSTORED_KEY_WARNING =
  "Browser storage is unavailable, so keep this page open until the host replies. Reloading would lose the request key needed to check this follow-up.";

/** Host refusals that, with no durable receipt, mean this attempt was not delivered. */
const REFUSED_BEFORE_DELIVERY = new Set(["STALE_STATE", "INVALID_REQUEST", "NOT_ADMITTED"]);

export function TaskFollowUp({
  taskId,
  workspaceId,
  session,
  transport,
  connected,
}: {
  taskId: string;
  workspaceId: string;
  session: WebSessionBootstrap;
  transport: BrowserHostTransport | null;
  connected: boolean;
}) {
  const storageKey = `cowork:web:follow-up:${session.host.installationId}:${session.host.profileId}:${workspaceId}:${taskId}`;
  const [draftScope, setDraftScope] = useState(storageKey);
  const currentScope = useRef(storageKey);
  const [draft, setDraft] = useState<FollowUpDraft>(() => readFollowUpDraft(storageKey));
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  currentScope.current = storageKey;
  if (draftScope !== storageKey) {
    setDraftScope(storageKey);
    setDraft(readFollowUpDraft(storageKey));
    setBusy(false);
    setNotice("");
    setError("");
  }

  useEffect(() => {
    writeFollowUpDraft(storageKey, draft);
  }, [storageKey, draft]);

  useEffect(() => {
    if (!connected || !transport || busy || !draft.pending) return;
    let active = true;
    void transport
      .request<unknown>("task.followUp.receipt", {
        taskId,
        workspaceId,
        operationKey: draft.pending.key,
      })
      .then((result) => {
        if (!active) return;
        const receipt = parseReceipt(result);
        if (receipt.found && receipt.state !== "unavailable") {
          setDraft({ message: "", pending: null });
          setNotice("The host confirmed this follow-up.");
          setError("");
        } else if (receipt.found) {
          setDraft({ message: draft.pending!.message, pending: null });
          setError("The host could not deliver this follow-up. Review it before sending again.");
        } else {
          setNotice("The host has not confirmed this follow-up. Retry with the same key.");
        }
      })
      .catch(() => {
        if (active) setError("Follow-up status is unavailable. Keep this request for retry.");
      });
    return () => {
      active = false;
    };
  }, [connected, transport, taskId, workspaceId, draft.pending, busy]);

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!connected || !transport || busy) return;
    // A fresh key has never been sent, so no earlier attempt can still be in flight for it.
    const isFreshRequest = draft.pending === null;
    const request = draft.pending ?? {
      key: crypto.randomUUID(),
      message: draft.message.trim(),
    };
    if (!request.message) return;
    const nextDraft = { message: request.message, pending: request };
    // If storage refuses the key, the follow-up still runs, but a reload before the
    // reply would lose the only handle for checking its outcome.
    const keyStored = writeFollowUpDraft(storageKey, nextDraft);
    setDraft(nextDraft);
    setBusy(true);
    setNotice(keyStored ? "" : UNSTORED_KEY_WARNING);
    setError("");
    try {
      const result = await transport.request<unknown>(
        "task.followUp",
        { taskId, workspaceId, message: request.message },
        { operationKey: request.key, mutation: true, timeoutMs: 120_000 },
      );
      if (currentScope.current !== storageKey) return;
      acceptReceipt(result, request);
    } catch (cause) {
      if (currentScope.current !== storageKey) return;
      let receiptMissing = false;
      try {
        const result = await transport.request<unknown>("task.followUp.receipt", {
          taskId,
          workspaceId,
          operationKey: request.key,
        });
        if (currentScope.current !== storageKey) return;
        if (acceptReceipt(result, request)) return;
        receiptMissing = true;
      } catch {
        // Keep the exact operation key and message for a deliberate retry.
      }
      if (
        isFreshRequest &&
        receiptMissing &&
        cause instanceof WebTransportError &&
        REFUSED_BEFORE_DELIVERY.has(cause.code)
      ) {
        // The host refused this attempt and holds no receipt for the key: release it.
        setDraft({ message: request.message, pending: null });
        setNotice("");
        setError(`${cause.message} The follow-up was not delivered. Edit it and send again.`);
        return;
      }
      const failure = cause instanceof Error ? cause.message : "The follow-up outcome is unknown.";
      setError(keyStored ? failure : `${failure} ${UNSTORED_KEY_WARNING}`);
    } finally {
      if (currentScope.current === storageKey) setBusy(false);
    }
  };

  const acceptReceipt = (value: unknown, request: PendingFollowUp): boolean => {
    const receipt = parseReceipt(value);
    if (!receipt.found) return false;
    if (receipt.state === "unavailable") {
      setDraft({ message: request.message, pending: null });
      setError("The host could not deliver this follow-up. Review it before sending again.");
      return true;
    }
    setDraft({ message: "", pending: null });
    setNotice("Follow-up accepted by your CoWork host.");
    setError("");
    return true;
  };

  return (
    <section className="web-follow-up" aria-label="Continue task">
      <h3>Continue this task</h3>
      <form onSubmit={(event) => void submit(event)}>
        <label htmlFor="web-follow-up-message">Message</label>
        <textarea
          id="web-follow-up-message"
          value={draft.message}
          maxLength={64_000}
          disabled={busy || Boolean(draft.pending)}
          onChange={(event) => setDraft({ message: event.target.value, pending: null })}
          required
        />
        <button type="submit" disabled={!connected || busy || !draft.message.trim()}>
          {busy ? "Sending…" : draft.pending ? "Retry same follow-up" : "Send follow-up"}
        </button>
      </form>
      {notice && (
        <p className="web-muted" role="status">
          {notice}
        </p>
      )}
      {error && (
        <p className="web-inline-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

function parseReceipt(value: unknown): FollowUpReceipt {
  if (
    !isRecord(value) ||
    typeof value.found !== "boolean" ||
    (value.state !== "admitted" && value.state !== "pending" && value.state !== "unavailable")
  ) {
    throw new Error("The host returned an invalid follow-up receipt.");
  }
  return { found: value.found, state: value.state };
}

function readFollowUpDraft(storageKey: string): FollowUpDraft {
  try {
    const raw = window.sessionStorage.getItem(storageKey);
    if (!raw) return { message: "", pending: null };
    const value: unknown = JSON.parse(raw);
    if (!isRecord(value)) return { message: "", pending: null };
    const message = typeof value.message === "string" ? value.message.slice(0, 64_000) : "";
    const pending = value.pending;
    if (
      isRecord(pending) &&
      typeof pending.key === "string" &&
      /^[A-Za-z0-9._:-]{8,128}$/.test(pending.key) &&
      typeof pending.message === "string" &&
      pending.message.length <= 64_000
    ) {
      return { message: pending.message, pending: { key: pending.key, message: pending.message } };
    }
    return { message, pending: null };
  } catch {
    return { message: "", pending: null };
  }
}

/** Returns false when browser storage rejected the write; the in-memory draft still works. */
function writeFollowUpDraft(storageKey: string, draft: FollowUpDraft): boolean {
  try {
    if (!draft.message && !draft.pending) window.sessionStorage.removeItem(storageKey);
    else window.sessionStorage.setItem(storageKey, JSON.stringify(draft));
    return true;
  } catch {
    return false;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
