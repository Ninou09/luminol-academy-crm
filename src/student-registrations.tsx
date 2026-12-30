import { useEffect, useState } from "react";
import { api } from "./types";
import { paymentReviewContact } from "./payment-review";
import { useApp } from "./context";
import { Badge, Button, Dialog, PageHead } from "./ui";

type Registration = {
  learner_id: string;
  registered_at: string;
  reviewed_at: string | null;
  association?: {
    contact_reference: string;
    contact_id: number | null;
    associated_at: string;
    associated_by: number;
  };
};
type Selection = {
  learner_id: string;
  contact_reference: string;
  contact_id: number;
  contact_created_at: string;
};
type Registry = {
  pending: number;
  registration_counts?: {
    received: number;
    reviewed_unassociated: number;
    associated: number;
    association_removed: number;
  };
  intake_configured?: boolean;
  records: Registration[];
};
const learnerReferencePattern = /^c[a-z0-9]{24}$/;

// Display only locally observable counts. The release-gated evidence and
// entitlement workflows must never be inferred from ordinary CRM records.
export function OwnerReviewOverview({
  registry,
  loading = false,
}: {
  registry: Registry | null;
  loading?: boolean;
}) {
  const { t, data, go } = useApp();
  if (!data.permissions.ownerRegistry) return null;
  const counts = registry?.registration_counts;
  const displayCount = (value: number | undefined, waiting = false) =>
    typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? (
      <bdi>{value}</bdi>
    ) : (
      t(waiting ? "Loading…" : "Unavailable")
    );
  const registrationCards = [
    { title: "Registrations received", value: counts?.received },
    { title: "Pending review", value: registry?.pending },
    {
      title: "Reviewed without association",
      value: counts?.reviewed_unassociated,
    },
    { title: "Associated", value: counts?.associated },
    { title: "Associated contact removed", value: counts?.association_removed },
  ];
  const workflows = [
    {
      title: "Application review",
      status: displayCount(
        data.permissions.admissions ? data.n8n?.pending : undefined,
      ),
      label: "Pending CRM inquiries",
      note: "Review these separate CRM inquiries in Admissions; they are not automatically linked to Portal accounts.",
      destination: "Admissions",
      allowed: data.permissions.admissions,
    },
    {
      title: "Payment evidence",
      status: t("Unavailable"),
      note: "Verified payment evidence for Portal access is not available here. Review local payment records separately.",
      destination: "Payments",
      allowed: data.permissions.editFinance,
    },
    {
      title: "Portal course access",
      status: t("Unavailable"),
      note: "CRM enrollment does not grant Portal access. Live access decisions and receipts are not available here.",
      destination: "Programs & Cohorts",
      allowed: data.permissions.admin,
    },
    {
      title: "Verified Zoom attendance",
      status: t("Unavailable"),
      note: "Staff attendance records in CRM are not proof of Zoom participation. Verified Zoom attendance is not available here.",
      destination: "Attendance",
      allowed: data.permissions.attendance,
    },
  ];
  return (
    <section className="panel" aria-labelledby="owner-reconciliation-title">
      <div className="panel-heading">
        <div>
          <h2 id="owner-reconciliation-title">
            {t("Owner reconciliation overview")}
          </h2>
          <p>
            {t(
              "Counts cover registrations already received by CRM, excluding deleted accounts. The registry may not include all Portal accounts.",
            )}
          </p>
        </div>
      </div>
      <div
        className="status-grid registration-count-grid"
        role="status"
        aria-live="polite"
      >
        {registrationCards.map(({ title, value }) => (
          <div className="status-card" key={title}>
            <small>{t(title)}</small>
            <strong>{displayCount(value, loading)}</strong>
          </div>
        ))}
      </div>
      <div className="status-grid">
        {workflows.map(
          ({ title, status, label, note, destination, allowed }) => (
            <div className="status-card" key={title}>
              <small>{t(title)}</small>
              <strong>{status}</strong>
              {label && <small>{t(label)}</small>}
              <p className="form-hint">{t(note)}</p>
              {allowed && (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => go(destination)}
                >
                  {t(destination)}
                </Button>
              )}
            </div>
          ),
        )}
      </div>
    </section>
  );
}

export function OwnerPaymentReviewButton({
  record,
  disabled = false,
}: {
  record: Registration;
  disabled?: boolean;
}) {
  const { data, t, profile } = useApp();
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  if (
    !data.permissions.ownerRegistry ||
    !data.permissions.finance ||
    !record.reviewed_at ||
    !record.association ||
    record.association.contact_id === null
  )
    return null;
  async function review() {
    setLoading(true);
    setFailed(false);
    try {
      const result = await api(
        `/owner/student-registrations/${encodeURIComponent(record.learner_id)}/payment-review`,
      );
      const id = paymentReviewContact(record, result?.selection, data.contacts);
      if (id === null) throw new Error("Review selection changed");
      profile(id, "Payments");
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        disabled={disabled || loading}
        onClick={() => void review()}
      >
        {t("Review local payments")}
      </Button>
      {failed && (
        <p role="alert">
          {t(
            "Unable to open the associated payment records. Refresh the registration and workspace, then try again.",
          )}
        </p>
      )}
    </>
  );
}

export function StudentRegistrations() {
  const { t, date, data } = useApp();
  const [registry, setRegistry] = useState<Registry | null>(null);
  const [lookupInput, setLookupInput] = useState("");
  const [activeLookup, setActiveLookup] = useState("");
  const [lookupError, setLookupError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [associating, setAssociating] = useState<Registration | null>(null);
  const [contactId, setContactId] = useState("");
  const [selection, setSelection] = useState<Selection | null>(null);
  const [identityCorroborated, setIdentityCorroborated] = useState(false);
  const [associationError, setAssociationError] = useState(false);
  const selectedContact = data.contacts.find(
    (contact) => String(contact.id) === contactId,
  );
  const selectionMatches = Boolean(
    associating &&
    selection &&
    selectedContact &&
    selection.learner_id === associating.learner_id &&
    selection.contact_id === selectedContact.id &&
    selection.contact_created_at === selectedContact.created_at,
  );
  useEffect(() => {
    if (!selectionMatches) setIdentityCorroborated(false);
  }, [selectionMatches]);
  function closeAssociation() {
    setAssociating(null);
    setSelection(null);
    setIdentityCorroborated(false);
  }
  function startAssociation(record: Registration) {
    setAssociating(record);
    setContactId("");
    setSelection(null);
    setIdentityCorroborated(false);
    setAssociationError(false);
  }
  async function prepareAssociation() {
    if (!associating || !selectedContact) return;
    setBusy(true);
    setSelection(null);
    setIdentityCorroborated(false);
    setAssociationError(false);
    try {
      const response = await api(
        `/owner/student-registrations/${encodeURIComponent(associating.learner_id)}/prepare-association`,
        {
          contact_id: selectedContact.id,
          contact_created_at: selectedContact.created_at,
        },
      );
      if (
        response.selection.learner_id !== associating.learner_id ||
        response.selection.contact_id !== selectedContact.id ||
        response.selection.contact_created_at !== selectedContact.created_at
      )
        throw new Error("Selection changed");
      setSelection(response.selection);
    } catch {
      setSelection(null);
      setAssociationError(true);
    } finally {
      setBusy(false);
    }
  }
  async function confirmAssociation() {
    if (
      !associating ||
      !selection ||
      !selectionMatches ||
      !identityCorroborated
    )
      return;
    setBusy(true);
    setAssociationError(false);
    try {
      await api(
        `/owner/student-registrations/${encodeURIComponent(associating.learner_id)}/associate`,
        {
          contact_id: selection.contact_id,
          contact_reference: selection.contact_reference,
          confirm: true,
        },
      );
      closeAssociation();
      await load();
    } catch {
      setIdentityCorroborated(false);
      setAssociationError(true);
      setBusy(false);
    }
  }
  async function load(learnerId = activeLookup) {
    setBusy(true);
    setError(false);
    setRegistry(null);
    try {
      const query = learnerId
        ? `?learner_id=${encodeURIComponent(learnerId)}`
        : "";
      setRegistry(await api(`/owner/student-registrations${query}`));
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
        subtitle="Owner-only review of verified portal registrations. Pending, reviewed and associated records do not grant student access."
      >
        <Button onClick={() => void load()} disabled={busy}>
          {t("Refresh")}
        </Button>
      </PageHead>
      <OwnerReviewOverview registry={registry} loading={busy} />
      <section className="card" aria-label={t("Student registrations")}>
        <p>
          {t(
            "Use the exact reference from the learner’s verified Portal account via an approved private handoff. A matching name is not proof of identity.",
          )}
        </p>
        <form
          className="toolbar"
          onSubmit={(event) => {
            event.preventDefault();
            if (busy) return;
            if (
              lookupInput.length !== 25 ||
              !learnerReferencePattern.test(lookupInput)
            ) {
              setLookupError(true);
              return;
            }
            setLookupError(false);
            setActiveLookup(lookupInput);
            void load(lookupInput);
          }}
        >
          <div className="search-field">
            <input
              value={lookupInput}
              onChange={(event) => {
                setLookupInput(event.target.value);
                setLookupError(false);
              }}
              placeholder={t("Exact learner reference")}
              aria-label={t("Exact learner reference")}
              aria-invalid={lookupError}
              aria-describedby={
                lookupError ? "registry-lookup-error" : undefined
              }
              disabled={busy}
              dir="ltr"
              spellCheck={false}
              autoComplete="off"
              autoCapitalize="none"
              maxLength={128}
            />
          </div>
          <Button type="submit" disabled={busy}>
            {t("Search")}
          </Button>
          <Button
            type="button"
            variant="ghost"
            disabled={busy || (!lookupInput && !activeLookup)}
            onClick={() => {
              setLookupInput("");
              setActiveLookup("");
              setLookupError(false);
              void load("");
            }}
          >
            {t("Clear")}
          </Button>
        </form>
        {lookupError && (
          <p id="registry-lookup-error" role="alert">
            {t("Enter the complete learner reference exactly.")}
          </p>
        )}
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
            <p className="info-box" role="status">
              {t(
                registry.intake_configured === true
                  ? "CRM registration receiver is configured. This does not confirm delivery from the Portal."
                  : registry.intake_configured === false
                    ? "CRM registration receiver is unavailable. This list shows only records already received; new signups may be missing."
                    : "CRM registration receiver status is unavailable. Delivery from the Portal has not been confirmed.",
              )}
            </p>
            <p>
              {activeLookup ? (
                <>
                  {t("Exact learner reference")}: <bdi>{activeLookup}</bdi>
                </>
              ) : (
                t(
                  "Up to 100 registrations, pending first. Contact details and access grants are not included.",
                )
              )}
            </p>
            {!registry.records.length ? (
              <p>
                {t(
                  activeLookup
                    ? "No verified registration matches this reference."
                    : "No verified portal registrations received by CRM yet.",
                )}
              </p>
            ) : (
              <div
                className="table-scroll"
                role="region"
                aria-label={t("Student registrations")}
                tabIndex={0}
              >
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
                              record.association
                                ? record.association.contact_id === null
                                  ? "Associated contact removed"
                                  : "Associated"
                                : record.reviewed_at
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
                          {record.reviewed_at && !record.association && (
                            <Button
                              disabled={busy}
                              onClick={() => startAssociation(record)}
                            >
                              {t("Associate existing contact")}
                            </Button>
                          )}
                          {record.association && (
                            <p>
                              <bdi>{record.association.contact_reference}</bdi>
                              {record.association.contact_id !== null && (
                                <span> · #{record.association.contact_id}</span>
                              )}
                            </p>
                          )}
                          <OwnerPaymentReviewButton
                            record={record}
                            disabled={busy}
                          />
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
      {associating && (
        <Dialog
          title={t("Associate existing contact")}
          onClose={() => {
            if (!busy) closeAssociation();
          }}
        >
          <p>
            {t("Learner reference")}: <bdi>{associating.learner_id}</bdi>
          </p>
          <p>
            {t(
              "Choose only the independently corroborated existing CRM contact. If uncertain, cancel. The association is permanent and does not grant student access.",
            )}
          </p>
          <label>
            {t("Select existing contact")}
            <select
              value={contactId}
              disabled={busy}
              onChange={(e) => {
                setContactId(e.target.value);
                setSelection(null);
                setIdentityCorroborated(false);
                setAssociationError(false);
              }}
            >
              <option value="">{t("Choose a contact")}</option>
              {data.contacts.map((contact) => (
                <option key={contact.id} value={String(contact.id)}>
                  #{contact.id} · {contact.name}
                </option>
              ))}
            </select>
          </label>
          {associationError && (
            <p role="alert">
              {t(
                "Association could not be saved. Check the selected contact and try again.",
              )}
            </p>
          )}
          {selection && !selectionMatches && (
            <p role="alert">
              {t(
                "The selected contact changed. Verify the current contact again before confirming.",
              )}
            </p>
          )}
          {selectionMatches && selection && selectedContact && (
            <>
              <div role="status">
                <p>
                  #{selection.contact_id} · <bdi>{selectedContact.name}</bdi>
                </p>
                <p>
                  {t("CRM contact reference")}:{" "}
                  <bdi>{selection.contact_reference}</bdi>
                </p>
                <p>
                  {t(
                    "Confirm only if this is the same learner. This cannot be reassigned.",
                  )}
                </p>
              </div>
              <label className="check-field full">
                <input
                  type="checkbox"
                  checked={identityCorroborated}
                  disabled={busy}
                  onChange={(event) =>
                    setIdentityCorroborated(event.target.checked)
                  }
                />
                <span>
                  {t(
                    "I independently verified that this exact learner reference and selected CRM contact belong to the same person.",
                  )}
                </span>
              </label>
            </>
          )}
          <div className="heading-actions">
            <Button
              type="button"
              disabled={busy}
              variant="ghost"
              onClick={closeAssociation}
            >
              {t("Cancel")}
            </Button>
            {selectionMatches ? (
              <Button
                type="button"
                disabled={busy || !identityCorroborated}
                onClick={() => void confirmAssociation()}
              >
                {t("Confirm permanent association")}
              </Button>
            ) : (
              <Button
                type="button"
                disabled={busy || !selectedContact}
                onClick={() => void prepareAssociation()}
              >
                {t("Verify selected contact")}
              </Button>
            )}
          </div>
        </Dialog>
      )}
    </>
  );
}
