/**
 * Document files (TD-004): the configured size and content-type limits, and the stored-file details the API records.
 * Run: npm test
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { fixtureDb } from "../mock/testing-fixtures";
import * as cmd from "./commands";
import { ruleNumber } from "./rules";
import type { Db } from "./types";

function as(db: Db, userId: string) {
  const actor = db.users.find((u) => u.id === userId)!;
  return { db, actor, now: `${db.config.settings.businessDate}T10:00:00.000Z`, blocked: [] } as cmd.Ctx;
}

const docType = (db: Db) => db.config.lookups.documentTypes.find((t) => t.status === "ACTIVE")!.code;

describe("Document file limits (TD-004)", () => {
  it("refuses a document above documents.maxSizeBytes", () => {
    const db = fixtureDb();
    const b = db.borrowers[0];
    const max = ruleNumber(db.config, "documents.maxSizeBytes");
    assert.throws(() => cmd.uploadBorrowerDocument(as(db, "u_lo"), b.id, { typeCode: docType(db), fileName: "big.pdf", size: max + 1 }), /larger than/);
    cmd.uploadBorrowerDocument(as(db, "u_lo"), b.id, { typeCode: docType(db), fileName: "ok.pdf", size: max });
  });

  it("refuses a content type outside documents.allowedContentTypes", () => {
    const db = fixtureDb();
    const b = db.borrowers[0];
    assert.throws(() => cmd.uploadBorrowerDocument(as(db, "u_lo"), b.id, { typeCode: docType(db), fileName: "x.exe", size: 10, contentType: "application/x-msdownload" }), /not accepted/);
  });

  it("records the stored file on borrower and loan documents", () => {
    const db = fixtureDb();
    const b = db.borrowers[0];
    const stored = { storageKey: `borrowers/${b.id}/k1`, contentType: "application/pdf", sha256: "ab".repeat(32) };
    cmd.uploadBorrowerDocument(as(db, "u_lo"), b.id, { typeCode: docType(db), fileName: "id.pdf", size: 10, ...stored });
    assert.deepEqual({ storageKey: b.documents.at(-1)!.storageKey, contentType: b.documents.at(-1)!.contentType, sha256: b.documents.at(-1)!.sha256 }, stored);

    const loan = db.loans.find((l) => !l.disbursement && !["REJECTED", "CANCELLED"].includes(l.status));
    assert.ok(loan, "seed has an application before disbursement");
    const lstored = { storageKey: `loans/${loan.id}/k2`, contentType: "image/png", sha256: "cd".repeat(32) };
    cmd.uploadLoanDocument(as(db, "u_lo"), loan.id, { typeCode: docType(db), fileName: "payslip.png", size: 10, ...lstored });
    assert.equal(loan.documents.at(-1)!.storageKey, lstored.storageKey);
    assert.equal(loan.documents.at(-1)!.contentType, "image/png");
  });

  it("keeps metadata-only uploads (mock mode) without storage details", () => {
    const db = fixtureDb();
    const b = db.borrowers[0];
    cmd.uploadBorrowerDocument(as(db, "u_lo"), b.id, { typeCode: docType(db), fileName: "meta.pdf", size: 10 });
    assert.equal(b.documents.at(-1)!.storageKey, undefined);
  });
});
