import { useEffect, useState } from "react";
import { api } from "./types";
import { useApp } from "./context";
import { Badge, Button, PageHead } from "./ui";

type Registration = {
  learner_id: string;
  registered_at: string;
  reviewed_at: string | null;
};
type Registry = { pending: number; records: Registration[] };

export function StudentRegistrations() {
  const { t, date } = useApp();
  const [registry, setRegistry] = useState<Registry | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  async function load() {
    setBusy(true);
    setError(false);
    try {
      setRegistry(await api("/owner/student-registrations"));
    } catch {
      setRegistry(null);
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    void load();
  }, []);
  async function review(id: string) {
    setBusy(true);
    setError(false);
    try {
      await api(
        `/owner/student-registrations/${encodeURIComponent(id)}/review`,
        {},
      );
      await load();
    } catch {
      setError(true);
      setBusy(false);
    }
  }
  return (
    <>
      <PageHead
        title="Student registrations"
        subtitle="Owner-only review of verified portal registrations. Reviewing does not grant student access."
      >
        <Button onClick={() => void load()} disabled={busy}>
          {t("Refresh")}
        </Button>
      </PageHead>
      <section className="card" aria-label={t("Student registrations")}>
        <p role="status" aria-live="polite">
          {busy
            ? t("Loading…")
            : registry
              ? `${registry.pending} · ${t("Pending review")}`
              : ""}
        </p>
        {error && (
          <p role="alert">
            {t("Registration registry unavailable. Try again.")}
          </p>
        )}
        {registry && (
          <>
            <p>
              {t(
                "Latest 100 registrations. Contact details and access grants are not included.",
              )}
            </p>
            {!registry.records.length ? (
              <p>{t("No verified portal registrations yet.")}</p>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th scope="col">{t("Learner reference")}</th>
                      <th scope="col">{t("Registered")}</th>
                      <th scope="col">{t("Status")}</th>
                      <th scope="col">{t("Actions")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {registry.records.map((record) => (
                      <tr key={record.learner_id}>
                        <td>
                          <bdi>{record.learner_id}</bdi>
                        </td>
                        <td>{date(record.registered_at)}</td>
                        <td>
                          <Badge>
                            {t(
                              record.reviewed_at
                                ? "Reviewed"
                                : "Pending review",
                            )}
                          </Badge>
                        </td>
                        <td>
                          {!record.reviewed_at && (
                            <Button
                              disabled={busy}
                              onClick={() => void review(record.learner_id)}
                            >
                              {t("Mark reviewed")}
                            </Button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </section>
    </>
  );
}
