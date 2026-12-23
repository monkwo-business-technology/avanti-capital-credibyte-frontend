/**
 * WhatsApp outreach links and the borrower WhatsApp number.
 * Run: npm test
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { seedConfig } from "../mock/seed-config";
import { fixtureDb } from "../mock/testing-fixtures";
import * as cmd from "./commands";
import { whatsappDigits, whatsappLink } from "./whatsapp";

describe("WhatsApp links", () => {
  const config = seedConfig("2026-12-01");

  it("normalise numbers to international digits, adding the configured country code to local numbers", () => {
    assert.equal(whatsappDigits(config, "+234 812 770 5733"), "2348127705733");
    assert.equal(whatsappDigits(config, "0812-770-5733"), "2348127705733");
    assert.equal(whatsappDigits(config, "00447700900123"), "447700900123");
    assert.equal(whatsappDigits(config, "2348127705733"), "2348127705733");
    assert.equal(whatsappDigits(config, "  "), "");
  });

  it("open the installed WhatsApp app by default; the link format and country code are rules", () => {
    assert.equal(whatsappLink(config, "0812 770 5733"), "whatsapp://send?phone=2348127705733");
    assert.equal(whatsappLink(config, undefined), undefined);
    config.rules.find((r) => r.key === "borrowers.whatsapp.linkTemplate")!.value = "https://wa.me/{{number}}";
    config.rules.find((r) => r.key === "borrowers.whatsapp.countryCode")!.value = "44";
    assert.equal(whatsappLink(config, "07700 900123"), "https://wa.me/447700900123");
  });
});

describe("Borrower WhatsApp number", () => {
  it("is saved on edit, audited, and must look like a phone number", () => {
    const db = fixtureDb();
    const ctx = { db, actor: db.users.find((u) => u.id === "u_lo")!, now: `${db.config.settings.businessDate}T10:00:00.000Z`, blocked: [] } as cmd.Ctx;
    const b = db.borrowers[0];
    const input = { ...b, email: b.email || "b@example.com", address: b.address || "1 Main Street", monthlyIncome: b.monthlyIncome || 100_000_00, whatsappNumber: "+234 812 000 0000" } as cmd.BorrowerInput;
    cmd.updateBorrower(ctx, b.id, input);
    assert.equal(b.whatsappNumber, "+234 812 000 0000");
    assert.ok(db.audit[0].changes?.some((c) => c.field === "whatsappNumber"));
    assert.throws(() => cmd.updateBorrower(ctx, b.id, { ...input, whatsappNumber: "call me" }), /WhatsApp number/);
  });
});
