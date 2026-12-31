import { useRef, useState } from "react";
import { api } from "./types";
import { portalCheckoutUrl } from "./portal-checkout-receipt";

export function PortalCheckoutButton({
  token,
  chargeId,
  t,
}: {
  token: string;
  chargeId: number;
  t: (text: string) => string;
}) {
  const started = useRef(false);
  const [status, setStatus] = useState<"ready" | "opening" | "uncertain">(
    "ready",
  );
  async function open() {
    // Do not issue a second checkout after an uncertain result in this view.
    if (started.current) return;
    started.current = true;
    setStatus("opening");
    try {
      const result = await api(
        `/portal/${encodeURIComponent(token)}/pay/${chargeId}`,
        {},
      );
      const url = portalCheckoutUrl(result);
      if (!url) throw new Error("Unconfirmed checkout");
      window.location.assign(url);
    } catch {
      setStatus("uncertain");
    }
  }
  return (
    <>
      <button
        type="button"
        className="button small primary"
        disabled={status !== "ready"}
        aria-busy={status === "opening"}
        onClick={open}
      >
        {t("Pay by card (CIB / Edahabia)")}
      </button>
      {status === "uncertain" && (
        <p className="form-error" role="alert">
          {t(
            "The payment page could not be opened. Contact the academy before trying again.",
          )}
        </p>
      )}
    </>
  );
}
