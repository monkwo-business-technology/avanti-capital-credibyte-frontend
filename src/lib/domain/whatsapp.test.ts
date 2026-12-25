/**
 * WhatsApp outreach links and the borrower WhatsApp number.
 * Run: npm test
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { seedConfig } from "../mock/seed-config";
import { fixtureDb } from "../mock/testing-fixtures";
import * as cmd from "./commands";
import { whatsappDigits, whatsappLink, whatsappMessage } from "./whatsapp";

describe("WhatsApp links", () => {
  const config = seedConfig("2026-12-01");

  it("normalise numbers to international digits, adding the configured country code to local numbers", () => {
    assert.equal(whatsappDigits(config, "+234 812 770 5733"), "2348127705733");
    assert.equal(whatsappDigits(config, "0812-770-5733"), "2348127705733");
    assert.equal(whatsappDigits(config, "00447700900123"), "447700900123");
    assert.equal(whatsappDigits(config, "2348127705733"), "2348127705733");
    assert.equal(whatsappDigits(config, "  "), "");
  });

  it("open a wa.me chat with the international number and, when given, the URL-encoded pre-filled message", () => {
    assert.equal(whatsappLink(config, "0812 770 5733"), "https://wa.me/2348127705733");
    assert.equal(whatsappLink(config, "+234 812 770 5733", "Hello Ada, loan LN-1 is due today"), "https://wa.me/2348127705733?text=Hello%20Ada%2C%20loan%20LN-1%20is%20due%20today");
    assert.equal(whatsappLink(config, undefined, "Hi"), undefined);
  });

  it("the link format and country code are rules", () => {
    config.rules.find((r) => r.key === "borrowers.whatsapp.linkTemplate")!.value = "whatsapp://send?phone={{number}}&text={{text}}";
    config.rules.find((r) => r.key === "borrowers.whatsapp.countryCode")!.value = "44";
    assert.equal(whatsappLink(config, "07700 900123"), "whatsapp://send?phone=447700900123");
    assert.equal(whatsappLink(config, "07700 900123", "Hi"), "whatsapp://send?phone=447700900123&text=Hi");
  });

  it("fill the configured message for the context; placeholders are checked when an administrator saves one", () => {
    const db = fixtureDb();
    const msg = whatsappMessage(db.config, "repayment.overdue", { borrowerName: "Ada", officerName: "Tunde", loanRef: "LN-1", amountDue: "NGN 5,000.00", dueDate: "2026-12-01", dueText: "3 days overdue" });
    assert.ok(msg.startsWith("Hello Ada") && msg.includes("LN-1") && msg.includes("3 days overdue") && !msg.includes("{{"));
    assert.equal(whatsappMessage(db.config, "nope", {}), "");
    const ctx = { db, actor: db.users.find((u) => u.id === "u_sys")!, now: `${db.config.settings.businessDate}T10:00:00.000Z`, blocked: [] } as cmd.Ctx;
    assert.throws(() => cmd.saveWhatsAppTemplate(ctx, { context: "repayment.overdue", body: "Hi {{password}}" }), /Unknown placeholder/);
    assert.throws(() => cmd.saveWhatsAppTemplate(ctx, { context: "nope", body: "Hi" }), /Unknown WhatsApp context/);
    assert.throws(() => cmd.saveWhatsAppTemplate({ ...ctx, actor: db.users.find((u) => u.id === "u_lo")! }, { context: "borrower.general", body: "Hi" }));
    cmd.saveWhatsAppTemplate(ctx, { context: "borrower.general", body: "Hi {{borrowerName}}" });
    assert.ok(db.config.whatsappTemplates!.some((t) => t.context === "borrower.general" && t.body === "Hi {{borrowerName}}") || db.requests.some((r) => r.action === "CONFIG_CHANGE" && r.status === "PENDING"));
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
