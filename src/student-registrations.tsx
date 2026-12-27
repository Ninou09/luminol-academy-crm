import { useEffect, useState } from "react";
import { api } from "./types";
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
  intake_configured?: boolean;
  records: Registration[];
};
const learnerReferencePattern = /^c[a-z0-9]{24}$/;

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
