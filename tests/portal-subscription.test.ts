import { beforeEach, describe, expect, it, vi } from "vitest";

import { documents } from "@/config/documents";
import { BILLING_INTERVALS, PLANS, periodPrice } from "@/config/plans";
import type { Client } from "@/content/clients/types";
import { getBilling, overdueDates } from "@/lib/portal/subscription";

describe("plans", () => {
  it("price each plan from the package menu", () => {
    for (const plan of Object.values(PLANS)) {
      const tier = documents.packageTiers.find((t) => t.name === plan.tier);
      expect(tier, plan.tier).toBeDefined();
      expect(tier!.price).toBe(plan.monthly);
    }
  });

  it("charge the same monthly price whether billed monthly or quarterly", () => {
    expect(periodPrice("founding-core", "monthly")).toBe(75000);
    expect(periodPrice("founding-core", "quarterly")).toBe(225000);
    expect(periodPrice("founding-assured", "monthly")).toBe(140000);
    expect(periodPrice("founding-assured", "quarterly")).toBe(420000);
    expect(BILLING_INTERVALS.quarterly.months).toBe(3);
  });
});

describe("overdue rule (Services Agreement 4.3, 4.5)", () => {
  it("is due 14 days after the invoice, warns 7 days before the pause, and pauses 14 days after due", () => {
    const d = overdueDates("2027-01-04T00:00:00.000Z");
    expect(d.dueAt.slice(0, 10)).toBe("2027-01-18");
    expect(d.warnAt.slice(0, 10)).toBe("2027-01-25");
    expect(d.pauseAt.slice(0, 10)).toBe("2027-02-01");
  });
});

describe("getBilling", () => {
  let n = 0;
  // A new slug each time, so the short in-memory cache never carries over.
  const newClient = () =>
    ({ slug: `acme-${++n}`, currency: "EUR", subscription: { plan: "founding-core", startsOn: "2027-01-04" } }) as unknown as Client;
  const issued = Date.parse("2027-01-04T00:00:00Z") / 1000;

  function stripeHas(client: Client, status: string, invoiceStatus: string) {
    const replies: [RegExp, unknown][] = [
      [/checkout\/sessions/, { data: [{ id: "cs_1", mode: "subscription", subscription: "sub_1", metadata: { fenwright_client: client.slug } }] }],
      [/subscriptions\/sub_1/, { id: "sub_1", status, customer: "cus_1" }],
      [/invoices/, { data: [{ number: "F-1", amount_due: 75000, status: invoiceStatus, created: issued }] }],
      [/customers\/cus_1/, { balance: 0 }],
    ];
    vi.stubGlobal("fetch", async (url: string) => ({ ok: true, status: 200, json: async () => replies.find(([re]) => re.test(url))![1] }));
  }

  beforeEach(() => {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_dummy_do_not_use");
  });

  it("does not call a direct debit that is still being collected a failed payment", async () => {
    const client = newClient();
    stripeHas(client, "active", "open");
    const b = await getBilling(client, new Date("2027-01-08T12:00:00Z"));
    expect(b.state).toBe("active");
    expect(b).toMatchObject({ overdue: { paused: false } }); // the pause clock still runs
  });

  it("is past due once the charge fails, or once an open invoice passes its due date", async () => {
    let client = newClient();
    stripeHas(client, "past_due", "open");
    expect((await getBilling(client, new Date("2027-01-08T12:00:00Z"))).state).toBe("past-due");

    client = newClient();
    stripeHas(client, "active", "open");
    expect((await getBilling(client, new Date("2027-01-19T12:00:00Z"))).state).toBe("past-due");
  });

  it("is active with nothing overdue once paid", async () => {
    const client = newClient();
    stripeHas(client, "active", "paid");
    expect(await getBilling(client, new Date("2027-01-19T12:00:00Z"))).toMatchObject({ state: "active", overdue: null });
  });
});
