/**
 * Configuration governance (PRD 3.1, 3.3, 3.4): dual control for configuration changes, maker ≠ checker that cannot
 * be switched off, effective-dated products / rules / lookups, and complete before/after audit values.
 * Run: npm test
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { fixtureEmptyDb } from "../mock/testing-fixtures";
import * as cmd from "./commands";
import { canDecide } from "./workflow";
import type { Db } from "./types";

function freshDb(date = "2026-10-01"): Db {
  return fixtureEmptyDb(date);
}

function as(db: Db, userId: string) {
  const actor = db.users.find((u) => u.id === userId)!;
  return { db, actor, now: `${db.config.settings.businessDate}T10:00:00.000Z`, blocked: [] } as cmd.Ctx;
}

/** The pending CONFIG_CHANGE request for `entityId`. */
function pendingConfig(db: Db, entityId: string) {
  const req = db.requests.find((r) => r.action === "CONFIG_CHANGE" && r.entityId === entityId && r.status === "PENDING");
  assert.ok(req, `expected a pending configuration change for ${entityId}`);
  return req;
}

const approve = (db: Db, entityId: string, checker = "u_admin2") => cmd.decideRequest(as(db, checker), pendingConfig(db, entityId).id, "approved");

describe("Configuration changes need a second administrator (PRD 3.3)", () => {
  it("a business rule change waits for approval; the maker cannot approve it; a distinct admin can", () => {
    const db = freshDb();
    const rule = () => db.config.rules.find((r) => r.key === "api.list.defaultPageSize")!;
    const before = rule().value;
    const r = cmd.setRule(as(db, "u_admin"), "api.list.defaultPageSize", 7);
    assert.equal(r.pending, true);
    assert.equal(rule().value, before, "value unchanged until approved");
    assert.throws(() => cmd.decideRequest(as(db, "u_admin"), pendingConfig(db, "rule:api.list.defaultPageSize").id, "approved"), /distinct authorised user/);
    approve(db, "rule:api.list.defaultPageSize");
    assert.equal(rule().value, 7);
    const changed = db.audit.find((a) => a.action === "CONFIG_CHANGED" && a.entityId === "api.list.defaultPageSize")!;
    assert.deepEqual(changed.changes, [{ field: "api.list.defaultPageSize", before: JSON.stringify(before), after: "7" }]);
    assert.ok(db.audit.some((a) => a.action === "CONFIG_CHANGE_REQUESTED" && a.actorId === "u_admin"));
  });

  it("maker ≠ checker cannot be switched off: the rule is gone and the check always applies", () => {
    const db = freshDb();
    assert.equal(db.config.rules.some((r) => r.key === "workflow.sod.makerCannotApprove"), false);
    cmd.saveRole(as(db, "u_sys"), { ...db.roles.find((r) => r.id === "role_ca")!, approvalLimit: 1 });
    const req = pendingConfig(db, "role_ca");
    assert.deepEqual(canDecide(db.config, req, "u_sys", "role_sysadmin"), { ok: false, reason: "You initiated this request; a distinct authorised user must approve it." });
  });

  it("role permissions and approval limits change only after approval", () => {
    const db = freshDb();
    const limit = db.roles.find((r) => r.id === "role_ca")!.approvalLimit;
    cmd.saveRole(as(db, "u_admin"), { ...db.roles.find((r) => r.id === "role_ca")!, approvalLimit: 999_999_999 });
    assert.equal(db.roles.find((r) => r.id === "role_ca")!.approvalLimit, limit);
    approve(db, "role_ca");
    assert.equal(db.roles.find((r) => r.id === "role_ca")!.approvalLimit, 999_999_999);
  });

  it("lookups, aging buckets, KYC requirements, settings and bureau profiles are all governed", () => {
    const db = freshDb();
    const admin = as(db, "u_admin");
    assert.equal(cmd.upsertLookup(admin, "paymentMethods", { code: "USSD", label: "USSD", status: "ACTIVE" }).pending, true);
    assert.equal(cmd.saveAgingBuckets(admin, db.config.agingBuckets).pending, true);
    assert.equal(cmd.saveKycRequirement(admin, { ...db.config.kycRequirements[0], documentTypes: [] }).pending, true);
    assert.equal(cmd.updateSettings(admin, { institutionName: "Renamed" }).pending, true);
    assert.equal(cmd.saveBureauProfile(as(db, "u_sys"), { ...db.config.bureauProfiles[0], validityDays: 1 }).pending, true);
    assert.equal(db.config.settings.institutionName === "Renamed", false);
    approve(db, "settings");
    assert.equal(db.config.settings.institutionName, "Renamed");
  });

  it("turning an approval workflow off needs approval; turning one on does not", () => {
    const db = freshDb();
    const wf = () => db.config.workflows.find((w) => w.action === "WRITE_OFF")!;
    assert.equal(cmd.setWorkflowEnabled(as(db, "u_admin"), "WRITE_OFF", false).pending, true);
    assert.equal(wf().enabled, true);
    approve(db, "workflow:WRITE_OFF");
    assert.equal(wf().enabled, false);
    assert.equal(cmd.setWorkflowEnabled(as(db, "u_admin"), "WRITE_OFF", true).pending, undefined);
    assert.equal(wf().enabled, true);
  });

  it("draft products are edited directly; changes to a live product wait for approval", () => {
    const db = freshDb();
    const draft = db.products.find((p) => p.status === "DRAFT")!;
    assert.equal(cmd.saveProduct(as(db, "u_admin"), { ...draft, name: "Renamed draft" }).pending, undefined);
    assert.equal(db.products.find((p) => p.id === draft.id)!.name, "Renamed draft");
    const live = db.products.find((p) => p.id === "prd_pers")!;
    assert.equal(cmd.saveProduct(as(db, "u_admin"), { ...live, annualRate: 21 }).pending, true);
    assert.equal(db.products.find((p) => p.id === "prd_pers")!.annualRate, live.annualRate);
  });

  it("when configuration dual control is switched off (itself approved), changes apply at once", () => {
    const db = freshDb();
    cmd.setWorkflowEnabled(as(db, "u_admin"), "CONFIG_CHANGE", false);
    approve(db, "workflow:CONFIG_CHANGE");
    assert.equal(cmd.setRule(as(db, "u_admin"), "api.list.defaultPageSize", 9).pending, undefined);
    assert.equal(db.config.rules.find((r) => r.key === "api.list.defaultPageSize")!.value, 9);
  });
});

describe("Effective dating (PRD 3.1)", () => {
  it("a product version with a later effective date applies when the business date reaches it", () => {
    const db = freshDb("2026-10-01");
    const live = db.products.find((p) => p.id === "prd_pers")!;
    const rate = live.annualRate;
    const version = live.version;
    cmd.saveProduct(as(db, "u_admin"), { ...live, annualRate: rate + 2, effectiveFrom: "2026-11-01" });
    approve(db, "prd_pers");
    const p = () => db.products.find((x) => x.id === "prd_pers")!;
    assert.equal(p().annualRate, rate, "current version still used before the effective date");
    assert.equal(p().scheduled?.product.annualRate, rate + 2);
    cmd.setBusinessDate(as(db, "u_sys"), "2026-10-31");
    assert.equal(p().annualRate, rate);
    cmd.setBusinessDate(as(db, "u_sys"), "2026-11-01");
    assert.equal(p().annualRate, rate + 2);
    assert.equal(p().version, version + 1);
    assert.equal(p().scheduled, undefined);
  });

  it("a business rule value scheduled for a later date applies on that date", () => {
    const db = freshDb("2026-10-01");
    cmd.setRule(as(db, "u_admin"), "api.list.defaultPageSize", 11, "2026-10-05");
    approve(db, "rule:api.list.defaultPageSize");
    const rule = () => db.config.rules.find((r) => r.key === "api.list.defaultPageSize")!;
    assert.notEqual(rule().value, 11);
    assert.equal(rule().scheduled?.effectiveFrom, "2026-10-05");
    cmd.setBusinessDate(as(db, "u_sys"), "2026-10-05");
    assert.equal(rule().value, 11);
    assert.equal(rule().effectiveFrom, "2026-10-05");
    assert.equal(rule().scheduled, undefined);
  });

  it("lookup items are not available before their effective date", () => {
    const db = freshDb("2026-10-01");
    const freq = db.config.lookups.repaymentFrequencies[0];
    freq.effectiveFrom = "2026-12-01";
    assert.equal(cmd.lookupAvailable(db.config, "repaymentFrequencies", freq.code), false);
    const product = { ...db.products[0], id: "", code: "LN-EFF", frequency: freq.code };
    assert.ok(cmd.validateProduct(db.config, product).includes("Select a configured repayment frequency."));
    db.config.settings.businessDate = "2026-12-01";
    assert.equal(cmd.lookupAvailable(db.config, "repaymentFrequencies", freq.code), true);
  });
});

describe("Configuration audit records before/after values (PRD 3.4)", () => {
  it("product changes record fees, eligibility and waterfall, not just headline fields", () => {
    const db = freshDb();
    const draft = db.products.find((p) => p.status === "DRAFT")!;
    cmd.saveProduct(as(db, "u_admin"), { ...draft, eligibility: { ...draft.eligibility, minAge: 30 }, waterfall: [...draft.waterfall].reverse() });
    const entry = db.audit.find((a) => a.action === "PRODUCT_UPDATED" && a.entityId === draft.id)!;
    const fields = entry.changes!.map((c) => c.field);
    assert.ok(fields.includes("eligibility") && fields.includes("waterfall"), `changes: ${fields.join(", ")}`);
    assert.match(entry.changes!.find((c) => c.field === "eligibility")!.after ?? "", /"minAge":30/);
  });

  it("bureau profile, aging buckets and workflow saves record what changed", () => {
    const db = freshDb();
    cmd.setWorkflowEnabled(as(db, "u_admin"), "CONFIG_CHANGE", false);
    approve(db, "workflow:CONFIG_CHANGE");
    const profile = db.config.bureauProfiles[0];
    cmd.saveBureauProfile(as(db, "u_sys"), { ...profile, scoreBands: [...profile.scoreBands].slice(1), fieldMappings: { score: "fico" } });
    const bureau = db.audit.find((a) => a.action === "CONFIG_CHANGED" && a.entityId === "bureau")!;
    assert.ok(["scoreBands", "fieldMappings"].every((f) => bureau.changes!.some((c) => c.field === f)));

    const buckets = db.config.agingBuckets.map((b) => ({ ...b, label: `${b.label}*` }));
    cmd.saveAgingBuckets(as(db, "u_admin"), buckets);
    const aging = db.audit.find((a) => a.action === "CONFIG_CHANGED" && a.entityId === "agingBuckets")!;
    assert.match(aging.changes![0].after ?? "", /\*/);

    const wf = db.config.workflows.find((w) => w.action === "WRITE_OFF")!;
    cmd.saveWorkflow(as(db, "u_admin"), { ...wf, description: "Changed" });
    const saved = db.audit.find((a) => a.action === "CONFIG_CHANGED" && a.entityId === "workflows" && a.summary.includes(wf.name))!;
    assert.deepEqual(saved.changes!.map((c) => c.field), ["description"]);
  });
});
