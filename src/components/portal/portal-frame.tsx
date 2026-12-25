"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, type ReactNode } from "react";
import { BookOpen, FilePlus2, FileText, Home, LogOut, ShieldCheck } from "lucide-react";
import { Button, EmptyState } from "@credigit/web-ui";

import tenant from "@/config/tenant.json";
import { appConfig } from "@/lib/app-config";
import { signOut, useCurrentUser, useDb } from "@/lib/store/hooks";

const nav = [
  { href: "/portal", label: "My loans", icon: <Home className="size-4" />, permission: "portal.access" },
  { href: "/portal/apply", label: "Apply for a loan", icon: <FilePlus2 className="size-4" />, permission: "portal.applications.create" },
  { href: "/portal/documents", label: "My documents", icon: <FileText className="size-4" />, permission: "portal.documents.upload" },
  { href: "/portal/help", label: "Help", icon: <BookOpen className="size-4" />, permission: "help.manual.view" },
];

/** Borrower self-service chrome (used inside AppFrame, which handles the session and snapshot). */
export function PortalShell({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const db = useDb();
  const { user, can } = useCurrentUser();
  // No sign-in → login; staff sign-ins use the staff workspace. Navigate after render, never during it.
  const redirect = !user ? "/login" : !user.borrowerId ? "/" : null;
  useEffect(() => {
    if (redirect) router.replace(redirect);
  }, [redirect, router]);
  if (!user || redirect) return null;
  const borrower = db.borrowers.find((b) => b.id === user.borrowerId);
  const isActive = (href: string) => (href === "/portal" ? pathname === "/portal" || pathname.startsWith("/portal/loans") : pathname.startsWith(href));

  return (
    <div className="min-h-screen bg-bg">
      <header className="border-b border-line bg-surface">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div>
            <p className="text-lg font-bold text-fg">{tenant.productName}</p>
            <p className="text-sm text-fg-muted">
              {borrower ? `${borrower.name} · ${borrower.ref}` : user.name} · {appConfig.envLabel}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="small" variant="tertiary" iconBefore={<ShieldCheck className="size-4" />} onClick={() => router.push("/account/security")}>
              Account security
            </Button>
            <Button
              size="small"
              variant="tertiary"
              iconBefore={<LogOut className="size-4" />}
              onClick={() => {
                signOut();
                router.replace("/login");
              }}
            >
              Sign out
            </Button>
          </div>
        </div>
        <nav aria-label="Borrower portal" className="mx-auto flex max-w-6xl gap-1 overflow-x-auto px-4">
          {nav
            .filter((n) => can(n.permission))
            .map((n) => (
              <Link
                key={n.href}
                href={n.href}
                aria-current={isActive(n.href) ? "page" : undefined}
                className={`flex items-center gap-2 whitespace-nowrap border-b-2 px-3 py-2 text-sm font-semibold ${isActive(n.href) ? "border-accent text-fg" : "border-transparent text-fg-muted hover:text-fg"}`}
              >
                {n.icon}
                {n.label}
              </Link>
            ))}
        </nav>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-6">
        {can("portal.access") && borrower ? children : <EmptyState title="Self-service is not available" description="Your sign-in is not linked to an active borrower record. Please contact your account officer." />}
      </main>
    </div>
  );
}
