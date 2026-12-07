"use client";

import Link from "next/link";
import { useState } from "react";
import { Check, ClipboardCheck, CornerUpLeft, ThumbsUp, Workflow, X } from "lucide-react";
import {
  Alert,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Chip,
  ChipList,
  ConfirmDialog,
  EmptyState,
  ModuleHeader,
  Stack,
  Tabs,
  TextLink,
  WorkflowInstanceCard,
  type OperationStatus,
  type OperationStep,
} from "@credigit/web-ui";

import { ruleMinutes } from "@/lib/domain/rules";
import type { Db, PendingRequest, RequestDecision } from "@/lib/domain/types";
import { canDecide, currentStep, remainingSteps } from "@/lib/domain/workflow";
import { useCurrentUser, useDb, useFormat, useRunStrict } from "@/lib/store/hooks";

const statusMap: Record<PendingRequest["status"], OperationStatus> = { PENDING: "in_progress", APPROVED: "approved", REJECTED: "rejected", RETURNED: "returned" };

type Kind = RequestDecision["decision"];

const kindMeta: Record<Kind, { title: string; confirm: string; reason: "required" | "optional"; tone: "default" | "danger" }> = {
  approved: { title: "Approve step", confirm: "Approve", reason: "optional", tone: "default" },
  recommended: { title: "Recommend to next step", confirm: "Recommend", reason: "optional", tone: "default" },
  returned: { title: "Return to initiator", confirm: "Return", reason: "required", tone: "danger" },
  rejected: { title: "Reject request", confirm: "Reject", reason: "required", tone: "danger" },
};

function entityHref(r: PendingRequest): string | undefined {
  if (r.entityType === "Loan") return `/loans/${r.entityId}`;
  if (r.entityType === "LoanProduct") return `/admin/products/${r.entityId}`;
  if (r.entityType === "Investment") return `/investments/${r.entityId}`;
  return undefined;
}

function roleNames(db: Db, ids: string[]) {
  return ids.map((id) => db.roles.find((r) => r.id === id)?.name ?? id).join(" / ");
}

/** Maps a request's workflow steps to the design system's operation timeline. */
export function requestSteps(db: Db, r: PendingRequest, formatTime: (iso: string) => string): OperationStep[] {
  return (r.steps ?? []).map((s) => ({
    id: s.id,
    name: s.condition ? `${s.name} (when ${s.condition})` : s.name,
    status: s.status,
    mode: s.mode,
    approvers: roleNames(db, s.approverRoles),
    dueAt: s.status === "current" ? s.dueAt : undefined,
    decisions: s.decisions.map((d, i) => ({ id: `${s.id}_${i}`, actor: { name: d.actor, role: db.roles.find((x) => x.id === d.roleId)?.name }, decision: d.decision, time: formatTime(d.at), comment: d.comment })),
  }));
}

export function ApprovalsView() {
  const db = useDb();
  const fmt = useFormat();
  const { user, role, can } = useCurrentUser();
  const run = useRunStrict();
  const [dialog, setDialog] = useState<{ request: PendingRequest; kind: Kind } | null>(null);
  const warnWithinMs = ruleMinutes(db.config, "workflow.sla.warnWithin") * 60_000;

  const workflowName = (r: PendingRequest) => db.config.workflows.find((w) => w.id === r.workflowId)?.name ?? db.config.workflows.find((w) => w.action === r.action)?.name ?? r.action;
  const pending = db.requests.filter((r) => r.status === "PENDING");
  const approved = db.requests.filter((r) => r.status === "APPROVED");
  const closed = db.requests.filter((r) => r.status === "REJECTED" || r.status === "RETURNED");

  const renderList = (items: PendingRequest[], empty: string) =>
    items.length === 0 ? (
      <EmptyState icon={<ClipboardCheck className="size-6" />} title={empty} description="Operations that need approval are routed here through their configured approval workflow." />
    ) : (
      <Stack gap="medium">
        {items.map((r) => {
          const step = currentStep(r);
          const check = r.status === "PENDING" && user ? canDecide(db.config, r, user.id, role?.id ?? "") : null;
          // The engine reports role ids; show the configured role names instead.
          const withRoleNames = (text: string) => db.roles.reduce((t, ro) => t.replaceAll(ro.id, ro.name), text);
          const canAct = !!check?.ok && can(r.action === "LOAN_APPROVAL" ? "applications.approve" : "approvals.decide");
          const moreSteps = r.status === "PENDING" && remainingSteps(r).length > 0;
          const reason = typeof r.payload.reason === "string" ? r.payload.reason : undefined;
          return (
            <Stack key={r.id} gap="small">
              <WorkflowInstanceCard
                subject={{ title: r.summary, type: workflowName(r), href: entityHref(r), reference: r.entityLabel }}
                status={statusMap[r.status]}
                requester={{ name: r.makerName, role: db.roles.find((x) => x.id === db.users.find((u) => u.id === r.makerId)?.roleId)?.name }}
                submittedAt={fmt.dateTime(r.createdAt)}
                currentStep={step ? `${step.name} — ${roleNames(db, step.approverRoles)}${step.mode === "all" ? " (all must co-sign)" : ""}` : undefined}
                dueAt={step?.dueAt}
                steps={requestSteps(db, r, fmt.dateTime)}
                warnWithinMs={warnWithinMs}
                linkComponent={Link}
                actions={
                  r.status === "PENDING" ? (
                    canAct ? (
                      <>
                        <Button size="small" iconBefore={<Check className="size-4" />} onClick={() => setDialog({ request: r, kind: "approved" })}>
                          Approve
                        </Button>
                        {moreSteps && (
                          <Button size="small" variant="secondary" iconBefore={<ThumbsUp className="size-4" />} onClick={() => setDialog({ request: r, kind: "recommended" })}>
                            Recommend
                          </Button>
                        )}
                        <Button size="small" variant="tertiary" iconBefore={<CornerUpLeft className="size-4" />} onClick={() => setDialog({ request: r, kind: "returned" })}>
                          Return
                        </Button>
                        <Button size="small" variant="danger" iconBefore={<X className="size-4" />} onClick={() => setDialog({ request: r, kind: "rejected" })}>
                          Reject
                        </Button>
                      </>
                    ) : undefined
                  ) : undefined
                }
              />
              {reason && <p className="px-2 text-sm text-fg-muted">Initiator&apos;s reason: {reason}</p>}
              {r.status === "PENDING" && check && !check.ok && <Alert tone="info">{withRoleNames(check.reason)}</Alert>}
              {r.decisionNote && r.status !== "PENDING" && (
                <p className="px-2 text-sm text-fg-muted">
                  Final decision by {r.checkerName} on {fmt.dateTime(r.decidedAt)}: {r.decisionNote}
                </p>
              )}
            </Stack>
          );
        })}
      </Stack>
    );

  return (
    <div className="flex flex-col gap-6">
      <ModuleHeader
        icon={<ClipboardCheck className="size-6" />}
        eyebrow="Governance"
        title="Approvals"
        description="Every operation that needs approval follows its configured workflow: steps, approver roles, co-signing, SLAs and amount conditions. The initiator can never approve their own request."
        actions={
          can("workflows.manage") ? (
            <Button as={Link} href="/admin/workflows" variant="tertiary" iconBefore={<Workflow className="size-4" />}>
              Configure workflows
            </Button>
          ) : undefined
        }
      />

      <Card>
        <CardHeader actions={can("config.manage") ? <TextLink as={Link} href="/admin/configuration">Enable / disable</TextLink> : undefined}>
          <CardTitle>Approval workflows</CardTitle>
        </CardHeader>
        <CardContent>
          <ChipList>
            {db.config.workflows.map((w) => (
              <Chip key={w.id} tone={w.enabled ? "success" : "neutral"}>
                {w.name}: {w.enabled ? `${w.steps.length} step${w.steps.length === 1 ? "" : "s"}` : "off"}
              </Chip>
            ))}
          </ChipList>
        </CardContent>
      </Card>

      <Tabs
        items={[
          { id: "pending", label: "Pending", badge: pending.length || undefined, content: renderList(pending, "Nothing awaiting approval") },
          { id: "approved", label: "Approved", content: renderList(approved, "No approved requests yet") },
          { id: "closed", label: "Rejected & returned", content: renderList(closed, "No rejected or returned requests") },
        ]}
      />

      {dialog && (
        <ConfirmDialog
          open
          onOpenChange={(o) => !o && setDialog(null)}
          title={kindMeta[dialog.kind].title}
          description={`${dialog.request.summary} — step "${currentStep(dialog.request)?.name ?? ""}"`}
          tone={kindMeta[dialog.kind].tone}
          reason={kindMeta[dialog.kind].reason}
          minReasonLength={kindMeta[dialog.kind].reason === "required" ? db.config.settings.minReasonLength : undefined}
          confirmLabel={kindMeta[dialog.kind].confirm}
          onConfirm={async (note) => {
            await run("decideRequest", [dialog.request.id, dialog.kind, note || undefined]);
            setDialog(null);
          }}
        />
      )}
    </div>
  );
}
