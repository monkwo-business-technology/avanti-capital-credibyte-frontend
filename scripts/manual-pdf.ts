/**
 * Writes the user manual as PDF files for sharing outside the application: one per shipped role (the tutorials that
 * role may perform) and the complete manual. Roles are the shipped defaults (src/lib/mock/seed-config.ts); a tenant
 * that changed its roles gets its own role's PDF from Help → User manual → "Download PDF".
 * Usage: npm run manual:pdf [-- <output directory>]   (default: manual-pdf/, git-ignored)
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { buildManualPdf, manualPdfFileName } from "../src/lib/manual/pdf";
import { filterTopics } from "../src/lib/manual/select";
import { manualTopics } from "../src/lib/manual/topics";
import { seedConfig, seedRoles } from "../src/lib/mock/seed-config";

const out = resolve(process.argv[2] ?? "manual-pdf");
mkdirSync(out, { recursive: true });
const config = seedConfig(new Date().toISOString().slice(0, 10));
const generatedOn = new Date().toLocaleDateString(config.settings.locale, { day: "numeric", month: "long", year: "numeric" });
const institution = config.settings.institutionName;

const write = (audienceLabel: string, topics: typeof manualTopics) => {
  const file = join(out, manualPdfFileName(audienceLabel));
  writeFileSync(file, Buffer.from(buildManualPdf({ institution, audienceLabel, generatedOn, topics }).output("arraybuffer")));
  console.log(`${file}  (${topics.length} tutorials)`);
};

for (const role of seedRoles().filter((r) => r.status === "ACTIVE")) write(role.name, filterTopics(manualTopics, { role }));
write("All roles", manualTopics);
