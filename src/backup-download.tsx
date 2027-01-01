import { useState } from "react";
import { Database } from "lucide-react";
import { useApp } from "./context";
import { Button, Dialog } from "./ui";

export function BackupDownloadButton() {
  const { data, t } = useApp();
  const mfa = !!data.users.find((u) => u.id === data.user.id)?.totp_enabled;
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const clear = () => {
    setPassword("");
    setCode("");
  };
  const close = () => {
    if (busy) return;
    clear();
    setError("");
    setOpen(false);
  };
  async function download(e: React.FormEvent) {
    e.preventDefault();
    if (busy || !password || (mfa && !/^\d{6}$/.test(code))) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/admin/backup", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password, code }),
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => null);
        throw Error(payload?.error || "Backup download failed.");
      }
      if (
        !response.headers
          .get("content-type")
          ?.startsWith("application/vnd.sqlite3")
      )
        throw Error("Backup download failed.");
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `luminol-backup-${new Date().toISOString().slice(0, 10)}.sqlite`;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setOpen(false);
    } catch (e) {
      setError(t(e instanceof Error ? e.message : "Backup download failed."));
    } finally {
      clear();
      setBusy(false);
    }
  }
  return (
    <>
      <Button icon={<Database size={16} />} onClick={() => setOpen(true)}>
        {t("Download backup")}
      </Button>
      {open && (
        <Dialog title={t("Confirm backup download")} onClose={close}>
          <form className="form-body" onSubmit={download}>
            <p className="form-hint">
              {t(
                "This file contains private records and authentication material. Store it securely.",
              )}
            </p>
            <label className="field">
              <span>{t("Current password")}</span>
              <input
                type="password"
                autoComplete="current-password"
                required
                maxLength={200}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </label>
            {mfa && (
              <label className="field">
                <span>{t("Authenticator code")}</span>
                <input
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  pattern="[0-9]{6}"
                  maxLength={6}
                  required
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
                />
              </label>
            )}
            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}
            <div className="dialog-footer">
              <Button type="button" disabled={busy} onClick={close}>
                {t("Cancel")}
              </Button>
              <Button
                type="submit"
                variant="primary"
                disabled={busy || !password || (mfa && code.length !== 6)}
              >
                {t("Download backup")}
              </Button>
            </div>
          </form>
        </Dialog>
      )}
    </>
  );
}
