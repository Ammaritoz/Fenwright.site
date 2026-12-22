/**
 * Diff what this codebase writes to Airtable against the live schema.
 *
 *   npm run airtable:check
 *
 * Read-only: it fetches table metadata and writes nothing. Run it after
 * changing lib/airtable-schema.ts and after editing a table in the Airtable UI.
 */

import { airtableExpectations } from "../lib/airtable-schema";

type AirtableTable = { name: string; fields: { name: string }[] };

async function fetchTables(baseId: string, apiKey: string): Promise<AirtableTable[]> {
  const res = await fetch(`https://api.airtable.com/v0/meta/bases/${baseId}/tables`, {
    headers: { Authorization: `Bearer ${apiKey}` },
  });
  if (res.status === 403) {
    throw new Error(
      "403 from Airtable. The personal access token probably does not list this " +
        "base. Add it at https://airtable.com/create/tokens under the token's " +
        "Access section."
    );
  }
  if (!res.ok) {
    throw new Error(`${res.status} ${res.statusText}: ${(await res.text()).slice(0, 200)}`);
  }
  return ((await res.json()) as { tables: AirtableTable[] }).tables;
}

async function main() {
  const baseId = process.env.AIRTABLE_RECORDS_BASE_ID;
  // Same fallback as getRecordsBase() in lib/airtable.ts.
  const apiKey = process.env.AIRTABLE_RECORDS_API_KEY || process.env.AIRTABLE_API_KEY;
  // Not a pass: nothing was checked.
  if (!baseId || !apiKey) throw new Error("AIRTABLE_RECORDS_BASE_ID and an API key must be set in .env.local.");

  const tables = await fetchTables(baseId, apiKey);
  const problems: string[] = [];

  for (const { table, fields, writtenBy } of airtableExpectations) {
    const live = tables.find((t) => t.name === table);
    if (!live) {
      problems.push(`${table}: table not found. Base has: ${tables.map((t) => t.name).join(", ")}`);
      continue;
    }
    const missing = fields.filter((f) => !live.fields.some((l) => l.name === f));
    if (missing.length) problems.push(`${table}: ${writtenBy} writes fields that do not exist: ${missing.join(", ")}`);
    else console.log(`  OK ${table.padEnd(12)} ${fields.length} fields, written by ${writtenBy}`);
  }

  if (problems.length) {
    console.error("\nSchema mismatch. Airtable will reject these writes:\n");
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  console.log("\nEvery table this codebase writes to exists with the fields it expects.");
}

main().catch((err) => {
  console.error("airtable:check failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
