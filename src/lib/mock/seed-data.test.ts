/**
 * Every seed profile must build against the current domain rules (workflows, limits, validation).
 * Run: npm test
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { seedDb, type SeedProfile } from "./seed-data";

const profiles: SeedProfile[] = ["avanti", "demo-scenarios"];

describe("Seed profiles", () => {
  for (const profile of profiles) {
    it(`builds the "${profile}" profile`, () => {
      const db = seedDb(profile);
      assert.ok(db.loans.length > 0, "no loans seeded");
      assert.ok(db.borrowers.length > 0, "no borrowers seeded");
    });
  }

  it("follows the loan approval workflow in the demo scenarios (no approval left pending)", () => {
    const db = seedDb("demo-scenarios");
    // Migrated legacy loans carry no origination decision; check the loans the demo originated.
    const disbursed = db.loans.filter((l) => l.disbursement && !l.migration);
    assert.equal(disbursed.length, 7, "expected the seven demo servicing loans to be disbursed");
    for (const l of disbursed) assert.equal(l.decision?.outcome, "APPROVED", l.ref);
    const stuck = db.requests.filter((r) => r.action === "LOAN_APPROVAL" && r.status === "PENDING" && db.loans.find((l) => l.id === r.entityId)?.disbursement);
    assert.equal(stuck.length, 0);
  });
});
