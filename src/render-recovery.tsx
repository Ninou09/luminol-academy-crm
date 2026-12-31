import { Component, type ReactNode } from "react";
import "./render-recovery.css";

const copy = {
  en: {
    title: "We could not load this page",
    body: "Reload the page to try again. If you were saving information, check its status before submitting it again.",
    retry: "Reload page",
  },
  fr: {
    title: "Impossible de charger cette page",
    body: "Rechargez la page pour réessayer. Si vous enregistriez des informations, vérifiez leur état avant de les renvoyer.",
    retry: "Recharger la page",
  },
  ar: {
    title: "تعذّر تحميل هذه الصفحة",
    body: "أعد تحميل الصفحة للمحاولة مجدداً. إذا كنت تحفظ معلومات، فتحقق من حالتها قبل إرسالها مرة أخرى.",
    retry: "إعادة تحميل الصفحة",
  },
} as const;

type Locale = keyof typeof copy;

function stored(key: string) {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function recoveryPreferences(): { locale: Locale; theme: "light" | "dark" } {
  const language = stored("luminol-language") ?? document.documentElement.lang;
  const locale = language === "en" || language === "ar" ? language : "fr";
  const theme =
    (stored("luminol-theme") ?? document.documentElement.dataset.theme) ===
    "dark"
      ? "dark"
      : "light";
  return { locale, theme };
}

/** A route render failure must not display exception details or replay a write. */
export class RenderRecoveryBoundary extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    const { locale, theme } = recoveryPreferences();
    const text = copy[locale];
    return (
      <main
        className="crm-render-recovery"
        data-render-recovery
        data-theme={theme}
        lang={locale}
        dir={locale === "ar" ? "rtl" : "ltr"}
      >
        <section aria-labelledby="crm-recovery-title">
          <p className="crm-recovery-brand">Luminol Academy</p>
          <h1 id="crm-recovery-title">{text.title}</h1>
          <p role="alert">{text.body}</p>
          <button type="button" onClick={() => window.location.reload()}>
            {text.retry}
          </button>
        </section>
      </main>
    );
  }
}

const loadingCopy = {
  en: "Opening your page…",
  fr: "Ouverture de votre page…",
  ar: "جارٍ فتح صفحتك…",
} as const;

/** A slow route chunk still has a visible, localized, non-interactive state. */
export function RouteLoadingScreen() {
  const { locale, theme } = recoveryPreferences();
  return (
    <main
      className="crm-render-recovery"
      data-route-loading
      data-theme={theme}
      lang={locale}
      dir={locale === "ar" ? "rtl" : "ltr"}
    >
      <section role="status" aria-live="polite">
        <p className="crm-recovery-brand">Luminol Academy</p>
        <h1>{loadingCopy[locale]}</h1>
      </section>
    </main>
  );
}
