/**
 * Which tutorials a role sees, and the manual's filters. A tutorial belongs to a role when the role holds any of its
 * permissions (or it needs none) and the role's sign-ins are of the tutorial's audience: a borrower role holds the
 * self-service permission "portal.access" and nothing beyond self-service and help (the System Administrator, holding
 * every permission, is a staff role).
 */
import { permissions } from "../domain/permissions";
import type { Role } from "../domain/types";
import { manualChapters, type ManualChapterId, type ManualTopic } from "./types";

export const borrowerRolePermission = "portal.access";

const borrowerModules = new Set<string>(["portal", "help"]);
const moduleOf = new Map<string, string>(permissions.map((p) => [p.key, p.module]));

export function isBorrowerRole(role: Pick<Role, "permissions">): boolean {
  return role.permissions.includes(borrowerRolePermission) && role.permissions.every((p) => borrowerModules.has(moduleOf.get(p) ?? ""));
}

export function topicForRole(topic: ManualTopic, role: Pick<Role, "permissions">): boolean {
  const borrower = isBorrowerRole(role);
  if (topic.audience === "borrower" && !borrower) return false;
  if (topic.audience === "staff" && borrower) return false;
  return topic.permissions.length === 0 || topic.permissions.some((p) => role.permissions.includes(p));
}

export type ManualFilter = {
  /** Role whose tutorials to show; undefined = every tutorial. */
  role?: Pick<Role, "permissions">;
  chapter?: ManualChapterId;
  /** Free text matched against title, summary, where, steps and tips (all words must match). */
  query?: string;
};

export function filterTopics(topics: ManualTopic[], f: ManualFilter): ManualTopic[] {
  const words = (f.query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  return topics.filter((t) => {
    if (f.role && !topicForRole(t, f.role)) return false;
    if (f.chapter && t.chapter !== f.chapter) return false;
    if (!words.length) return true;
    const text = [t.title, t.summary, t.where, ...t.steps, ...(t.tips ?? [])].join(" ").toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

/** Topics grouped by chapter in reading order; chapters without topics are left out. */
export function byChapter(topics: ManualTopic[]): { chapter: (typeof manualChapters)[number]; topics: ManualTopic[] }[] {
  return manualChapters.map((chapter) => ({ chapter, topics: topics.filter((t) => t.chapter === chapter.id) })).filter((g) => g.topics.length > 0);
}
