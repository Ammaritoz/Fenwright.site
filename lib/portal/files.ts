import "server-only";
import { neon } from "@neondatabase/serverless";
import { errMeta } from "@/lib/log";

/**
 * The files a client can download from Documents: decision log, decisions,
 * ingredients lists and released questionnaire answers. fenwright-watch makes them
 * and `sync` puts them in Neon (db/portal/003_files.sql).
 *
 * Security: as lib/portal/dashboard.ts. The slug must come from the route
 * params of a page or route that has checked that client's session. The
 * SELECT-only role plus row-level security limit each read to that client.
 */

export type PortalFileInfo = { name: string; title: string; kind: string; bytes: number; updatedAt: string };
export type PortalFile = { name: string; contentType: string; body: Buffer };

/** What the pipeline names files: never a slash, a quote or a space. */
export const FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,150}$/;

/** Only these leave as themselves. Anything else is served as a plain download, so nothing opens as a web page. */
const CONTENT_TYPES = new Set([
  "text/csv; charset=utf-8",
  "application/json",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
]);

const fixtureOn = () => process.env.NODE_ENV !== "production" && process.env.PORTAL_DASHBOARD_FIXTURE === "1";

/** The client's files, or null when they could not be read. None yet is an empty list. */
export async function listFiles(clientSlug: string): Promise<PortalFileInfo[] | null> {
  if (fixtureOn()) {
    const { filesFixture } = await import("./dashboard-fixture");
    return filesFixture().map((f) => ({ name: f.name, title: f.title, kind: f.kind, bytes: Buffer.byteLength(f.text), updatedAt: f.updatedAt }));
  }
  const url = process.env.PORTAL_DB_READ_URL;
  if (!url) return [];
  try {
    const sql = neon(url, { fetchOptions: { cache: "no-store" } });
    const [, rows] = await sql.transaction(
      [
        sql`SELECT set_config('app.client_slug', ${clientSlug}, true)`,
        sql`SELECT name, title, kind, octet_length(body) AS bytes, updated_at FROM portal_files WHERE client_slug = ${clientSlug} ORDER BY kind, title`,
      ],
      { readOnly: true }
    );
    return rows
      .filter((r) => FILE_NAME.test(String(r.name)))
      .map((r) => ({
        name: String(r.name),
        title: String(r.title),
        kind: String(r.kind),
        bytes: Number(r.bytes),
        updatedAt: new Date(r.updated_at as string).toISOString(),
      }));
  } catch (err) {
    // The table is made by hand (003_files.sql). Until then there are no files, which is not a fault.
    if ((err as { code?: string })?.code === "42P01") return [];
    console.error("[fenwright] portal files list failed:", errMeta(err));
    return null;
  }
}

/** One file, null when the client has no such file. Throws when it could not be read. */
export async function getFile(clientSlug: string, name: string): Promise<PortalFile | null> {
  if (!FILE_NAME.test(name)) return null;
  if (fixtureOn()) {
    const { filesFixture } = await import("./dashboard-fixture");
    const f = filesFixture().find((x) => x.name === name);
    return f ? { name, contentType: "text/csv; charset=utf-8", body: Buffer.from(f.text) } : null;
  }
  const url = process.env.PORTAL_DB_READ_URL;
  if (!url) return null;
  const sql = neon(url, { fetchOptions: { cache: "no-store" } });
  const [, rows] = await sql.transaction(
    [
      sql`SELECT set_config('app.client_slug', ${clientSlug}, true)`,
      sql`SELECT content_type, encode(body, 'base64') AS body FROM portal_files WHERE client_slug = ${clientSlug} AND name = ${name} LIMIT 1`,
    ],
    { readOnly: true }
  );
  const row = rows[0];
  if (!row) return null;
  const type = String(row.content_type);
  return {
    name,
    contentType: CONTENT_TYPES.has(type) ? type : "application/octet-stream",
    body: Buffer.from(String(row.body), "base64"),
  };
}
