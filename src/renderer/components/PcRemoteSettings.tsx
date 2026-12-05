import { useEffect, useState } from "react";
import QRCode from "qrcode";

interface WebAccessStatus {
  enabled: boolean;
  running: boolean;
  url?: string;
  publicOrigin?: string;
  error?: string;
}

interface SignInLink {
  url: string;
  expiresAt: number;
}

export function PcRemoteSettings() {
  const [enabled, setEnabled] = useState(false);
  const [status, setStatus] = useState<WebAccessStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [toggling, setToggling] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [signInUrl, setSignInUrl] = useState<string | null>(null);
  const [expiresAt, setExpiresAt] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const loadState = async () => {
    try {
      const api = (window as Any).electronAPI;
      const settings = await api.getWebAccessSettings();
      const s = await api.getWebAccessStatus();
      setEnabled(Boolean(settings?.enabled));
      if (s) setStatus(s);
    } catch {
      // Not available
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadState();
  }, []);

  const generateQr = async () => {
    setError(null);
    try {
      const api = (window as Any).electronAPI;
      const link: SignInLink = await api.createWebAccessSignInLink();
      const dataUrl = await QRCode.toDataURL(link.url, { width: 220, margin: 2 });
      setSignInUrl(link.url);
      setExpiresAt(link.expiresAt);
      setQrDataUrl(dataUrl);
    } catch (err: Any) {
      setError(err?.message || "Could not generate QR code.");
    }
  };

  const handleToggle = async (nextEnabled: boolean) => {
    setToggling(true);
    setError(null);
    try {
      const api = (window as Any).electronAPI;
      await api.saveWebAccessSettings({
        enabled: nextEnabled,
        browserApplicationEnabled: nextEnabled,
      });
      setEnabled(nextEnabled);
      const s = await api.getWebAccessStatus();
      if (s) setStatus(s);
      if (nextEnabled) {
        await generateQr();
      } else {
        setQrDataUrl(null);
        setSignInUrl(null);
        setExpiresAt(null);
      }
    } catch (err: Any) {
      setError(err?.message || "Failed to update Remote Control.");
    } finally {
      setToggling(false);
    }
  };

  const handleCopy = async () => {
    if (!signInUrl) return;
    await navigator.clipboard.writeText(signInUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleSignOutAll = async () => {
    try {
      await (window as Any).electronAPI.signOutWebAccessBrowsers();
      setQrDataUrl(null);
      setSignInUrl(null);
    } catch (err: Any) {
      setError(err?.message || "Could not sign out browsers.");
    }
  };

  if (loading) {
    return <div className="settings-section">Loading PC Remote via Phone...</div>;
  }

  const secondsLeft = expiresAt ? Math.max(0, Math.round((expiresAt - Date.now()) / 1000)) : null;

  return (
    <div className="settings-section">
      <div className="settings-section-header">
        <h2>PC Remote via Phone</h2>
        <p className="settings-description">
          Enable Remote Control to monitor and interact with CoWork OS from your phone&apos;s
          browser by scanning a QR code.
        </p>
      </div>

      <div className="settings-card" style={{ padding: "16px", marginBottom: "16px" }}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "12px",
          }}
        >
          <div>
            <div style={{ fontWeight: 600 }}>Enable Remote Control</div>
            <div className="settings-description" style={{ marginTop: "4px" }}>
              {status?.running
                ? `Running${status.publicOrigin ? ` (${status.publicOrigin})` : status.url ? ` (${status.url})` : ""}`
                : "Turn on to generate a one-time QR code for your phone"}
            </div>
          </div>
          <label className="switch">
            <input
              type="checkbox"
              checked={enabled}
              disabled={toggling}
              onChange={(e) => void handleToggle(e.target.checked)}
            />
            <span className="slider round" />
          </label>
        </div>
      </div>

      {error && (
        <div className="settings-error" style={{ marginBottom: "12px", color: "#ef4444" }}>
          {error}
        </div>
      )}

      {enabled && (
        <div className="settings-card" style={{ padding: "16px" }}>
          <div style={{ display: "flex", gap: "12px", flexWrap: "wrap", marginBottom: "16px" }}>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void generateQr()}
            >
              {qrDataUrl ? "Refresh QR Code" : "Show QR Code"}
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => void handleSignOutAll()}
            >
              Sign Out All Phones
            </button>
          </div>

          {qrDataUrl && (
            <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-start", gap: "12px" }}>
              <img
                src={qrDataUrl}
                alt="PC Remote via Phone QR Code"
                style={{
                  width: 220,
                  height: 220,
                  borderRadius: 8,
                  background: "#fff",
                  padding: 8,
                }}
              />
              {secondsLeft !== null && (
                <div className="settings-description">
                  Scan with your phone&apos;s camera. Link expires in ~{secondsLeft}s.
                </div>
              )}
              {signInUrl && (
                <div style={{ display: "flex", gap: "8px", alignItems: "center", width: "100%" }}>
                  <input
                    type="text"
                    readOnly
                    value={signInUrl}
                    style={{ flex: 1, fontSize: "12px" }}
                  />
                  <button type="button" className="btn btn-secondary" onClick={() => void handleCopy()}>
                    {copied ? "Copied" : "Copy"}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
