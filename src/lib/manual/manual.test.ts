/**
 * User manual: every tutorial is well formed and unlocked by catalogued permissions, each role sees exactly the
 * tutorials its permissions allow (borrowers only portal ones), the filters work, and every role's PDF builds.
 * Run: npm test
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { allPermissionKeys } from "../domain/permissions";
import { seedRoles } from "../mock/seed-config";
import { buildManualPdf, manualPdfFileName, pdfText } from "./pdf";
import { byChapter, filterTopics, isBorrowerRole, topicForRole } from "./select";
import { manualTopics } from "./topics";
import { manualChapters } from "./types";

describe("Manual content", () => {
  it("has unique ids, known chapters, catalogued permissions, steps and existing related topics", () => {
    const ids = new Set<string>();
    const chapters = new Set<string>(manualChapters.map((c) => c.id));
    for (const t of manualTopics) {
      assert.ok(!ids.has(t.id), `duplicate id ${t.id}`);
      ids.add(t.id);
      assert.ok(chapters.has(t.chapter), `${t.id}: unknown chapter ${t.chapter}`);
      for (const p of t.permissions) assert.ok(allPermissionKeys.includes(p), `${t.id}: unknown permission ${p}`);
      assert.ok(t.title.trim() && t.summary.trim() && t.where.trim(), t.id);
      assert.ok(t.steps.length >= 2, `${t.id}: needs steps`);
    }
    for (const t of manualTopics) for (const r of t.related ?? []) assert.ok(ids.has(r), `${t.id}: related ${r} does not exist`);
  });

  it("covers every chapter", () => {
    for (const c of manualChapters) assert.ok(manualTopics.some((t) => t.chapter === c.id), c.id);
  });
});

describe("Tutorials per role", () => {
  const roles = seedRoles();

  it("every role holds the manual permission and has tutorials", () => {
    for (const role of roles) {
      assert.ok(role.permissions.includes("help.manual.view"), role.id);
      assert.ok(filterTopics(manualTopics, { role }).length > 0, role.id);
    }
  });

  it("a role sees a tutorial only when it holds one of its permissions; borrowers see portal tutorials only", () => {
    for (const role of roles) {
      for (const t of filterTopics(manualTopics, { role })) {
        assert.ok(t.permissions.length === 0 || t.permissions.some((p) => role.permissions.includes(p)), `${role.id}: ${t.id}`);
        if (isBorrowerRole(role)) assert.notEqual(t.audience, "staff", `${role.id}: ${t.id}`);
        else assert.notEqual(t.audience, "borrower", `${role.id}: ${t.id}`);
      }
    }
    const sysadmin = roles.find((r) => r.id === "role_sysadmin")!;
    const auditor = roles.find((r) => r.id === "role_aud")!;
    assert.ok(filterTopics(manualTopics, { role: auditor }).length < filterTopics(manualTopics, { role: sysadmin }).length);
  });

  it("follows the live role configuration: granting a permission adds its tutorials", () => {
    const role = structuredClone(roles.find((r) => r.id === "role_aud")!);
    const topic = manualTopics.find((t) => t.audience === "staff" && t.permissions.length > 0 && !topicForRole(t, role))!;
    role.permissions.push(topic.permissions[0]);
    assert.ok(topicForRole(topic, role));
  });
});

describe("Filters", () => {
  it("search needs every word; chapter narrows; groups keep reading order", () => {
    const repay = filterTopics(manualTopics, { query: "repayment" });
    assert.ok(repay.length > 0 && repay.every((t) => JSON.stringify(t).toLowerCase().includes("repayment")));
    assert.equal(filterTopics(manualTopics, { query: "repayment zzzz-nothing" }).length, 0);
    assert.ok(filterTopics(manualTopics, { chapter: "admin" }).every((t) => t.chapter === "admin"));
    const order = byChapter(manualTopics).map((g) => g.chapter.id);
    assert.deepEqual(order, manualChapters.map((c) => c.id).filter((id) => order.includes(id)));
  });
});

describe("PDF", () => {
  it("builds for every role with cover, contents and one page or more per chapter", () => {
    for (const role of seedRoles()) {
      const topics = filterTopics(manualTopics, { role });
      const doc = buildManualPdf({ institution: "Test Institution", audienceLabel: role.name, generatedOn: "1 December 2026", topics });
      assert.ok(doc.getNumberOfPages() >= 2 + byChapter(topics).length, role.id);
      assert.ok(doc.output("arraybuffer").byteLength > 1000, role.id);
    }
  });

  it("uses safe file names and Latin-1 text", () => {
    assert.equal(manualPdfFileName("Operations / Treasury Officer"), "user-manual-operations-treasury-officer.pdf");
    assert.equal(pdfText("Lending → “Borrowers” – new…"), 'Lending > "Borrowers" - new...');
  });
});
