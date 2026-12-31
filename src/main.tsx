import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { RenderRecoveryBoundary } from "./render-recovery";
import BookingPage from "./booking";
import {
  ResetPage,
  VerifyPage,
  PortalPage,
  FeedbackPage,
  PaidPage,
  IntakePage,
  PublicFormPage,
  PublicChatPage,
} from "./public";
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
    </RenderRecoveryBoundary>
  </React.StrictMode>,
);
