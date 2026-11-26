# Panel

Panel is a manga discovery, reading, and creator-publishing app prepared for a zero-cost Cloudflare deployment. The browser app is React and TypeScript; a Cloudflare Worker provides the API, D1 stores accounts and catalog data, and R2 stores uploaded chapter images. No paid service or hosting account is needed for local development.

## Run locally

Requirements: Node.js 22.12 or newer and npm.

```powershell
npm install
npm run dev
```

Open the local URL printed by Vite (normally `http://127.0.0.1:5173`). Wrangler runs local D1 and R2 emulators; no Cloudflare login is used. Local data is kept under `.wrangler/state` and ignored by Git.

Useful commands:

```powershell
npm run typecheck
npm run build
npm run preview
npm run db:migrate:local
```

Schema and sample stories are versioned in `migrations`. Sample stories are original text/storyboard previews, not scans of published manga.

## Deploy later on Cloudflare Free

Deployment is not run automatically and no account or resources have been created.

**Pre-deployment gate:** Signup and login currently use PBKDF2-SHA256 with 600,000 iterations. Local Wrangler requests returned successfully with the 10 ms CPU limit configured, but the emulator does not report Cloudflare CPU time; observed request wall times were about 0.8–1.6 seconds and are not a CPU measurement. Cloudflare Free allows 10 ms CPU per request. Before making the site public, use [Cloudflare's CPU profiling tools](https://developers.cloudflare.com/workers/observability/dev-tools/cpu-usage/) to profile signup and login and confirm they stay within that limit. If they do not, move authentication to a suitable free hosted identity service or choose a runtime with enough CPU; do not lower password-hash iterations just to fit the limit.

1. Create a Cloudflare account and sign in locally with `npx wrangler login`.
2. Run `npm run deploy` once. The Wrangler configuration uses Cloudflare's resource auto-provisioning for the D1 database and R2 bucket.
3. Run `npm run db:migrate:remote` to apply the schema and sample-story migrations to D1.
4. Run `npm run deploy` again and check the URL printed by Wrangler.

The first deployment provisions resources before the schema migration is applied; don't share the app URL until the migration and second deployment are complete. The default Worker URL does not require buying a domain.

Cloudflare currently documents these Free allowances (checked 2026-11-26):

- Workers: 100,000 requests per day; 10 ms CPU per request.
- D1: 5 GB storage, 5 million rows read per day, and 100,000 rows written per day.
- R2 Standard: 10 GB-month storage, 1 million Class A operations, and 10 million Class B operations per month; Internet egress is free.

See the current [Workers pricing and limits](https://developers.cloudflare.com/workers/platform/pricing/), [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/), and [R2 pricing](https://developers.cloudflare.com/r2/pricing/) before deployment. Free allowances can change and are shared with other resources in the same account. Usage above free R2 allowances may be billed; Workers or D1 limits can instead reject requests. The app caps uploads at 5 MB per image, 200 uploads per UTC day, and 8,000,000,000 bytes total for this app, but those caps cannot account for other projects using the same Cloudflare account. Keep an eye on usage and do not enable paid features if you cannot cover overages.

## Product scope

- Searchable catalog, genres, series pages, and recommendations
- Chapter reader with page controls and saved reading progress
- Reader and creator accounts, personal libraries, and creator publishing
- JPEG, PNG, and WebP uploads stored in the R2 binding
- Password hashes and server-side session cookies

Payments are intentionally not included. Before inviting the public, add account recovery and verification, abuse and moderation workflows, and operational monitoring/backups. Publish only content you own or have permission to distribute.
