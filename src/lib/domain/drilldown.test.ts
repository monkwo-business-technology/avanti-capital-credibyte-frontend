/**
 * Dashboard drill-down: every breakdown adds up to the dashboard figure it explains, and each widget has a permission.
 * Run: npm test
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { fixtureDb } from "../mock/testing-fixtures";
import { seedRoles } from "../mock/seed-config";
import { DomainError } from "./commands";
import { allDrilldownPermissions, dashboardDrilldown, drilldownPermission, drilldownQueues, drilldownWidgets, reportDrilldownPermission } from "./drilldown";
import { allPermissionKeys } from "./permissions";
import { portfolioSummary } from "./portfolio";

for (const profile of ["avanti", "demo-scenarios"] as const) {
  describe(`dashboard drill-down (${profile})`, () => {
    const db = fixtureDb(profile);
    const s = portfolioSummary(db);
    const drill = (widget: (typeof drilldownWidgets)[number], key: string, series?: string) => dashboardDrilldown(db, { widget, key, series });

    it("KPI tiles add up to the figures shown", () => {
      const disbursed = drill("kpis", "totalDisbursed");
      assert.equal(disbursed.totals.gross, s.totalDisbursed);
      assert.equal(disbursed.rows.length, s.disbursedCount);
      assert.equal(drill("kpis", "outstandingPrincipal").totals.principal, s.outstandingPrincipal);
      assert.equal(drill("kpis", "portfolioAtRisk").totals.principal, s.parPrincipal);
      const income = drill("kpis", "income");
      assert.equal(income.totals.total, s.interestCollected + s.feesCollected + s.upfrontFees);
      assert.equal(income.totals.penalties, s.penaltiesCollected);
    });

    it("portfolio report KPI tiles add up to the figures shown", () => {
      assert.equal(drill("kpis", "overdue").totals.overdue, s.overdue);
      assert.equal(drill("kpis", "interestCollected").totals.interest, s.interestCollected);
      assert.equal(drill("kpis", "feesCollected").totals.total, s.feesCollected + s.upfrontFees);
      assert.equal(drill("kpis", "penaltiesCollected").totals.penalties, s.penaltiesCollected);
      const writtenOff = drill("kpis", "writtenOff");
      assert.equal(writtenOff.totals.principal, s.writtenOff);
      assert.equal(writtenOff.rows.length, db.loans.filter((l) => l.writeOff).length);
    });

    it("monthly bars add up to each month's disbursed and collected amounts", () => {
      assert.ok(s.monthly.length > 0);
      for (const m of s.monthly) {
        assert.equal(drill("monthly", m.month, "disbursed").totals.gross, m.disbursed, `${m.month} disbursed`);
        assert.equal(drill("monthly", m.month, "collected").totals.amount, m.collected, `${m.month} collected`);
      }
    });

    it("status segments list exactly the loans counted", () => {
      for (const [status, count] of Object.entries(s.countsByStatus)) {
        const d = drill("status", status);
        assert.equal(d.rows.length, count, status);
        assert.ok(d.rows.every((r) => db.loans.find((l) => l.id === r.loanId)?.status === status));
      }
    });

    it("aging buckets list the loans, principal and overdue counted in each bucket", () => {
      for (const b of s.buckets) {
        const d = drill("aging", b.code);
        assert.equal(d.rows.length, b.count, b.code);
        assert.equal(d.totals.principal, b.principal, b.code);
        assert.equal(d.totals.overdue, b.overdue, b.code);
      }
    });

    it("work queues match the queue values", () => {
      const pipeline = db.loans.filter((l) => ["SUBMITTED", "UNDER_REVIEW"].includes(l.status));
      assert.equal(drill("queues", "underwriting").totals.requested, pipeline.reduce((a, l) => a + l.requestedAmount, 0));
      assert.equal(drill("queues", "awaitingDisbursement").rows.length, s.countsByStatus.APPROVED ?? 0);
      const pastDue = drill("queues", "delinquent");
      assert.equal(pastDue.totals.overdue, s.overdue);
      assert.equal(pastDue.rows.length, s.overdueCount, "the row's count and amount cover the same loans");
      assert.equal(drill("queues", "approvals").rows.length, db.requests.filter((r) => r.status === "PENDING").length);
      for (const q of drilldownQueues) assert.ok(drill("queues", q).title);
    });
  });
}

describe("dashboard drill-down guards", () => {
  const db = fixtureDb();

  it("refuses unknown figures", () => {
    assert.throws(() => dashboardDrilldown(db, { widget: "kpis", key: "nope" }), DomainError);
    assert.throws(() => dashboardDrilldown(db, { widget: "monthly", key: "2026-01", series: "nope" }), DomainError);
    assert.throws(() => dashboardDrilldown(db, { widget: "monthly", key: "January", series: "disbursed" }), DomainError);
    assert.throws(() => dashboardDrilldown(db, { widget: "aging", key: "nope" }), DomainError);
    assert.throws(() => dashboardDrilldown(db, { widget: "queues", key: "nope" }), DomainError);
  });

  it("every widget has a catalogued permission held by default only by the System Administrator", () => {
    const keys = [...drilldownWidgets.map((w) => drilldownPermission[w]), ...(Object.values(reportDrilldownPermission) as string[])];
    assert.deepEqual([...keys].sort(), [...allDrilldownPermissions].sort());
    for (const k of keys) assert.ok(allPermissionKeys.includes(k), k);
    for (const role of seedRoles()) {
      const held = keys.filter((k) => role.permissions.includes(k));
      assert.equal(held.length, role.id === "role_sysadmin" ? keys.length : 0, role.id);
    }
  });
});
