"use client";

import { useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { ArrowLeft } from "lucide-react";
import { Button, Logo } from "@credigit/web-ui";

import { useCurrentUser } from "@/lib/store/hooks";

/**
 * Frame of the user manual: a slim top bar with a back button instead of the application menu, so the manual reads
 * like a book. Back returns to the page the user came from, or to their home page when the manual was opened directly.
 */
export function ManualShell({ children }: { children: ReactNode }) {
  const router = useRouter();
  const { user } = useCurrentUser();
  const home = user?.borrowerId ? "/portal" : "/";
  const back = () => {
    if (window.history.length > 1) router.back();
    else router.push(home);
  };
  return (
    <div className="min-h-screen bg-bg">
      <header className="sticky top-0 z-20 border-b border-line bg-surface">
        <div className="mx-auto flex max-w-[1440px] items-center gap-3 px-4 py-3 sm:px-6 lg:px-8">
          <Button variant="tertiary" size="small" iconBefore={<ArrowLeft className="size-4" />} onClick={back}>
            Back
          </Button>
          <Logo variant="symbol" size="small" />
          <span className="font-semibold text-fg">User manual</span>
        </div>
      </header>
      <main id="main" className="mx-auto w-full max-w-[1440px] px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
        {children}
      </main>
    </div>
  );
}
