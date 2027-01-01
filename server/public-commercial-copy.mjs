// Public channels are informational. Staff confirm individualized rates and
// payment details privately before any commitment. This is a conservative
// text guard, not a substitute for approving every public knowledge-base row.
const amount = /\p{N}/u;
const money =
  /\b(?:dzd|da|dinars?|eur|euros?|usd|dollars?|rub|gbp|mad|tnd)\b|\p{Sc}|دينار|د\s*\.?\s*ج/iu;
const commercialTerms =
  /\b(?:prix|tarifs?|co[uû]ts?|price|cost|fees?|rates?|payment|paiement|réduction|remise|discount|promo|promotion|dépôt|deposit|acompte|loyalty|fidélité)\b|سعر|أسعار|ثمن|تكلف|رسوم|دفع|تخفيض|خصم/iu;
const banking =
  /\b(?:iban|rib|rip|ccp|baridimob|bank account|compte bancaire|card number)\b|حساب بنكي|رقم الحساب|رقم البطاقة/iu;
export function containsCommercialDetails(value) {
  const text = String(value ?? "").normalize("NFKC");
  return (
    banking.test(text) ||
    (amount.test(text) && (money.test(text) || commercialTerms.test(text)))
  );
}
export function publicCommercialCopy(value, fallback = "") {
  return containsCommercialDetails(value) ? fallback : String(value ?? "");
}
export function quoteNotice(locale) {
  return locale === "ar"
    ? "يرجى التواصل مع الأكاديمية لتأكيد السعر والشروط قبل الحجز."
    : locale === "en"
      ? "Please contact the academy for a confirmed price and terms before booking."
      : "Contactez l’académie pour confirmer le tarif et les conditions avant toute réservation.";
}
