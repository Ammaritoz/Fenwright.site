/**
 * What this codebase expects each table in the client-records base
 * (AIRTABLE_RECORDS_BASE_ID) to look like.
 *
 * Deliberately free of "server-only" and of the Airtable SDK, so both the
 * writers in lib/airtable.ts and the checker in scripts/airtable-check.ts can
 * import it, and the check cannot drift from the code.
 *
 * It exists because mocked unit tests assert what the code WRITES and can never
 * assert what Airtable will ACCEPT: a renamed field fails every write with a 422.
 *
 * Run `npm run airtable:check` after changing anything here.
 */

export const AGREEMENTS_TABLE = "Agreements";
export const FEEDBACK_TABLE = "Feedback";
export const UPLOADS_TABLE = "Uploads";
export const COMPLETIONS_TABLE = "Completions";
export const MESSAGES_TABLE = "Messages";
/** For links into Airtable only. */
export const MESSAGES_TABLE_ID = "tbl3D1necduHDhOuA";
export const OUTBOX_TABLE = "Outbox";

export type TableExpectation = {
  table: string;
  /** Every field this codebase writes. Airtable may have extras; that is fine. */
  fields: readonly string[];
  writtenBy: string;
};

export const airtableExpectations: readonly TableExpectation[] = [
  {
    table: AGREEMENTS_TABLE,
    fields: [
      "ClientSlug",
      "BusinessName",
      "Document",
      "SignatoryName",
      "AcceptedAt",
      "Ip",
      "UserAgent",
    ],
    writtenBy: "logAgreementAcceptance() and logReportApproval()",
  },
  {
    table: FEEDBACK_TABLE,
    fields: [
      "ClientSlug",
      "BusinessName",
      "Document",
      "Ratings",
      "Answers",
      "Testimonial",
      "RespondentName",
      "SubmittedAt",
    ],
    writtenBy: "logClientFeedback()",
  },
  {
    table: COMPLETIONS_TABLE,
    fields: ["ItemId", "ClientSlug", "Kind", "Title", "CompletedAt", "Ip"],
    writtenBy: "logCompletion()",
  },
  {
    table: OUTBOX_TABLE,
    fields: ["Subject", "To", "Body", "ClientSlug", "Key", "CreatedAt", "SentAt", "LastError"],
    writtenBy: "createOutboxRow() and markOutboxRow()",
  },
  {
    table: MESSAGES_TABLE,
    fields: ["Body", "ClientSlug", "Topic", "Author", "Recheck", "Outcome", "CreatedAt", "Ip", "ClientEmail"],
    writtenBy: "logMessage()",
  },
  {
    table: UPLOADS_TABLE,
    fields: ["ClientSlug", "ObjectKey", "SizeBytes", "ReceivedAt"],
    writtenBy: "logUpload()",
  },
] as const;
