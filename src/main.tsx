import React from "react";
import { createRoot } from "react-dom/client";
import { RenderRecoveryBoundary, RouteLoadingScreen } from "./render-recovery";

// Only import the selected route. Public visitors should not download the
// staff dashboard, reports, finance and administration modules.
const App = React.lazy(() => import("./App"));
const BookingPage = React.lazy(() => import("./booking"));
const ResetPage = React.lazy(() =>
  import("./public").then((m) => ({ default: m.ResetPage })),
);
const VerifyPage = React.lazy(() =>
  import("./public").then((m) => ({ default: m.VerifyPage })),
);
const PortalPage = React.lazy(() =>
  import("./public").then((m) => ({ default: m.PortalPage })),
);
const FeedbackPage = React.lazy(() =>
  import("./public").then((m) => ({ default: m.FeedbackPage })),
);
const PaidPage = React.lazy(() =>
  import("./public").then((m) => ({ default: m.PaidPage })),
);
const IntakePage = React.lazy(() =>
  import("./public").then((m) => ({ default: m.IntakePage })),
);
const PublicFormPage = React.lazy(() =>
  import("./public").then((m) => ({ default: m.PublicFormPage })),
);
const PublicChatPage = React.lazy(() =>
  import("./public").then((m) => ({ default: m.PublicChatPage })),
);
const path = window.location.pathname;
import "@fontsource-variable/dm-sans";
import "@fontsource-variable/noto-sans-arabic";
import "./styles.css";
createRoot(document.getElementById("root")!, {
  // Do not leak route data or a thrown exception in a shared browser console.
  onCaughtError: () => console.error("crm_render_recovery"),
}).render(
  <React.StrictMode>
    <RenderRecoveryBoundary>
      <React.Suspense fallback={<RouteLoadingScreen />}>
        {path.startsWith("/book") ? (
          <BookingPage />
        ) : path.startsWith("/reset") ? (
          <ResetPage />
        ) : path.startsWith("/verify/") ? (
          <VerifyPage />
        ) : path.startsWith("/portal/") ? (
          <PortalPage />
        ) : path.startsWith("/feedback/") ? (
          <FeedbackPage />
        ) : path.startsWith("/intake/") ? (
          <IntakePage />
        ) : path.startsWith("/chat") ? (
          <PublicChatPage />
        ) : path.startsWith("/f/") ? (
          <PublicFormPage />
        ) : path.startsWith("/paid") ? (
          <PaidPage />
        ) : (
          <App />
        )}
      </React.Suspense>
    </RenderRecoveryBoundary>
  </React.StrictMode>,
);
