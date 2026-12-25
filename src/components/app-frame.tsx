"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  Banknote,
  BookOpen,
  BarChart3,
  Bell,
  CalendarClock,
  ChevronDown,
  RefreshCw,
  DatabaseZap,
  FileSpreadsheet,
  NotebookPen,
  Package,
  PiggyBank,
  SlidersHorizontal,
  Table2,
  UserRound,
  Vault,
  Workflow,
  ClipboardCheck,
  FileSearch,
  FileText,
  Gauge,
  KeyRound,
  Landmark,
  Layers,
  Palette,
  PanelLeft,
  PanelTop,
  PhoneCall,
  ReceiptText,
  ScrollText,
  Search,
  Settings2,
  ShieldCheck,
  Users,
} from "lucide-react";
import {
  AppHeader,
  AppShell,
  Button,
  EmptyState,
  buttonStyles,
  filterSideNavGroups,
  IconButton,
  Logo,
  Menu,
  Navbar,
  Tooltip,
  CommandPalette,
  NotificationCenter,
  SideNav,
  Spinner,
  UserMenu,
  type AppNotification,
  type CommandItem,
  type SideNavGroup,
} from "@credigit/web-ui";

import { toAppNotifications, useInbox } from "@/components/inbox";
import { appConfig } from "@/lib/app-config";
import { isServicing, positionOf } from "@/lib/domain/commands";
import { pendingSignInStep } from "@/lib/api/session";
import { signOut, useCurrentUser, useDb, useFormat, useIsClient, useNavLayout, useSessionUserId, useSnapshotStatus } from "@/lib/store/hooks";
import { dbStore } from "@/lib/store/store";

const ic = "size-5";

export function useNavGroups(): SideNavGroup[] {
  const db = useDb();
  const pending = db.requests.filter((r) => r.status === "PENDING").length;
  const pipeline = db.loans.filter((l) => l.status === "SUBMITTED" || l.status === "UNDER_REVIEW").length;
  const toDisburse = db.loans.filter((l) => l.status === "APPROVED").length;
  const delinquent = db.loans.filter((l) => l.status === "DELINQUENT").length;
  return [
    { label: "Overview", items: [{ href: "/", label: "Dashboard", icon: <Gauge className={ic} />, permission: "dashboard.view" }] },
    {
      label: "Lending",
      items: [
        { href: "/borrowers", label: "Borrowers", icon: <Users className={ic} />, permission: "borrowers.view" },
        { href: "/applications", label: "Applications", icon: <FileText className={ic} />, badge: pipeline || undefined, permission: "applications.view" },
        { href: "/loans", label: "Loans", icon: <Landmark className={ic} />, permission: "applications.view" },
        { href: "/loans/register", label: "Loan register", icon: <Table2 className={ic} />, permission: "applications.view" },
        { href: "/disbursements", label: "Disbursements", icon: <Banknote className={ic} />, badge: toDisburse || undefined, permission: "disbursements.execute" },
        { href: "/repayments", label: "Repayments", icon: <ReceiptText className={ic} />, permission: ["repayments.post", "reports.view"] },
        { href: "/repayments/due", label: "Due & overdue", icon: <CalendarClock className={ic} />, permission: "repayments.due.view" },
        { href: "/collections", label: "Collections", icon: <PhoneCall className={ic} />, badge: delinquent || undefined, permission: "collections.view" },
      ],
    },
    {
      label: "Treasury",
      items: [
        { href: "/investments", label: "Investments", icon: <PiggyBank className={ic} />, permission: "investments.view" },
        { href: "/investors", label: "Investors", icon: <UserRound className={ic} />, permission: "investments.view" },
      ],
    },
    {
      label: "Finance",
      items: [
        { href: "/finance/statements", label: "Financial statements", icon: <FileSpreadsheet className={ic} />, permission: "finance.view" },
        { href: "/finance/entries", label: "Income & expenses", icon: <NotebookPen className={ic} />, permission: "finance.view" },
        { href: "/finance/placements", label: "Placements", icon: <Vault className={ic} />, permission: "finance.view" },
        { href: "/finance/fixed-assets", label: "Fixed assets", icon: <Package className={ic} />, permission: "finance.view" },
      ],
    },
    {
      label: "Governance",
      items: [
        { href: "/approvals", label: "Approvals", icon: <ClipboardCheck className={ic} />, badge: pending || undefined, permission: "approvals.view" },
        { href: "/reports", label: "Reports", icon: <BarChart3 className={ic} />, permission: "reports.view" },
        { href: "/audit", label: "Audit trail", icon: <ScrollText className={ic} />, permission: "audit.view" },
      ],
    },
    {
      label: "Administration",
      items: [
        { href: "/admin/products", label: "Loan products", icon: <Layers className={ic} />, permission: "products.view" },
        { href: "/admin/configuration", label: "Configuration", icon: <Settings2 className={ic} />, permission: "config.manage" },
        { href: "/admin/bureau", label: "Credit bureau", icon: <FileSearch className={ic} />, permission: "bureau.configure" },
        { href: "/admin/workflows", label: "Approval workflows", icon: <Workflow className={ic} />, permission: "workflows.manage" },
        { href: "/admin/rules", label: "Business rules", icon: <SlidersHorizontal className={ic} />, permission: "rules.manage" },
        { href: "/admin/notifications", label: "Notifications", icon: <Bell className={ic} />, permission: "config.manage" },
        { href: "/admin/roles", label: "Roles & limits", icon: <KeyRound className={ic} />, permission: "roles.manage" },
        { href: "/admin/migration", label: "Data migration", icon: <DatabaseZap className={ic} />, permission: "migration.import" },
        { href: "/admin/brand", label: "Brand", icon: <Palette className={ic} />, permission: "brand.manage" },
      ],
    },
    { label: "Help", items: [{ href: "/help", label: "User manual", icon: <BookOpen className={ic} />, permission: "help.manual.view" }] },
  ];
}

const breadcrumbLabels: Record<string, string> = {
  borrowers: "Borrowers",
  applications: "Applications",
  loans: "Loans",
  disbursements: "Disbursements",
  repayments: "Repayments",
  collections: "Collections",
  approvals: "Approvals",
  reports: "Reports",
  audit: "Audit trail",
  admin: "Administration",
  products: "Loan products",
  configuration: "Configuration",
  register: "Register",
  investments: "Investments",
  investors: "Investors",
  finance: "Finance",
  statements: "Statements",
  entries: "Income & expenses",
  placements: "Placements",
  "fixed-assets": "Fixed assets",
  workflows: "Approval workflows",
  rules: "Business rules",
  migration: "Data migration",
  bureau: "Credit bureau",
  roles: "Roles & limits",
  brand: "Brand",
  new: "New",
  notifications: "Notifications",
  help: "User manual",
  due: "Due & overdue",
};

/**
 * Authenticated application frame: guards the session, renders navigation, header and command palette.
 * `Frame` replaces the staff workspace chrome (the borrower portal passes its own).
 */
export function AppFrame({ children, Frame = SignedInFrame }: { children: ReactNode; Frame?: (props: { children: ReactNode }) => ReactNode }) {
  const isClient = useIsClient();
  const sessionId = useSessionUserId();
  const router = useRouter();
  const ready = isClient && sessionId !== undefined;
  // No session → sign-in; first sign-in steps (new password, authenticator enrolment) come before the workspace.
  const redirect = !ready ? null : !sessionId ? "/login" : pendingSignInStep();

  // Navigate after render: updating the router while rendering AppFrame is not allowed.
  useEffect(() => {
    if (redirect) router.replace(`${redirect}?next=${encodeURIComponent(window.location.pathname)}`);
  }, [redirect, router]);

  if (!ready) {
    return (
      <div className="grid min-h-screen place-items-center bg-bg">
        <Spinner size="large" label="Loading workspace" />
      </div>
    );
  }
  if (redirect) return null;
  return <SnapshotGate Frame={Frame}>{children}</SnapshotGate>;
}

/** API mode: loads the server snapshot before rendering the workspace and keeps it fresh. */
function SnapshotGate({ children, Frame }: { children: ReactNode; Frame: (props: { children: ReactNode }) => ReactNode }) {
  const { status, error } = useSnapshotStatus();
  useEffect(() => {
    void dbStore.ensureLoaded();
    return dbStore.startPolling();
  }, []);
  if (status === "ready") return <Frame>{children}</Frame>;
  if (status === "error") {
    return (
      <div className="grid min-h-screen place-items-center bg-bg px-4">
        <EmptyState
          title="Your workspace could not be loaded"
          description={error ?? undefined}
          action={
            <Button onClick={() => void dbStore.refresh()} iconBefore={<RefreshCw className="size-4" />}>
              Try again
            </Button>
          }
        />
      </div>
    );
  }
  return (
    <div className="grid min-h-screen place-items-center bg-bg">
      <Spinner size="large" label="Loading workspace" />
    </div>
  );
}

function SignedInFrame({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const db = useDb();
  const fmt = useFormat();
  const { user, role, can } = useCurrentUser();
  const groups = useNavGroups();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [navLayout, setNavLayout] = useNavLayout();

  const notifications = useMemo<AppNotification[]>(() => {
    const items: AppNotification[] = [];
    for (const r of db.requests.filter((x) => x.status === "PENDING")) {
      items.push({ id: r.id, title: `Approval needed: ${r.summary}`, body: `Initiated by ${r.makerName}`, time: fmt.dateTime(r.createdAt), tone: "info", href: "/approvals", category: "approvals" });
    }
    for (const l of db.loans.filter((x) => x.status === "DELINQUENT")) {
      const pos = positionOf(db, l);
      items.push({ id: `dq_${l.id}`, title: `${l.ref} is delinquent`, body: `${fmt.money(pos?.overdueAmount)} overdue · ${pos?.maxDpd} DPD`, tone: "danger", href: `/loans/${l.id}`, category: "collections" });
    }
    for (const l of db.loans.filter((x) => x.status === "UNDER_REVIEW")) {
      items.push({ id: `rv_${l.id}`, title: `${l.ref} awaiting underwriting`, body: fmt.money(l.requestedAmount), tone: "info", href: `/loans/${l.id}`, category: "origination" });
    }
    return items;
  }, [db, fmt]);

  const commands = useMemo<CommandItem[]>(() => {
    const nav = groups.flatMap((g) => g.items.filter((i) => !i.permission || (Array.isArray(i.permission) ? i.permission.some(can) : can(i.permission as string))).map((i) => ({ id: `nav_${i.href}`, label: i.label, group: "pages", href: i.href })));
    const borrowers = db.borrowers.map((b) => ({ id: `b_${b.id}`, label: b.name, description: `${b.ref} · ${b.primaryId}`, group: "borrowers", href: `/borrowers/${b.id}`, keywords: [b.primaryId, b.ref] }));
    const loans = db.loans.map((l) => ({ id: `l_${l.id}`, label: l.ref, description: `${db.borrowers.find((b) => b.id === l.borrowerId)?.name ?? ""} · ${l.productName}`, group: "loans", href: `/loans/${l.id}` }));
    return [...nav, ...borrowers, ...loans];
  }, [db, groups, can]);

  // Borrower self-service sign-ins use the portal, never the staff workspace. Side effects run after render.
  const missingUser = !user;
  const borrowerSignIn = !!user?.borrowerId;
  useEffect(() => {
    if (missingUser) signOut();
    else if (borrowerSignIn) router.replace("/portal");
  }, [missingUser, borrowerSignIn, router]);

  // The bell shows the user's stored in-app notifications; without the inbox permission, live work items instead.
  const hasInbox = can("notifications.inbox.view") && !!user && !user.borrowerId;
  const inbox = useInbox(hasInbox);

  if (!user || user.borrowerId) return null;

  const segments = pathname.split("/").filter(Boolean);
  const crumbs = segments.map((s) => breadcrumbLabels[s] ?? db.loans.find((l) => l.id === s)?.ref ?? db.borrowers.find((b) => b.id === s)?.ref ?? db.products.find((p) => p.id === s)?.code ?? db.investments.find((i) => i.id === s)?.ref ?? db.investors.find((i) => i.id === s)?.ref ?? s);
  const title = crumbs.length ? crumbs.join(" / ") : "Dashboard";

  const servicing = db.loans.filter(isServicing).length;
  const visibleGroups = filterSideNavGroups(groups, can);
  const isActive = (href: string) => (href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`));
  const toggleLabel = navLayout === "side" ? "Switch to top menu" : "Switch to side menu";
  const toggleLayout = () => setNavLayout(navLayout === "side" ? "top" : "side");

  const layoutToggle = (
    <Tooltip content={toggleLabel} side="bottom">
      <IconButton label={toggleLabel} icon={navLayout === "side" ? <PanelTop className="size-5" /> : <PanelLeft className="size-5" />} variant="text" onClick={toggleLayout} />
    </Tooltip>
  );
  const notificationsNode = hasInbox ? (
    <NotificationCenter
      notifications={toAppNotifications(inbox.items, (iso) => fmt.dateTime(iso))}
      onMarkRead={(id) => void inbox.markRead(id)}
      onMarkAllRead={() => void inbox.markAllRead()}
      onNotificationClick={(n) => void inbox.markRead(n.id)}
      filters={[{ id: "approvals", label: "Approvals" }, { id: "collections", label: "Collections" }]}
      footer={
        <Button as={Link} href="/notifications" variant="text" size="small">
          View all notifications
        </Button>
      }
      linkComponent={Link}
    />
  ) : (
    <NotificationCenter notifications={notifications} filters={[{ id: "approvals", label: "Approvals" }, { id: "collections", label: "Collections" }, { id: "origination", label: "Origination" }]} linkComponent={Link} />
  );
  const userMenuNode = (
    <UserMenu
      user={{ name: user.name, role: role?.name, email: user.email }}
      extraItems={[
        { label: toggleLabel, icon: navLayout === "side" ? <PanelTop className="size-4" /> : <PanelLeft className="size-4" />, onSelect: toggleLayout },
        { label: "Account security", icon: <ShieldCheck className="size-4" />, onSelect: () => router.push("/account/security") },
        { label: "Change password", icon: <KeyRound className="size-4" />, onSelect: () => router.push("/change-password") },
        ...(can("help.manual.view") ? [{ label: "User manual", icon: <BookOpen className="size-4" />, onSelect: () => router.push("/help") }] : []),
        { label: "Brand settings", icon: <Palette className="size-4" />, onSelect: () => router.push("/admin/brand") },
      ]}
      onSignOut={() => {
        signOut();
        router.replace("/login");
      }}
    />
  );
  const content = <div className="mx-auto w-full max-w-[1440px] px-4 py-6 sm:px-6 lg:px-8 lg:py-8">{children}</div>;
  const palette = (
    <CommandPalette
      open={paletteOpen}
      onOpenChange={setPaletteOpen}
      items={commands}
      groups={[
        { id: "pages", label: "Pages" },
        { id: "loans", label: "Loans" },
        { id: "borrowers", label: "Borrowers" },
      ]}
      onSelect={(item) => {
        if (item.href) router.push(item.href);
        setPaletteOpen(false);
      }}
    />
  );

  if (navLayout === "top") {
    // Top (horizontal) layout: overview + lending pages as links, the other groups as dropdown menus.
    const servicingHrefs = ["/disbursements", "/repayments"];
    const lendingItems = visibleGroups.filter((g) => g.label === "Overview" || g.label === "Lending").flatMap((g) => g.items);
    const primary = lendingItems.filter((i) => !servicingHrefs.includes(i.href));
    const servicingItems = lendingItems.filter((i) => servicingHrefs.includes(i.href));
    const secondary = [
      ...(servicingItems.length ? [{ label: "Servicing", items: servicingItems }] : []),
      ...visibleGroups.filter((g) => g.label !== "Overview" && g.label !== "Lending"),
    ];
    const withBadge = (i: SideNavGroup["items"][number]) => (i.badge ? `${i.label} (${i.badge})` : i.label);
    return (
      <div className="min-h-screen bg-bg text-fg">
        <Navbar
          logo={
            <Link href="/" aria-label="Dashboard" className="inline-flex shrink-0 items-center">
              <Logo variant="symbol" size="small" />
            </Link>
          }
          links={primary.map((i) => ({ label: i.label, href: i.href, active: isActive(i.href) }))}
          linkComponent={Link}
          containerSize="full"
          actions={
            <div className="flex shrink-0 items-center gap-1">
              {secondary.map((g) => (
                <Menu
                  key={g.label}
                  trigger={
                    <span className="inline-flex items-center gap-1">
                      {g.label}
                      <ChevronDown className="size-4" aria-hidden="true" />
                    </span>
                  }
                  triggerClassName={buttonStyles({ variant: g.items.some((i) => isActive(i.href)) ? "tertiary" : "text", size: "small" })}
                  items={g.items.map((i) => ({ label: withBadge(i), href: i.href, icon: i.icon }))}
                  linkComponent={Link}
                />
              ))}
              <IconButton label="Search (Ctrl+K)" icon={<Search className="size-5" />} variant="text" onClick={() => setPaletteOpen(true)} />
              {notificationsNode}
              {layoutToggle}
              {/* Avatar only in the top bar (name and role are in the menu) so the links keep their space. */}
              <div className="max-2xl:[&_span.min-w-0]:hidden!">{userMenuNode}</div>
            </div>
          }
        />
        <main id="main">{content}</main>
        {palette}
      </div>
    );
  }

  return (
    <AppShell
      sidebar={
        <SideNav
          groups={groups}
          activeHref={pathname}
          can={can}
          linkComponent={Link}
          environment={`${appConfig.envLabel} · ${fmt.date(fmt.businessDate)}`}
          user={{ name: user.name, role: role?.name ?? "" }}
          footer={<span className="text-xs text-fg-subtle">{servicing} loans in servicing</span>}
        />
      }
      topbar={
        <AppHeader
          title={title}
          onSearchClick={() => setPaletteOpen(true)}
          searchLabel="Search borrowers, loans, pages…"
          environment={{ label: appConfig.envLabel, tone: appConfig.env === "test" ? "warning" : "info" }}
          actions={layoutToggle}
          notifications={notificationsNode}
          userMenu={userMenuNode}
        />
      }
    >
      {content}
      {palette}
    </AppShell>
  );
}
