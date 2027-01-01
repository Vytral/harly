/** Fails the round trip if the old release misbehaves or anything is lost. */
import { readFileSync } from "node:fs";

const read = (name) => JSON.parse(readFileSync(`${process.argv[2]}/${name}.json`, "utf8"));
const probes = read("prepared");
const data = { before: read("before"), after: read("after") };
const failures = [];
const expect = (name, predicate, why) => {
  const probe = probes[name];
  if (!probe?.ok || !predicate(probe.value)) failures.push(`${name}: ${why}: ${JSON.stringify(probe)}`);
};

expect("ready", (v) => v === true, "not ready");
expect("screen.pipeline", () => true, "crashed");
expect("screen.candidate", (v) => !v.needsInformation, "shows a scoreless evaluation");
expect("render.candidateAiCard", () => true, "crashed");
expect("screen.automations", () => true, "crashed");
expect("portal.heldRejection", (v) => v.status === "active", "told the candidate early");
expect("portal.heldRejection", (v) => v.stageId?.endsWith("0012"), "does not show the step the candidate was moved to");
expect("queue.automations", (v) => v.failed === 0 && !v.tags.includes("ran-on-old") && v.tags.includes("plain-ran"), "queue blocked or wrong action");
expect("queue.starvation", (v) => v.healthyEventProcessed, "queue starved");
expect("mail.queued", (v) => v.sent.length === 0 && !v.rows.some((r) => r.includes("Unknown kind")), "mail lost or sent early");
expect("mail.feedbackReminder", (v) => v === 0, "reminded about a closed application");
expect("mail.stageMove", (v) => v.candidateEmails === 0 && v.delivered === 0, "emailed against the stage rule");
expect("webhooks.paused", (v) => v.deliveriesToPausedEndpoint === 0, "delivered to a paused endpoint");
expect("api.selfBookedInterview", (v) => v === "self_booked", "0.6 cannot read a self-booked interview");
expect("cron.interviewSync", (v) => !v.some((r) => r.includes("outlook")), "abandoned a new sync");
expect("privacy.anonymize", (v) => v.outcome === "retention off", "anonymised someone who consented to stay");
const vocabulary = read("vocabulary");
for (const list of ["triggers", "actions", "operators"]) {
  expect("vocabulary", (v) => JSON.stringify(v[list]) === JSON.stringify(vocabulary[list]), `${list} frozen in downgrade.ts differ from the old release`);
}
expect("privacy.manualAnonymize", (v) => v === "anonymized", "could not anonymise");
expect("privacy.setAside", (v) => v === 0, "kept records about people the old release erased");
expect("render.scoredAiCard", () => true, "crashed");
expect("screen.webhooks", (v) => v > 0, "crashed");
const old = read("old");
for (const table of ["offers", "documents", "document_associations", "document_versions"]) {
  if (JSON.stringify(old[table]) !== JSON.stringify(data.after[table])) failures.push(`restore touched ${table}`);
}
const evidence = (table, id) => data.after[table].some((r) => r.includes(id));
if (!evidence("offers", "000000000a11") || !evidence("documents", "000000000a12")) failures.push("signed offer evidence is gone");
expect("privacy.importCredential", (v) => v.expiredStillStored === 0, "kept an expired credential");

// Row by row. The old release wrote too (moves, anonymisation, erasure), so a
// difference is only accepted on the records the probes acted on.
const touched = [
  "000000000106", // anonymised on the old release
  "000000000206",
  "000000000405",
  "000000000406",
  "forgotten@rollback",
  "000000000a06",
  "70000000-0000-4000-8000-000000000012", // edited on the old release
  "rollback-probe",
  "70000000-0000-4000-8000-000000000104", // anonymised on the old release
  "70000000-0000-4000-8000-000000000105", // erased on the old release
  "70000000-0000-4000-8000-000000000204",
  "70000000-0000-4000-8000-000000000205",
  "gone@rollback",
  "asked@rollback",
  "staged@rollback",
];
const same = (a, b, column) =>
  JSON.stringify({ ...JSON.parse(a), [column]: null }) === JSON.stringify({ ...JSON.parse(b), [column]: null });
if (read("old").candidates.some((r) => r.includes("searchcanary"))) failures.push("search text was there while the old release ran");
let lost = 0;
for (const [table, rows] of Object.entries(data.before)) {
  const after = new Set(data.after[table] ?? []);
  for (const row of rows) {
    if (after.has(row) || touched.some((id) => row.includes(id))) continue;
    // Cleared by prepare; this release's cron writes it again.
    if (table === "candidates" && data.after[table].some((r) => same(r, row, "search_text"))) continue;
    // Expected: the old release processed or published these, or the credential was erased.
    const value = JSON.parse(row);
    if (["domain_event_outbox", "cron_runs"].includes(table)) {
      if (data.after[table].some((r) => JSON.parse(r).id === value.id)) continue;
    }
    // The probe fixture stamps the hash the seed could not compute.
    if (table === "workflow_definition_versions") {
      const twin = data.after[table].map(JSON.parse).find((r) => r.id === value.id);
      if (twin && JSON.stringify({ ...twin, content_hash: "" }) === JSON.stringify({ ...value, content_hash: "" })) continue;
    }
    // The probe back-dates webhooks; everything else on them, the secret above all, must be the same.
    if (table === "webhook_endpoints") {
      const twin = data.after[table].map(JSON.parse).find((r) => r.id === value.id);
      if (twin && JSON.stringify({ ...twin, created_at: "" }) === JSON.stringify({ ...value, created_at: "" })) continue;
    }
    if (table === "import_runs" && value.credentials_ciphertext) continue;
    if (table === "interview_syncs" || table === "email_outbox") {
      const twin = (data.after[table] ?? []).map(JSON.parse).find((r) => r.id === value.id);
      if (twin && twin.status === value.status && twin.kind === value.kind) continue;
    }
    lost += 1;
    failures.push(`lost or changed: ${table} ${row.slice(0, 300)}`);
  }
}

const edited = data.after.job_stages.map(JSON.parse).find((r) => r.id.endsWith("0012"));
if (!edited?.email_config.editedOnOld) failures.push("restore overwrote a setting changed on the old release");
if (data.after.import_items.some((r) => r.includes("staged@"))) failures.push("kept staged import data");
if (data.after.application_drafts.some((r) => r.includes("asked@"))) failures.push("kept the draft of an erased candidate");

if (failures.length) {
  console.error(failures.join("\n"));
  process.exit(1);
}
console.log(`round trip ok: ${Object.keys(data.before).length} tables compared, ${lost} rows lost`);
