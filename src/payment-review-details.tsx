import { useApp } from "./context";
import { localPaymentReviewContext } from "./payment-review";

/** Read-only context for the owner review handoff, not payment eligibility. */
export function OwnerPaymentReviewGuidance() {
  const { data, t } = useApp();
  if (!data.permissions.ownerRegistry || !data.permissions.finance) return null;
  return (
    <div className="info-box" role="status">
      <p>{t("Independently verified paid status is unavailable.")}</p>
      <p>
        {t(
          "Local CRM accounting records are not independently verified evidence of payment for this learner’s Portal access.",
        )}
      </p>
      <p>
        {t(
          "For manual follow-up, use Add note with Only me (private) to record missing, partial, disputed, or correction-needed evidence. Do not mark funds verified or grant access from these local references.",
        )}
      </p>
    </div>
  );
}

export function LocalPaymentReviewDetails({
  contactId,
  chargeId,
}: {
  contactId: number;
  chargeId: number;
}) {
  const { data, t } = useApp();
  if (!data.permissions.ownerRegistry || !data.permissions.finance) return null;
  const review = localPaymentReviewContext(contactId, chargeId, data);
  return (
    <div className="info-box">
      <p>{t("Local accounting references only")}</p>
      {review ? (
        <>
          <p>
            {t("Local charge")}: <bdi>#{review.chargeId}</bdi>
          </p>
          {review.kind === "linked" ? (
            <p>
              {t("Local enrollment")}: <bdi>#{review.enrollmentId}</bdi> ·{" "}
              {t("Local cohort")}: {" "}
              <bdi>
                #{review.cohortId}
                {review.cohortName ? ` · ${review.cohortName}` : ""}
              </bdi> ·{" "}
              {t("Local programme")}: {" "}
              <bdi>
                #{review.programId}
                {review.programName ? ` · ${review.programName}` : ""}
              </bdi>
            </p>
          ) : (
            <p>
              {t(
                review.kind === "unlinked"
                  ? "No enrollment is linked to this charge."
                  : "Exact local enrollment link cannot be established.",
              )}
            </p>
          )}
          {review.paymentIds.length > 0 ? (
            <p>
              {t("Local payment record IDs")}: {" "}
              {review.paymentIds.map((id) => (
                <bdi key={id}>
                  #{id}{" "}
                </bdi>
              ))}
            </p>
          ) : !review.paymentsAmbiguous ? (
            <p>{t("No local payment rows for this charge.")}</p>
          ) : null}
          {review.paymentsAmbiguous && (
            <p>{t("Some local payment rows cannot be matched exactly.")}</p>
          )}
        </>
      ) : (
        <p>{t("Exact local charge link cannot be established.")}</p>
      )}
    </div>
  );
}
