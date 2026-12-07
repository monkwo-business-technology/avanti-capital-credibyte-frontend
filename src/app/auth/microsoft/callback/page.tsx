"use client";

import { useEffect, useState } from "react";
import { Alert, Band, Spinner } from "@credigit/web-ui";

/**
 * Microsoft sign-in redirect bridge (MSAL v5): receives the popup's authentication response and hands it to the
 * sign-in page that opened the popup. Register `<origin>/auth/microsoft/callback` as the SPA redirect URI.
 */
export default function MicrosoftCallbackPage() {
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    import("@azure/msal-browser/redirect-bridge")
      .then(({ broadcastResponseToMainFrame }) => broadcastResponseToMainFrame())
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, []);
  return (
    <Band theme="light" spacing="large" className="min-h-screen">
      <div className="mx-auto grid max-w-md place-items-center gap-4">
        {error ? (
          <Alert tone="danger" title="Microsoft sign-in could not be completed">
            {error}
          </Alert>
        ) : (
          <Spinner size="large" label="Completing Microsoft sign-in" />
        )}
      </div>
    </Band>
  );
}
