/**
 * Zero-hardcoding checks (PRD §1, §3.1): policy values that used to be literals are read from configuration.
 * Run: npm test
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { seedConfig } from "../mock/seed-config";
import { periodDate } from "./dates";
import { superuserRoleId } from "./permissions";
import { ruleNumber } from "./rules";

describe("Hardening — configuration instead of literals", () => {
  it("schedules use the configured period length and refuse a frequency without one", () => {
    assert.equal(periodDate("2026-01-01", 2, { daysPerPeriod: 7 }), "2026-01-15");
    assert.equal(periodDate("2026-01-31", 1, { monthsPerPeriod: 1 }), "2026-02-28");
    assert.throws(() => periodDate("2026-01-01", 1, {}), /neither monthsPerPeriod nor daysPerPeriod/);
  });

  it("the superuser role comes from the roles.superuserRole rule", () => {
    const config = seedConfig("2026-12-01");
    assert.equal(superuserRoleId(config), "role_sysadmin");
    config.rules.find((r) => r.key === "roles.superuserRole")!.value = "role_admin";
    assert.equal(superuserRoleId(config), "role_admin");
  });

  it("dashboard windows are configured business rules", () => {
    const config = seedConfig("2026-12-01");
    for (const key of ["dashboard.repayments.windowDays", "dashboard.disbursements.windowDays", "dashboard.investments.payoutWindowDays", "dashboard.investments.maturityWindowDays"]) {
      assert.ok(ruleNumber(config, key) > 0, key);
    }
  });
});
