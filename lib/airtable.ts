import "server-only";
import Airtable, { type FieldSet } from "airtable";
import { errMeta } from "@/lib/log";
import {
  AGREEMENTS_TABLE,
  COMPLETIONS_TABLE,
  FEEDBACK_TABLE,
  MESSAGES_TABLE,
  OUTBOX_TABLE,
  UPLOADS_TABLE,
} from "@/lib/airtable-schema";

/**
 * The client-records base: signed agreements, feedback, completions, uploads,
 * messages and outgoing email.
 *
 * Two rules hold for everything here. Reads fail soft: when Airtable is not
 * configured or cannot be reached the page still renders, without the record.
 * Writes fail loud: a client must never be told something was saved (least of
 * all a signature) when no record exists. logUpload is the one exception.
 *
 * Table names and field lists live in lib/airtable-schema.ts so that
 * `npm run airtable:check` verifies exactly what these functions write.
 */

let recordsBase: Airtable.Base | null = null;

/** Falls back to AIRTABLE_API_KEY, since one personal access token can cover several bases. */
function getRecordsBase(): Airtable.Base | null {
  const apiKey = process.env.AIRTABLE_RECORDS_API_KEY || process.env.AIRTABLE_API_KEY;
  const baseId = process.env.AIRTABLE_RECORDS_BASE_ID;
  if (!apiKey || !baseId) return null;
  recordsBase ??= new Airtable({ apiKey }).base(baseId);
  return recordsBase;
}

const FORMULA_START = /^[=+\-@\t\r]/;

/**
 * Neutralise spreadsheet formula injection.
 *
 * Airtable treats these values as plain text, but once a table is exported to
 * CSV and opened in Excel, a cell beginning with =, +, -, @ or a control
 * character is evaluated as a formula. A leading apostrophe forces text.
 */
function deFormula(value: string): string {
  return FORMULA_START.test(value) ? `'${value}` : value;
}

/** Undo deFormula, so a client who starts a message with "-" reads back what they wrote. */
function displayText(value: unknown): string {
  const s = String(value ?? "");
  return s.startsWith("'") && FORMULA_START.test(s.slice(1)) ? s.slice(1) : s;
}

/** Match every given field exactly, with quotes and backslashes escaped so a value cannot rewrite the filter. */
function where(match: Record<string, string>): string {
  const terms = Object.entries(match).map(
    ([field, value]) => `{${field}}='${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`,
  );
  return terms.length === 1 ? terms[0] : `AND(${terms.join(",")})`;
}

const describe = (err: unknown) => (err instanceof Error ? err.message : errMeta(err));

/** Run a read, giving `fallback` when Airtable is not configured or fails. */
async function read<T>(what: string, fallback: T, query: (base: Airtable.Base) => Promise<T>): Promise<T> {
  const base = getRecordsBase();
  if (!base) return fallback;
  try {
    return await query(base);
  } catch (err) {
    console.error(`[fenwright] ${what} failed:`, describe(err));
    return fallback;
  }
}

/**
 * Add one row. String values are made spreadsheet-safe. Throws on failure.
 *
 * With `once`, a row already matching those fields is left alone and the
 * result is false, so a double click or a daily job stores one row.
 */
async function write(what: string, table: string, fields: FieldSet, once?: Record<string, string>): Promise<boolean> {
  const base = getRecordsBase();
  if (!base) throw new Error(`AIRTABLE_RECORDS_BASE_ID is not set; cannot record ${what}.`);
  try {
    if (once) {
      const found = await base(table)
        .select({ maxRecords: 1, fields: Object.keys(once).slice(-1), filterByFormula: where(once) })
        .firstPage();
      if (found.length > 0) return false;
    }
    const safe = Object.entries(fields).map(([k, v]) => [k, typeof v === "string" ? deFormula(v) : v]);
    await base(table).create([{ fields: Object.fromEntries(safe) }]);
    return true;
  } catch (err) {
    // A personal access token lists its bases explicitly, and a base created
    // later is not added to it. Airtable's own 403 reads as a config bug, so
    // name the fix.
    if ((err as { statusCode?: number })?.statusCode === 403) {
      throw new Error(
        `Airtable refused the ${what} write (403). The personal access token most likely does not list ` +
          `the records base. Add it at https://airtable.com/create/tokens under the token's Access section.`,
      );
    }
    // The SDK throws plain objects whose toString() names the rejected field.
    throw err instanceof Error ? err : new Error(String(err));
  }
}

const now = () => new Date().toISOString();

// --- Agreements and feedback ---------------------------------------------------

/** Record acceptance of a client agreement: the evidence that a contract was signed. */
export async function logAgreementAcceptance(input: {
  clientSlug: string;
  businessName: string;
  documentSlug: string;
  signatoryName: string;
  ip: string;
  userAgent: string;
}): Promise<void> {
  await write("agreement acceptance", AGREEMENTS_TABLE, {
    ClientSlug: input.clientSlug,
    BusinessName: input.businessName,
    Document: input.documentSlug,
    SignatoryName: input.signatoryName,
    AcceptedAt: now(),
    Ip: input.ip,
    UserAgent: input.userAgent.slice(0, 500),
  });
}

/** Store a completed client feedback form. */
export async function logClientFeedback(input: {
  clientSlug: string;
  businessName: string;
  documentSlug: string;
  /** Pre-serialised "label: score" lines. */
  ratings: string;
  /** Pre-serialised "question: answer" blocks. */
  answers: string;
  testimonial: string;
  respondentName: string;
}): Promise<void> {
  await write("client feedback", FEEDBACK_TABLE, {
    ClientSlug: input.clientSlug,
    BusinessName: input.businessName,
    Document: input.documentSlug,
    Ratings: input.ratings,
    Answers: input.answers,
    Testimonial: input.testimonial,
    RespondentName: input.respondentName,
    SubmittedAt: now(),
  });
}

/** Who left a record, and when. */
export type SignedRecord = { name: string; at: string };

/**
 * The earliest record a client has left in a table for one document.
 *
 * What a client has signed or submitted is read from the record we actually
 * saved, not from a flag someone has to remember to edit in the client file.
 */
function findSignedRecord(table: string, clientSlug: string, documentSlug: string, nameField: string, timeField: string) {
  return read<SignedRecord | null>("record lookup", null, async (base) => {
    const [row] = await base(table)
      .select({
        maxRecords: 1,
        fields: [nameField, timeField],
        sort: [{ field: timeField, direction: "asc" }],
        filterByFormula: where({ ClientSlug: clientSlug, Document: documentSlug }),
      })
      .firstPage();
    return row ? { name: displayText(row.fields[nameField]), at: String(row.fields[timeField] ?? "") } : null;
  });
}

/** Has this client already signed this agreement document? */
export function getAgreementAcceptance(clientSlug: string, documentSlug: string): Promise<SignedRecord | null> {
  return findSignedRecord(AGREEMENTS_TABLE, clientSlug, documentSlug, "SignatoryName", "AcceptedAt");
}

/** Has this client already sent this feedback form? */
export function getFeedbackSubmission(clientSlug: string, documentSlug: string): Promise<SignedRecord | null> {
  return findSignedRecord(FEEDBACK_TABLE, clientSlug, documentSlug, "RespondentName", "SubmittedAt");
}

// --- Report approvals ----------------------------------------------------------

/**
 * A client's written approval of one version of a report draft. Kept in the
 * Agreements table beside the signed agreements: it is the same kind of
 * evidence (who, when, from where). Document reads
 * "Approval <report id> sha256:<hash>", where the report id names the CVE,
 * stage and product, so no agreement lookup ever matches one.
 */
export type ReportApproval = { itemId: string; hash: string; by: string; at: string };

const APPROVAL = /^Approval (\S+) sha256:([0-9a-f]{64})$/;

/** Record an approval. Throws if it was not stored. */
export async function logReportApproval(input: {
  clientSlug: string;
  businessName: string;
  itemId: string;
  hash: string;
  name: string;
  role: string;
  ip: string;
  userAgent: string;
}): Promise<void> {
  await write("report approval", AGREEMENTS_TABLE, {
    ClientSlug: input.clientSlug,
    BusinessName: input.businessName,
    Document: `Approval ${input.itemId} sha256:${input.hash}`,
    SignatoryName: `${input.name} (${input.role})`,
    AcceptedAt: now(),
    Ip: input.ip,
    UserAgent: input.userAgent.slice(0, 500),
  });
}

/** Every approval this client has given, or null when the records cannot be read. */
export function listReportApprovals(clientSlug: string): Promise<ReportApproval[] | null> {
  return read<ReportApproval[] | null>("approval list", null, async (base) => {
    const rows = await base(AGREEMENTS_TABLE)
      .select({
        fields: ["Document", "SignatoryName", "AcceptedAt"],
        filterByFormula: `AND(${where({ ClientSlug: clientSlug })},FIND('Approval ',{Document})=1)`,
      })
      .all();
    return rows.flatMap((r) => {
      const m = APPROVAL.exec(String(r.fields.Document ?? ""));
      const at = String(r.fields.AcceptedAt ?? "");
      return m && at ? [{ itemId: m[1], hash: m[2], by: displayText(r.fields.SignatoryName), at }] : [];
    });
  });
}

// --- Uploads -------------------------------------------------------------------

export type ReceivedUpload = { at: string; bytes: number };

/**
 * Record that an encrypted upload reached storage.
 *
 * The pipeline deletes each object from storage once it collects it, so storage
 * cannot tell a client "we have your file" afterwards. This row can. It never
 * throws: a missing Uploads table must not make a successful upload look failed.
 *
 * Returns "exists" for an upload already recorded. The caller texts the
 * operator only for the other two, so replaying the request cannot spam their
 * phone.
 */
export async function logUpload(input: {
  clientSlug: string;
  objectKey: string;
  bytes: number;
}): Promise<"created" | "exists" | "unavailable"> {
  try {
    const created = await write(
      "upload",
      UPLOADS_TABLE,
      { ClientSlug: input.clientSlug, ObjectKey: input.objectKey, SizeBytes: input.bytes, ReceivedAt: now() },
      { ObjectKey: input.objectKey },
    );
    return created ? "created" : "exists";
  } catch (err) {
    console.error("[fenwright] upload record failed:", describe(err));
    return "unavailable";
  }
}

/** Uploads this client has sent, newest first. */
export function listUploads(clientSlug: string): Promise<ReceivedUpload[]> {
  return read<ReceivedUpload[]>("upload list", [], async (base) => {
    const rows = await base(UPLOADS_TABLE)
      .select({
        maxRecords: 50,
        fields: ["SizeBytes", "ReceivedAt"],
        sort: [{ field: "ReceivedAt", direction: "desc" }],
        filterByFormula: where({ ClientSlug: clientSlug }),
      })
      .firstPage();
    return rows.map((r) => ({ at: String(r.fields.ReceivedAt ?? ""), bytes: Number(r.fields.SizeBytes ?? 0) }));
  });
}

// --- Completions ---------------------------------------------------------------

/**
 * Record that a client marked an attention item as done.
 *
 * It is the client's own statement ("I have approved and submitted this"), not
 * proof of anything: for a report draft, the filing itself happens on ENISA's
 * platform. Once per client and item.
 */
export async function logCompletion(input: {
  clientSlug: string;
  itemId: string;
  kind: string;
  title: string;
  ip: string;
}): Promise<void> {
  await write(
    "completion",
    COMPLETIONS_TABLE,
    {
      ItemId: input.itemId,
      ClientSlug: input.clientSlug,
      Kind: input.kind,
      Title: input.title.slice(0, 300),
      CompletedAt: now(),
      Ip: input.ip,
    },
    { ClientSlug: input.clientSlug, ItemId: input.itemId },
  );
}

/** When the client marked one item done (ISO timestamp), or null. Shown as "submitted on ..." on a report. */
export function getCompletion(clientSlug: string, itemId: string): Promise<string | null> {
  return read<string | null>("completion lookup", null, async (base) => {
    const [row] = await base(COMPLETIONS_TABLE)
      .select({
        maxRecords: 1,
        fields: ["CompletedAt"],
        filterByFormula: where({ ClientSlug: clientSlug, ItemId: itemId }),
      })
      .firstPage();
    return row ? String(row.fields.CompletedAt ?? "") || null : null;
  });
}

/** Ids of the items this client has marked done. */
export function listCompletions(clientSlug: string): Promise<Set<string>> {
  return read<Set<string>>("completion list", new Set(), async (base) => {
    // all(), not firstPage(): a page stops at 100 rows, and a completion that
    // fell off the end would bring its reporting deadline back as unfinished.
    const rows = await base(COMPLETIONS_TABLE)
      .select({ fields: ["ItemId"], filterByFormula: where({ ClientSlug: clientSlug }) })
      .all();
    return new Set(rows.map((r) => String(r.fields.ItemId ?? "")).filter(Boolean));
  });
}

// --- Portal messages -----------------------------------------------------------

export type RecheckReason = "Does not affect us" | "Does affect us" | "Our build changed" | "Other";
export type MessageRow = {
  id: string;
  topic: string;
  author: "Client" | "Fenwright";
  body: string;
  recheck: RecheckReason | null;
  outcome: "Decision kept" | "Decision changed" | null;
  at: string;
};

/**
 * A client's message on a finding or report thread. Fenwright replies by
 * adding a row in Airtable with Author = Fenwright and the same ClientSlug and
 * Topic.
 */
export async function logMessage(input: {
  clientSlug: string;
  topic: string;
  body: string;
  recheck: RecheckReason | null;
  ip: string;
  /** Where the "we replied" email goes (an Airtable automation sends it). */
  clientEmail?: string;
}): Promise<void> {
  await write("message", MESSAGES_TABLE, {
    Body: input.body,
    ClientSlug: input.clientSlug,
    Topic: input.topic,
    Author: "Client",
    ...(input.recheck ? { Recheck: input.recheck } : {}),
    ...(input.clientEmail ? { ClientEmail: input.clientEmail } : {}),
    CreatedAt: now(),
    Ip: input.ip,
  });
}

/** This client's messages (the newest 500), oldest first. Pages read it through getMessages (cached per request). */
export function listMessages(clientSlug: string): Promise<MessageRow[]> {
  return read<MessageRow[]>("message list", [], async (base) => {
    const rows = await base(MESSAGES_TABLE)
      .select({
        maxRecords: 500,
        fields: ["Body", "Topic", "Author", "Recheck", "Outcome", "CreatedAt"],
        filterByFormula: where({ ClientSlug: clientSlug }),
        // Newest first, so it is the oldest messages the cap drops.
        sort: [{ field: "CreatedAt", direction: "desc" }],
      })
      .all();
    return rows
      .map((r) => ({
        id: r.id,
        topic: String(r.fields.Topic ?? ""),
        author: (r.fields.Author === "Fenwright" ? "Fenwright" : "Client") as MessageRow["author"],
        body: displayText(r.fields.Body),
        recheck: (r.fields.Recheck as RecheckReason | undefined) ?? null,
        outcome: (r.fields.Outcome as MessageRow["outcome"] | undefined) ?? null,
        // A reply typed straight into Airtable may leave CreatedAt blank;
        // Airtable's own creation time stops it being hidden from the client.
        at: String(r.fields.CreatedAt || r._rawJson?.createdTime || ""),
      }))
      .filter((m) => m.topic && m.body && m.at)
      .sort((a, b) => a.at.localeCompare(b.at));
  });
}

// --- Outbox: emails to clients, sent by an Airtable automation ------------------

/**
 * Queue one email to a client. An Airtable automation sends each new Outbox row
 * (with a copy to us). `key` makes it once-only, so a job that runs daily never
 * sends the same notice twice. Returns true when a new row was written.
 */
export function queueClientEmail(input: {
  to: string;
  subject: string;
  body: string;
  clientSlug: string;
  key: string;
}): Promise<boolean> {
  return write(
    "outbox email",
    OUTBOX_TABLE,
    {
      Subject: input.subject.slice(0, 200),
      To: input.to,
      Body: input.body,
      ClientSlug: input.clientSlug,
      Key: input.key,
      CreatedAt: now(),
    },
    { Key: input.key },
  );
}
