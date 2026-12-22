import { notFound } from "next/navigation";
import { getClient } from "@/content/clients";
import { ReportAttackForm } from "@/components/portal/ReportAttackForm";
import { Thread } from "@/components/portal/Thread";
import { night } from "@/components/portal/night";
import { ATTACK_KINDS, MAX_WHAT, NOT_SURE, emergencyPhone, isAttackTopic, reachUs } from "@/lib/portal/attack-report";
import { getDashboard } from "@/lib/portal/dashboard";
import { getMessages } from "@/lib/portal/message-data";
import { threadsByTopic } from "@/lib/portal/messages";
import { productLabel } from "@/lib/portal/product-colors";

/** Room for the text, the save and the receipt to each reach their own limit. */
export const maxDuration = 30;

/**
 * "I think we've been attacked." Works when the dashboard data cannot be read:
 * the product list is a help, not a condition.
 *
 * An attack that no public list knows about, and a break-in at the client's
 * own company, reach us only if the client says so. The same goes for the
 * reporting clock, which can run from the moment they knew.
 */
export default async function ReportAttackPage({ params }: { params: { client: string } }) {
  const client = getClient(params.client);
  if (!client) notFound();
  const [result, messages] = await Promise.all([getDashboard(client.slug), getMessages(client.slug)]);
  const phone = emergencyPhone();
  const products = result.ok ? [...new Set(result.data.products.map(productLabel))] : [];
  const earlier = [...threadsByTopic(messages).values()]
    .filter((t) => isAttackTopic(t.topic))
    .sort((a, b) => b.topic.localeCompare(a.topic));

  return (
    <div className="mx-auto max-w-[52rem]">
      <header className="mb-7">
        <h1 className={night.h1}>Report an attack</h1>
        <p className="mt-3 max-w-xl text-[0.86rem] leading-relaxed text-night-dim">
          Think your product, or your company, has been attacked? Tell us now, even if you are not sure. We text the
          person on call straight away. If a report to ENISA is needed, the first one is due within 24 hours of when
          you became aware, so we start with a phone call and then draft it.
        </p>
        {phone && (
          <p className="mt-2 text-[0.86rem] text-night-dim">
            Rather talk now? Phone{" "}
            <a href={`tel:${phone.replace(/[^+\d]/g, "")}`} className="text-night-text underline underline-offset-4">
              {phone}
            </a>
          </p>
        )}
      </header>

      <ReportAttackForm
        slug={client.slug}
        products={products}
        kinds={Object.entries(ATTACK_KINDS)}
        name={client.business.contact.name}
        notSure={NOT_SURE}
        max={MAX_WHAT}
        reach={reachUs(phone)}
      />

      <section className="mt-6 px-1 text-[0.84rem] leading-relaxed text-night-dim" aria-labelledby="meanwhile">
        <h2 id="meanwhile" className={night.h2}>
          While you wait
        </h2>
        <ul className="mt-2 list-disc space-y-1 pl-5">
          <li>Keep logs, screenshots and the affected unit as they are. Don&apos;t wipe or update it yet.</li>
          <li>Write down who noticed what, and when.</li>
          <li>Don&apos;t send passwords, keys or customers&apos; personal data here.</li>
        </ul>
      </section>

      {earlier.map((t) => (
        <section key={t.topic} id={t.topic} className={`${night.panel} mt-6 scroll-mt-24 px-5 py-5 sm:px-6`}>
          <Thread slug={client.slug} topic={t.topic} thread={t} allowRecheck={false} title="Your report" hint={`Messages here do not text anyone. If it is urgent, ${reachUs(phone)}.`} />
        </section>
      ))}
    </div>
  );
}
