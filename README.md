# Fenwright site

The website and client portal for Fenwright, CRA vulnerability response for makers
of connected products.

- **Public site** (`/`): one page, plus `/guides`, `/security`, `/privacy`, `/unsubscribe`.
- **Client portal** (`/portal/<slug>`): passcode-gated dashboard, findings, report
  drafts, documents, billing and firmware upload for each client.
- **Firmware upload** (`/upload/<token>`): the same upload for a prospect without a portal.

The vulnerability data comes from the separate `fenwright-watch` pipeline.

## Getting started

```bash
npm install
cp .env.example .env.local
npm run dev
```

Everything starts without keys; each feature stays off until its keys are set
([`.env.example`](.env.example) says which). To see the portal dashboard with sample
data, set `PORTAL_DASHBOARD_FIXTURE=1` and `PORTAL_COOKIE_SECRET`.

Before pushing: `npm test`, `npm run typecheck`, `npm run lint`.

## Where things live

| | |
|---|---|
| `config/site.ts` | All public-site copy. Change wording here, not in components. |
| `config/documents.ts`, `config/plans.ts` | Contract text, packages and prices. |
| `content/clients/` | One file per portal client. Start with its [README](content/clients/README.md). |
| `lib/portal/` | Portal logic: sessions, dashboard data, Stripe, messages. |
| `lib/intake/` | Encrypted uploads to Cloudflare R2. |
| `lib/airtable.ts` | Client records (signatures, messages, uploads, outgoing email). |
| `db/portal/` | The Neon table the pipeline writes and the dashboard reads. |

## Scripts

| | |
|---|---|
| `npm run portal:passcode -- "<Business>"` | Slug, passcode and hash for a new client |
| `npm run intake:link -- <prospect-slug> [days]` | Upload link for a prospect |
| `npm run stripe:invoice -- <slug> sprint` | One-off Stripe invoice |
| `npm run airtable:check` | Compare the Airtable tables with what the code writes |

## API routes

- `POST /api/intake/sign`, `/api/intake/complete`: the two halves of an upload.
- `POST /api/unsubscribe`: adds an address to the outreach suppression list.
- `GET /api/billing/status`: who is paused for non-payment, for `fenwright-watch`.
- `GET /api/cron/billing-notices`: daily overdue notices (Vercel cron, `vercel.json`).

## Deploying

Vercel builds and publishes every push to `main` of `Ammaritoz/Fenwright.site`.
