import { NextResponse, type NextRequest } from "next/server";
import { getClient } from "@/content/clients";
import { sessionCookieName, verifySession } from "@/lib/portal/cookie";
import { getFile } from "@/lib/portal/files";
import { errMeta } from "@/lib/log";

/**
 * Download one of the client's files (lib/portal/files.ts).
 *
 * middleware.ts already gates /portal/<slug>/... on that client's session. It
 * is checked again here, so the file never rests on one check. Always sent as
 * a download, never opened as a page.
 */
export const dynamic = "force-dynamic";
export const maxDuration = 15;

const plain = (text: string, status: number) =>
  new NextResponse(text, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });

export async function GET(req: NextRequest, { params }: { params: { client: string; name: string } }) {
  const { client: slug, name } = params;
  if (!getClient(slug)) return plain("Not found.", 404);
  const signedIn = await verifySession(slug, req.cookies.get(sessionCookieName(slug))?.value).catch(() => false);
  if (!signedIn) return plain("Your session has ended. Unlock the portal again and retry.", 401);

  let file;
  try {
    file = await getFile(slug, name);
  } catch (err) {
    console.error("[fenwright] portal file read failed:", errMeta(err));
    return plain("We could not load this file just now. Please try again in a moment.", 503);
  }
  if (!file) return plain("This file is no longer available. Go back to Documents for the current list.", 404);

  return new NextResponse(new Uint8Array(file.body), {
    headers: {
      "Content-Type": file.contentType,
      // The name has passed FILE_NAME, so it cannot break out of the quotes.
      "Content-Disposition": `attachment; filename="${file.name}"`,
      "Content-Length": String(file.body.length),
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
