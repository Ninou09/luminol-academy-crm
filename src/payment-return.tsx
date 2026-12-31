const copy = {
  en: {
    title: "Payment status is not confirmed",
    body: "This return page does not confirm whether your payment was recorded. Check your payment status in your student portal or with the academy before attempting another payment.",
  },
  fr: {
    title: "Le statut du paiement n’est pas confirmé",
    body: "Cette page de retour ne confirme pas si votre paiement a été enregistré. Vérifiez son statut dans votre espace étudiant ou auprès de l’académie avant de tenter un autre paiement.",
  },
  ar: {
    title: "حالة الدفع غير مؤكدة",
    body: "لا تؤكد صفحة العودة هذه ما إذا كان قد تم تسجيل دفعتك. تحقق من حالة الدفع في حساب الطالب أو مع الأكاديمية قبل محاولة الدفع مرة أخرى.",
  },
} as const;

/** Neither a return URL nor its query string is evidence of a payment result. */
export function PaymentReturnNotice({ locale }: { locale: string }) {
  const language = locale === "en" || locale === "ar" ? locale : "fr";
  const text = copy[language];
  return (
    <div className="booking-card center" role="status" data-payment-unconfirmed>
      <svg
        width="48"
        height="48"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        focusable="false"
      >
        <circle cx="12" cy="12" r="9" />
        <path d="M12 7v5l3 2" />
      </svg>
      <h1>{text.title}</h1>
      <p>{text.body}</p>
    </div>
  );
}
