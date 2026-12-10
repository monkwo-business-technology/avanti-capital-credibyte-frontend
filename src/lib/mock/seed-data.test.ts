/**
 * The application seeds exactly one account (the System Administrator); test personas live only in fixtures, and
 * every fixture profile builds against the current domain rules (workflows, limits, validation).
 * Run: npm test
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, it } from "node:test";

import { emptyDb, seedDb, SYSTEM_ADMIN_ID } from "./seed-data";
import { fixtureDb, type FixtureProfile } from "./testing-fixtures";

describe("Application seed", () => {
  it("seeds a single System Administrator account and no other sign-ins", () => {
    for (const db of [emptyDb("2026-12-03"), seedDb()]) {
      assert.deepEqual(
        db.users.map((u) => [u.id, u.roleId]),
        [[SYSTEM_ADMIN_ID, "role_sysadmin"]],
      );
    }
  });

  it("migrates the registers as the System Administrator without persona users", () => {
    const db = seedDb();
    assert.ok(db.loans.length > 0 && db.loans.every((l) => !!l.migration), "only migrated loans");
    assert.ok(db.investments.length > 0);
    assert.ok(db.audit.length > 0 && db.audit.every((a) => a.actorId === SYSTEM_ADMIN_ID), "every seeded change is audited to the System Administrator");
    // Register account officers have no user yet: their names are kept on the migrated records.
    assert.ok(db.loans.every((l) => !l.accountOfficerId && !!l.migration!.accountOfficerName));
  });
});

describe("Test fixtures", () => {
  const profiles: FixtureProfile[] = ["avanti", "demo-scenarios"];
  for (const profile of profiles) {
    it(`builds the "${profile}" fixture profile`, () => {
      const db = fixtureDb(profile);
      assert.ok(db.loans.length > 0, "no loans");
      assert.ok(db.borrowers.length > 0, "no borrowers");
      assert.ok(db.users.some((u) => u.id === "u_lo") && db.users.some((u) => u.borrowerId), "personas and borrower sign-ins");
    });
  }

  it("follows the loan approval workflow in the demo scenarios (no approval left pending)", () => {
    const db = fixtureDb("demo-scenarios");
    // Migrated legacy loans carry no origination decision; check the loans the demo originated.
    const disbursed = db.loans.filter((l) => l.disbursement && !l.migration);
    assert.equal(disbursed.length, 7, "expected the seven demo servicing loans to be disbursed");
    for (const l of disbursed) assert.equal(l.decision?.outcome, "APPROVED", l.ref);
    const stuck = db.requests.filter((r) => r.action === "LOAN_APPROVAL" && r.status === "PENDING" && db.loans.find((l) => l.id === r.entityId)?.disbursement);
    assert.equal(stuck.length, 0);
  });

  it("is never imported by application code", () => {
    const src = join(__dirname, "..", "..");
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) && !path.endsWith(`${sep}testing-fixtures.ts`) && /\b(?:from|import)\s*\(?\s*["'][^"']*testing-fixtures["']/.test(readFileSync(path, "utf8"))) {
          offenders.push(relative(src, path));
        }
      }
    };
    walk(src);
    assert.deepEqual(offenders, []);
  });
});
