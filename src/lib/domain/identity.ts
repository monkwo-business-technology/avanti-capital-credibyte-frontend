/**
 * User account administration (PRD 1.1.1): provisioning with configured roles, profile changes and status
 * (Active / Suspended / Inactive). Credentials are not part of the model; the backend issues them alongside.
 */
import { audit, DomainError, guard, newId, requireReason, type CommandResult, type Ctx } from "./commands";
import type { Db, User, WorkflowAction } from "./types";
import { workflowFor } from "./workflow";

export type UserInput = Omit<User, "id" | "status">;
export type UserStatus = User["status"];

const MANAGE = "users.manage";

/** Maker ≠ checker needs at least a maker and a distinct checker among the eligible approvers. */
export const MIN_DISTINCT_APPROVERS = 2;

/** Workflows that must never be left without enough approvers (configuration changes would stall). */
const guardedWorkflows: WorkflowAction[] = ["CONFIG_CHANGE"];

/** Active staff users (not borrower sign-ins) holding an active approver role of the action's enabled workflow. */
export function eligibleApprovers(db: Db, action: WorkflowAction, users: User[] = db.users): User[] {
  const wf = workflowFor(db.config, action);
  if (!wf) return [];
  const roles = new Set(wf.steps.flatMap((s) => s.approverRoles).filter((r) => db.roles.some((x) => x.id === r && x.status === "ACTIVE")));
  return users.filter((u) => u.status === "ACTIVE" && !u.borrowerId && roles.has(u.roleId));
}

/** Refuses a user change that would leave an enabled guarded workflow with fewer than two eligible approvers. */
function assertApproversRemain(ctx: Ctx, next: User[]) {
  for (const action of guardedWorkflows) {
    const wf = workflowFor(ctx.db.config, action);
    if (!wf) continue;
    const before = eligibleApprovers(ctx.db, action).length;
    const after = eligibleApprovers(ctx.db, action, next).length;
    if (after < MIN_DISTINCT_APPROVERS && after < before) {
      throw new DomainError(`This change would leave the "${wf.name}" workflow with ${after} eligible approver(s); at least ${MIN_DISTINCT_APPROVERS} are needed so a second person can approve. Add another approver first.`);
    }
  }
}

function getUser(ctx: Ctx, id: string): User {
  const u = ctx.db.users.find((x) => x.id === id);
  if (!u) throw new DomainError("User not found.");
  return u;
}

export function validateUser(ctx: Ctx, input: UserInput, exceptId?: string): string[] {
  const errors: string[] = [];
  if (!input.name.trim()) errors.push("Name is required.");
  const email = input.email.trim().toLowerCase();
  if (!email) errors.push("Email is required.");
  else if (ctx.db.users.some((u) => u.id !== exceptId && u.email.toLowerCase() === email)) errors.push(`A user with email "${input.email.trim()}" already exists.`);
  const role = ctx.db.roles.find((r) => r.id === input.roleId);
  if (!role || role.status !== "ACTIVE") errors.push("Select an active role.");
  if (input.authProviders && input.authProviders.length === 0) errors.push("Select at least one sign-in method.");
  if (input.borrowerId) {
    if (!ctx.db.borrowers.some((b) => b.id === input.borrowerId)) errors.push("The linked borrower does not exist.");
    else if (ctx.db.users.some((u) => u.id !== exceptId && u.borrowerId === input.borrowerId)) errors.push("Another user is already linked to this borrower.");
  }
  return errors;
}

function normalise(input: UserInput): UserInput {
  return { ...input, name: input.name.trim(), email: input.email.trim(), phone: input.phone?.trim() || undefined, borrowerId: input.borrowerId || undefined, alias: input.alias?.trim() || undefined };
}

export function createUser(ctx: Ctx, input: UserInput): CommandResult {
  guard(ctx, MANAGE, "USER_CREATE", "User");
  const data = normalise(input);
  const errors = validateUser(ctx, data);
  if (errors.length) throw new DomainError(errors.join(" "));
  const user: User = { ...data, id: newId(ctx.db, "u"), status: "ACTIVE" };
  ctx.db.users.push(user);
  const role = ctx.db.roles.find((r) => r.id === user.roleId);
  audit(ctx, { action: "USER_CREATED", entityType: "User", entityId: user.id, entityLabel: user.email, summary: `Created user ${user.name} with role ${role?.name ?? user.roleId}${user.borrowerId ? " (borrower self-service)" : ""}` });
  return { message: `User ${user.name} created.`, id: user.id };
}

export function updateUser(ctx: Ctx, userId: string, input: UserInput): CommandResult {
  const user = getUser(ctx, userId);
  guard(ctx, MANAGE, "USER_UPDATE", "User", user.id, user.email);
  const data = normalise(input);
  if (user.id === ctx.actor.id && data.roleId !== user.roleId) throw new DomainError("You cannot change your own role.");
  const errors = validateUser(ctx, data, user.id);
  if (errors.length) throw new DomainError(errors.join(" "));
  const next = Object.fromEntries(Object.entries({ ...user, ...data }).filter(([, v]) => v !== undefined)) as User;
  const fields: (keyof User)[] = ["name", "email", "phone", "roleId", "authProviders", "borrowerId", "alias"];
  const changes = fields
    .filter((k) => JSON.stringify(user[k] ?? null) !== JSON.stringify(next[k] ?? null))
    .map((k) => ({ field: String(k), before: user[k] === undefined ? "" : String(user[k]), after: next[k] === undefined ? "" : String(next[k]) }));
  if (!changes.length) return { message: "No changes to save." };
  assertApproversRemain(ctx, ctx.db.users.map((u) => (u === user ? next : u)));
  ctx.db.users[ctx.db.users.indexOf(user)] = next;
  audit(ctx, { action: "USER_UPDATED", entityType: "User", entityId: next.id, entityLabel: next.email, summary: `Updated user ${next.name}`, changes });
  return { message: `User ${next.name} saved.`, id: next.id };
}

/** Activates, suspends or deactivates a user; a reason is mandatory and users cannot change their own status. */
export function setUserStatus(ctx: Ctx, userId: string, status: UserStatus, reason: string): CommandResult {
  const user = getUser(ctx, userId);
  guard(ctx, MANAGE, "USER_STATUS_CHANGE", "User", user.id, user.email);
  if (user.id === ctx.actor.id) throw new DomainError("You cannot change your own status.");
  const text = requireReason(ctx, reason, "status change");
  if (user.status === status) throw new DomainError(`User is already ${status.toLowerCase()}.`);
  assertApproversRemain(ctx, ctx.db.users.map((u) => (u === user ? { ...u, status } : u)));
  const before = user.status;
  user.status = status;
  audit(ctx, {
    action: "USER_STATUS_CHANGED",
    entityType: "User",
    entityId: user.id,
    entityLabel: user.email,
    summary: `User ${user.name} ${status === "ACTIVE" ? "activated" : status === "SUSPENDED" ? "suspended" : "deactivated"}`,
    changes: [{ field: "status", before, after: status }],
    reason: text,
  });
  return { message: `${user.name} is now ${status.toLowerCase()}.` };
}
