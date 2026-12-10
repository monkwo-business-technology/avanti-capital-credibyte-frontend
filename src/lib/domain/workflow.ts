/**
 * Approval workflow engine: configurable multi-step routing (approver roles, any/all co-sign, SLA,
 * amount conditions) for every operation that needs approval. Definitions are configuration (Config.workflows).
 */
import { ruleBool } from "./rules";
import type { Config, PendingRequest, RequestDecision, RequestStep, WorkflowAction, WorkflowDefinition, WorkflowStepDef } from "./types";

export function workflowFor(config: Config, action: WorkflowAction): WorkflowDefinition | undefined {
  return config.workflows.find((w) => w.action === action && w.enabled);
}

// -- Conditions ---------------------------------------------------------------------
// Grammar: expr := clause (("and" | "or") clause)* ; clause := name op number ; op := > >= < <= == !=
// Evaluated left to right with "and" binding tighter than "or". Unknown variables make a clause false.

const OPS: Record<string, (a: number, b: number) => boolean> = {
  ">": (a, b) => a > b,
  ">=": (a, b) => a >= b,
  "<": (a, b) => a < b,
  "<=": (a, b) => a <= b,
  "==": (a, b) => a === b,
  "!=": (a, b) => a !== b,
};

export function validateCondition(condition: string): string | null {
  if (!condition.trim()) return null;
  for (const part of condition.split(/\s+(?:and|or)\s+/i)) {
    if (!/^\s*[a-zA-Z_][\w.]*\s*(>=|<=|==|!=|>|<)\s*-?\d+(\.\d+)?\s*$/.test(part)) return `Invalid condition clause "${part.trim()}". Use e.g. "amount > 500000".`;
  }
  return null;
}

export function evaluateCondition(condition: string | undefined, context: Record<string, number>): boolean {
  if (!condition || !condition.trim()) return true;
  const error = validateCondition(condition);
  if (error) throw new Error(error);
  return condition.split(/\s+or\s+/i).some((group) =>
    group.split(/\s+and\s+/i).every((clause) => {
      const m = clause.trim().match(/^([a-zA-Z_][\w.]*)\s*(>=|<=|==|!=|>|<)\s*(-?\d+(?:\.\d+)?)$/)!;
      const value = context[m[1]];
      return typeof value === "number" && OPS[m[2]](value, Number(m[3]));
    }),
  );
}

// -- Instances ------------------------------------------------------------------------

/** Builds the step list for a new request; steps whose condition is false are skipped. */
export function instantiateSteps(def: WorkflowDefinition, context: Record<string, number>, now: string): RequestStep[] {
  const steps: RequestStep[] = def.steps.map((s: WorkflowStepDef) => ({
    id: s.id,
    name: s.name,
    status: evaluateCondition(s.condition, context) ? "pending" : "skipped",
    mode: s.mode,
    approverRoles: [...s.approverRoles],
    slaHours: s.slaHours,
    condition: s.condition,
    decisions: [],
  }));
  activateNext(steps, now);
  return steps;
}

function activateNext(steps: RequestStep[], now: string): RequestStep | undefined {
  const next = steps.find((s) => s.status === "pending");
  if (next) {
    next.status = "current";
    next.startedAt = now;
    next.dueAt = new Date(new Date(now).getTime() + next.slaHours * 3_600_000).toISOString();
  }
  return next;
}

export function currentStep(req: PendingRequest): RequestStep | undefined {
  return req.steps?.find((s) => s.status === "current");
}

/** Remaining applicable steps after the current one (used to decide whether a decision is final). */
export function remainingSteps(req: PendingRequest): RequestStep[] {
  const steps = req.steps ?? [];
  const idx = steps.findIndex((s) => s.status === "current");
  return idx < 0 ? [] : steps.slice(idx + 1).filter((s) => s.status === "pending");
}

export type StepCheck = { ok: true } | { ok: false; reason: string };

/** Whether `actor` (with `roleId`) may decide the current step, applying segregation-of-duties rules. */
export function canDecide(config: Config, req: PendingRequest, actorId: string, roleId: string): StepCheck {
  const step = currentStep(req);
  if (!step) return { ok: false, reason: "This request has no step awaiting a decision." };
  if (!step.approverRoles.includes(roleId)) return { ok: false, reason: `Step "${step.name}" must be decided by: ${step.approverRoles.join(", ")}.` };
  // Maker ≠ checker is not configurable: dual control must always mean a distinct second user (PRD 1.2.3, 3.3).
  if (req.makerId === actorId) {
    return { ok: false, reason: "You initiated this request; a distinct authorised user must approve it." };
  }
  if (ruleBool(config, "workflow.sod.oneDecisionPerUser") && (req.steps ?? []).some((s) => s.decisions.some((d) => d.actorId === actorId))) {
    return { ok: false, reason: "You have already decided a step of this request; another approver must decide this step." };
  }
  if (step.mode === "all" && step.decisions.some((d) => d.roleId === roleId)) {
    return { ok: false, reason: `Your role has already co-signed step "${step.name}".` };
  }
  return { ok: true };
}

/**
 * Records a decision on the current step and advances the instance.
 * Returns the request outcome: PENDING (more steps), APPROVED (all steps done), REJECTED or RETURNED.
 */
export function recordDecision(req: PendingRequest, decision: RequestDecision): PendingRequest["status"] {
  const step = currentStep(req)!;
  step.decisions.push(decision);
  if (decision.decision === "rejected" || decision.decision === "returned") {
    step.status = decision.decision;
    step.completedAt = decision.at;
    for (const s of req.steps ?? []) if (s.status === "pending") s.status = "skipped";
    return decision.decision === "rejected" ? "REJECTED" : "RETURNED";
  }
  const complete = step.mode === "any" || step.approverRoles.every((r) => step.decisions.some((d) => d.roleId === r && (d.decision === "approved" || d.decision === "recommended")));
  if (!complete) return "PENDING";
  step.status = "approved";
  step.completedAt = decision.at;
  return activateNext(req.steps ?? [], decision.at) ? "PENDING" : "APPROVED";
}

/** Steps for a definition rendered as a diagram (no instance): validation of the definition itself. */
export function validateWorkflow(def: WorkflowDefinition, roleIds: string[]): string[] {
  const errors: string[] = [];
  if (!def.name.trim()) errors.push("Workflow name is required.");
  if (def.steps.length === 0) errors.push("A workflow needs at least one step.");
  for (const s of def.steps) {
    if (!s.name.trim()) errors.push("Every step needs a name.");
    if (s.approverRoles.length === 0) errors.push(`Step "${s.name}" needs at least one approver role.`);
    for (const r of s.approverRoles) if (!roleIds.includes(r)) errors.push(`Step "${s.name}" references unknown role "${r}".`);
    if (!(s.slaHours > 0)) errors.push(`Step "${s.name}" needs an SLA greater than zero.`);
    const c = s.condition ? validateCondition(s.condition) : null;
    if (c) errors.push(c);
  }
  return errors;
}
