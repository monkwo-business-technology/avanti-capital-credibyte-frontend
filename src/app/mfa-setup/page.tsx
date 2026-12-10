"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { ShieldCheck } from "lucide-react";
import { AuthCard, Band, Logo, Spinner } from "@credigit/web-ui";

import { MfaEnrolment } from "@/components/auth/mfa-enrolment";
import { readApiSession } from "@/lib/api/session";
import { useIsClient, useSessionUserId } from "@/lib/store/hooks";

/** First sign-in step when two-factor authentication is required and the user has not enrolled yet. */
export default function MfaSetupPage() {
  const isClient = useIsClient();
  const userId = useSessionUserId();
  const router = useRouter();
  const session = isClient ? readApiSession() : null;

  useEffect(() => {
    if (!isClient) return;
    if (userId === null) router.replace("/login");
    else if (session?.mustChangePassword) router.replace(`/change-password${window.location.search}`);
  }, [isClient, userId, session?.mustChangePassword, router]);

  if (!isClient || !userId || session?.mustChangePassword) {
    return (
      <div className="grid min-h-screen place-items-center bg-bg">
        <Spinner size="large" />
      </div>
    );
  }

  const continueToApp = () => {
    const target = new URLSearchParams(window.location.search).get("next");
    router.replace(target && target.startsWith("/") && !target.startsWith("//") ? target : "/");
  };

  return (
    <Band theme="light" spacing="large" className="min-h-screen" background="radial">
      <AuthCard
        logo={<Logo />}
        icon={<ShieldCheck className="size-6" />}
        title="Set up two-factor authentication"
        description="Your organisation requires a second step at sign-in. Link an authenticator app to your account to continue."
        size="medium"
      >
        <MfaEnrolment onDone={continueToApp} />
      </AuthCard>
    </Band>
  );
}
