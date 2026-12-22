import { notFound } from "next/navigation";
import { getClient, getDoc } from "@/content/clients";
import type { Client, DocRecord } from "@/content/clients/types";
import { Agreement } from "@/components/portal/docs/Agreement";
import { Welcome } from "@/components/portal/docs/Welcome";
import { Invoice } from "@/components/portal/docs/Invoice";
import { Brief } from "@/components/portal/docs/Brief";
import { Delivery } from "@/components/portal/docs/Delivery";
import { Report } from "@/components/portal/docs/Report";
import { PaymentDetails } from "@/components/portal/docs/PaymentDetails";
import { ThankYou } from "@/components/portal/docs/ThankYou";
import { Feedback } from "@/components/portal/docs/Feedback";
import { Packages } from "@/components/portal/docs/Packages";
import { getAgreementAcceptance, getFeedbackSubmission } from "@/lib/airtable";
import { stripePaidAmount } from "@/lib/portal/checkout";

/**
 * One route for every document.
 *
 * The slug comes from the client's own data rather than the filesystem, which
 * is what lets invoices and reports recur (invoice-001, report-2026-10) without
 * a route per instance.
 */
export default async function DocPage({
  params,
  searchParams,
}: {
  params: { client: string; doc: string };
  searchParams: { payment?: string };
}) {
  const client = getClient(params.client);
  if (!client) notFound();

  const doc = getDoc(client, params.doc);
  if (!doc) notFound();

  return (
    // The app shell (../layout.tsx) supplies the chrome and <main>.
    <div className="py-2 print:py-0 sm:py-4">{await renderDoc(client, doc, searchParams.payment)}</div>
  );
}

/**
 * What is signed, submitted or paid is read from Airtable and Stripe rather than
 * the client file, so those three look it up first.
 */
async function renderDoc(client: Client, doc: DocRecord, payment?: string) {
  const payload = doc.payload;
  switch (payload.type) {
    case "agreement":
      return <Agreement client={client} doc={doc} payload={payload} acceptance={await getAgreementAcceptance(client.slug, doc.slug)} />;
    case "welcome":
      return <Welcome client={client} payload={payload} />;
    case "invoice":
      return <Invoice client={client} doc={doc} payload={payload} payment={payment} paidOnline={await stripePaidAmount(client, payload)} />;
    case "brief":
      return <Brief client={client} payload={payload} />;
    case "delivery":
      return <Delivery client={client} payload={payload} />;
    case "report":
      return <Report client={client} payload={payload} />;
    case "payment":
      return <PaymentDetails client={client} payload={payload} />;
    case "thank-you":
      return <ThankYou client={client} payload={payload} />;
    case "feedback":
      return <Feedback client={client} doc={doc} payload={payload} submission={await getFeedbackSubmission(client.slug, doc.slug)} />;
    case "packages":
      return <Packages client={client} payload={payload} />;
    default: {
      // Exhaustiveness check: a new DocPayload variant fails to compile here
      // rather than rendering a blank page in front of a client.
      const unhandled: never = payload;
      throw new Error(`Unhandled document type: ${JSON.stringify(unhandled)}`);
    }
  }
}
