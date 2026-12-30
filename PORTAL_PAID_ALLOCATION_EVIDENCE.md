# Paid allocation evidence: synthetic assessment only

The owner-only registration and contact association in the CRM are identity
administration, not a financial or access grant. Inspecting the actual schema
and payment flows reveals that the CRM has useful accounting records, but no
complete independently verified immutable payment-allocation object for the
student portal. The current financial, enrollment, and legacy access flows are
unchanged; no migration, owner payment endpoint, provider call, sender, real
payment, refund, or access/Coins change is included here.

## Existing records and gaps

- `server/migrations/001_initial.sql` connects `payments.charge_id` to
  `charges.id`, and nullable `charges.enrollment_id` to `enrollments`. An
  enrollment has a contact and cohort; its programme is indirectly obtained
  from the cohort. Amounts are integer minor units with currency on the charge,
  not on a payment settlement. These are mutable/reusable integer database
  IDs; the already-established CRM contact reference is immutable, but equivalent
  stable course/cohort/enrollment/obligation/installment references and an
  explicitly reviewed Portal mapping are not yet present.
- `server/index.mjs` `/api/enroll` creates an `Active` enrollment before payment
  and generates a tuition charge only if the programme price is positive.
  `/api/enrollments/:id/promote` can omit the next charge; transfers create a new
  enrollment while leaving the previous charges. `/api/charges/:id/split`
  creates multiple installment charge rows; charges can later be edited, and
  `server/platform.mjs` applies discounts/promos. Cohort programme can change
  when no active students remain. Current programme price, labels, status,
  `chargeRows().paid/balance`, or aggregate receipts cannot establish the exact
  approved historical tuition obligation, its discount/terms or payment to a
  particular enrollment.
- `/api/payments` is an office receipt entry with method/reference text and
  optional statement date, not independent settlement confirmation. Free-text
  payments create a charge with no enrollment, and may match a name. Workbook
  import (`server/workbook-import.mjs`) marks `paid_owner_verified` rows with
  generic historical reference, receipt number zero and `min(paid, price)`;
  it does not retain an independently confirmed exact transaction. Gift-card
  redemption uses the reusable gift-card code as reference. Existing refund
  records are manual local entries, not verified current provider refund or
  dispute state. Payment deletion/recovery and cleanup also make bare row IDs
  unsuitable as immutable proof.
- `server/integrations.mjs` has a signature-verified Chargily `checkout.paid`
  handler and unique `payments.checkout_id`. But `checkouts.amount` is the
  **requested** rounded amount; `recordOnlinePayment` caps the webhook amount
  at the remaining charge balance and writes `status='paid'`. The database
  does not retain independently verified original gross settlement amount/ISO
  currency, immutable provider account/live-versus-test and event evidence,
  or current refund/chargeback confirmation; a paid checkout alone or clipped
  payment cannot be exported as a verified actual settlement. No existing
  historical payment is promoted to eligible merely because of its status.

## Local synthetic model and proposed adapter

`server/synthetic-paid-allocation.mjs` is pure and deliberately unimported by
application runtime. `assessSyntheticExactAllocation` accepts only
`scope: SYNTHETIC_ONLY` with an explicit simulated owner confirmation, verified
immutable binding/approved terms, exact one-payment-to-one-installment
allocation and complete synthetic history. It models these future prerequisites:

| Local fixture field                                                                                                      | Future Portal translation                                                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `binding.learnerId/courseId/cohortId/enrollmentId`                                                                       | Exact approved Portal `binding` / `historicalAccess.mappedBinding`                                                                                                           |
| `binding.crmContactReference/crmCourseReference/crmCohortReference/crmEnrollmentReference`                               | CRM audit-only immutable mapping keys; do not infer them from names or numeric IDs                                                                                           |
| `tuitionReference + termsVersion`                                                                                        | Portal `tuitionObligationReference + termsVersion` for **one immutable approved enrollment-level purchase obligation**, covering all installment charge references           |
| `tuitionChargeReference`                                                                                                 | Distinct CRM installment obligation reference; retained for allocation audit, never substituted for a settlement reference                                                   |
| Approved tuition gross, approved discount reference/amount, net `requiredMinor` and currency                             | Portal `pricing`; never recompute from a mutable programme price or aggregate billed amount                                                                                  |
| `allocationId`, `paymentReference`, `amountMinor`, currency                                                              | Portal allocation ID, payment reference, `allocatedMinor` and currency                                                                                                       |
| `settlementReference`, `receiptReference`, `providerEventReference`, `confirmedAtMs`, exact actual gross/recorded amount | Distinct immutable transaction-level provider/settlement/receipt evidence; `settlement.amountMinor` is actual settlement, not requested amount or the tuition charge balance |
| Current independently verified zero-refund/zero-dispute status and `financialStatusVerifiedAtMs`                         | Portal settlement refund/dispute state and freshness (explicit maximum no greater than five minutes)                                                                         |

A single approved enrollment obligation may have multiple installment
charges and multiple individual settlements. The current conservative model
allocates an entire individual verified transaction to precisely one charge;
multiple payments can fund that charge but cannot reuse any transaction,
settlement, receipt or event reference. It checks the immutable approved terms
version and enrollment identity, integer amounts/currency, per-charge and
whole-obligation ceilings (including gross/discount coverage), contradictory
duplicates, independent provider confirmation and fresh non-refunded/non-disputed
status. An exact operation-ID replay revalidates current status and preserves
the original audit record; conflicting replay or a payment reused elsewhere
fails closed. Free/waived, ambiguous historic or unknown eligibility is not a
paid allocation. A returned `fixture-accepted` / `fixture-replayed` record is
marked `provenance: synthetic`, **all results have `livePaymentEligible: false`**;
`FULL_ARITHMETIC_ONLY` is not a paid enrollment. Previous fixture entries have
not had their financial status refreshed at assessment, and nothing persists.

## Activation prerequisites (not implemented)

1. Owner/authorized financial staff approve the exact current contact mapping,
   immutable CRM and Portal course/cohort/enrollment identities and versioned
   tuition obligation including all installments and legitimate discounts.
2. A trusted server-side adapter reconciles each actual individual settlement
   against authentic provider records (or separately approved independently
   verified bank/cash reconciliation with stable transaction identity), records
   exact gross amount/currency/account and verified-live event/time, and checks
   authoritative current refund/dispute status for **all** allocated payments.
   Never turn synthetic fixture markers into verified-live provenance.
3. Persist an append-only evidence ledger with atomic unique transaction,
   settlement, receipt, event and allocation constraints; require the explicit
   top-owner guard from `portal-registration-registry.mjs`. Review ambiguous
   historical rows and preserve independent proof. Later refunds/disputes revoke
   eligibility via auditable compensations rather than rewriting the original
   allocation. No payment or provider transaction is created by this ledger.
4. Approve the precise minimal cross-system contract and authenticated transport,
   verify owner-only boundaries and rehearse isolated fixtures/end-to-end checks
   before any production sender. Portal assessment still needs its own fresh
   exact membership/access/expiry/price/refund checks; paid evidence alone is
   never sufficient for Coins. Verified actual Zoom attendance and separate
   reward policy approval remain mandatory.

Run `node --test tests/synthetic-paid-allocation.test.mjs` for pure fixtures
covering rejected current CRM records, approved terms and mapping conflicts,
partial and split-charge exact arithmetic, duplicate/replay and cross-reference
conflicts, refund/dispute/time freshness, and no eligibility for live access.
