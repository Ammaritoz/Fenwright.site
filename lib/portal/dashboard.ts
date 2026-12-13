import "server-only";
import { cache } from "react";
import { neon } from "@neondatabase/serverless";
import { errMeta } from "@/lib/log";
import { parseDashboard, type DashboardResult } from "./dashboard-schema";

/**
 * The one place the portal reads live monitoring data.
 *
 * fenwright-watch keeps its working data in a local SQLite file and pushes a
 * client-safe summary to Neon after each run (`fenwright-watch sync`). This
 * reads that summary for one client. Swap the source here and nothing in the
 * UI changes.
 *
 * Security: the slug must come from the route params of a portal page, which
 * middleware.ts has already gated on that client's session cookie. Never call
 * this with a slug taken from a query string or a form. The connection uses
 * PORTAL_DB_READ_URL, a SELECT-only role (db/portal/001_snapshot.sql), never
 * the owner-level DATABASE_URL, and row-level security limits that role to
 * the one client this read is for (db/portal/002_rls.sql).
 *
 * Never throws: a Neon outage shows the client a calm "unavailable" card
 * while the documents keep working.
 *
 * Wrapped in React cache() so the app shell (sidebar product list) and the
 * page share one Neon read per request instead of making two.
 */
export const getDashboard = cache(async function getDashboard(clientSlug: string): Promise<DashboardResult> {
  // Development only: a sample payload, to work on the UI without Neon.
  // Hard-gated on NODE_ENV so it can never reach a client in production.
  if (process.env.NODE_ENV !== "production" && process.env.PORTAL_DASHBOARD_FIXTURE === "1") {
    const { dashboardFixture } = await import("./dashboard-fixture");
    return parseDashboard(dashboardFixture());
  }

  const url = process.env.PORTAL_DB_READ_URL;
  if (!url) return { ok: false, reason: "not-configured" };

  try {
    // no-store: Next.js otherwise caches this fetch in its data cache (even
    // under force-dynamic), and the portal keeps showing an old snapshot
    // after `fenwright-watch sync` has written a new one.
    const sql = neon(url, { fetchOptions: { cache: "no-store" } });
    // Row-level security (db/portal/002_rls.sql) only shows portal_reader the
    // rows of the client named in app.client_slug, set here for this one
    // transaction. The WHERE stays as well: two independent checks.
    const [, rows] = await sql.transaction(
      [
        sql`SELECT set_config('app.client_slug', ${clientSlug}, true)`,
        sql`SELECT payload FROM portal_snapshot WHERE client_slug = ${clientSlug} LIMIT 1`,
      ],
      { readOnly: true }
    );
    const result = parseDashboard(rows[0]?.payload);
    if (!result.ok && result.reason === "invalid") {
      // The operator needs to know the pipeline and the site disagree.
      console.error("[fenwright] portal dashboard payload failed validation for a client");
    }
    return result;
  } catch (err) {
    console.error(
      "[fenwright] portal dashboard read failed:",
      err instanceof Error ? err.message : errMeta(err)
    );
    return { ok: false, reason: "unreachable" };
  }
});
