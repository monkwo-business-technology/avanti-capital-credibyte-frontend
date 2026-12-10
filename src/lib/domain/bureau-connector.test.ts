/**
 * Credit bureau connector port (TD-003): commands use the connector on the context when one is given (the API's real
 * bureau), and the deterministic demo connector otherwise.
 * Run: npm test
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { fixtureDb } from "../mock/testing-fixtures";
import { bureauCheck, type BureauConnector, type BureauInquiry, type Ctx } from "./commands";
import type { Db } from "./types";

function setup(bureau?: BureauConnector) {
  const db: Db = fixtureDb();
  const ctx: Ctx = { db, actor: db.users.find((u) => u.id === "u_ca")!, now: `${db.config.settings.businessDate}T10:00:00.000Z`, blocked: [], bureau };
  return { db, ctx, borrower: db.borrowers[0], profile: db.config.bureauProfiles.find((p) => p.active)! };
}

describe("Credit bureau connector port", () => {
  it("sends the mapped inquiry to the configured connector and reads its answer through the field mappings", () => {
    const seen: BureauInquiry[] = [];
    const { ctx, borrower, profile } = setup((inquiry) => {
      seen.push(inquiry);
      return { latencyMs: 40, response: { report: { creditScore: 731, defaultCount: 1, bureauRef: "EXT-1" } } };
    });
    const { report } = bureauCheck(ctx, borrower.id, { trigger: "AUTOMATED", forceFresh: true });
    assert.equal(seen.length, 1);
    assert.equal(seen[0].profile.id, profile.id);
    assert.equal(seen[0].request.identifier, borrower.primaryId);
    assert.equal(report.status, "SUCCESS");
    assert.equal(report.score, 731);
    assert.equal(report.defaults, 1);
    assert.equal(report.bureauRef, "EXT-1");
    assert.equal(report.latencyMs, 40);
  });

  it("records a connector failure with its status and reason, and audits it as pending retry", () => {
    const { ctx, db, borrower } = setup(() => ({ latencyMs: 12, failure: { status: "ERROR", reason: "Bureau refused the inquiry (HTTP 401)" } }));
    const { report } = bureauCheck(ctx, borrower.id, { trigger: "AUTOMATED", forceFresh: true });
    assert.equal(report.status, "ERROR");
    assert.equal(report.summary?.reason, "Bureau refused the inquiry (HTTP 401)");
    assert.equal(db.audit[0].action, "BUREAU_INQUIRY_UNAVAILABLE");
  });

  it("treats an answer slower than the profile timeout as Unavailable", () => {
    const { ctx, borrower, profile } = setup(() => ({ latencyMs: profile.timeoutMs + 1, response: { report: { creditScore: 700 } } }));
    const { report } = bureauCheck(ctx, borrower.id, { trigger: "AUTOMATED", forceFresh: true });
    assert.equal(report.status, "UNAVAILABLE");
  });

  it("uses the deterministic demo connector when none is configured", () => {
    const a = setup();
    const b = setup();
    const r1 = bureauCheck(a.ctx, a.borrower.id, { trigger: "AUTOMATED", forceFresh: true }).report;
    const r2 = bureauCheck(b.ctx, b.borrower.id, { trigger: "AUTOMATED", forceFresh: true }).report;
    assert.equal(r1.score, r2.score);
    assert.equal(r1.bureauRef, r2.bureauRef);
  });
});
