# License Server

TypeScript API routes for Vercel with Supabase PostgreSQL storage. All database access uses the Supabase service-role key from server environment variables; never place it or any signing/admin secret in a client app.

## Setup

1. Install dependencies with `npm install`.
2. Copy `.env.example` to `.env.local` and configure the values. Set `LICENSE_SIGNING_PRIVATE_KEY`, `ADMIN_SECRET`, and `HWID_HASH_SECRET` to cryptographically secure values; do not commit actual secrets. Set the public `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` for browser auth. Configure bank name, account name, and account number before enabling orders.
3. Enable email confirmation in Supabase Auth. Add `http://localhost:3000/**` and the deployed site's `https://<your-domain>/**` to the allowed redirect URLs; set the Supabase Site URL to the deployed site, not localhost.
4. Apply the migrations in order: `20261205000000_create_licenses.sql`, `20261205010000_license_management.sql`, `20261205020000_rebuild_license_rpcs.sql`, `20261205030000_customer_portal.sql`, then `20261206000000_multi_hwid_accounts.sql`.
5. Schedule a brief API maintenance window: the migration replaces RPC argument names, so old handlers cannot call them during the migration. Run `node scripts/backfill-license-hwids.mjs` to preview the existing HWID migration. After taking a database backup and reviewing the preview, run `node scripts/backfill-license-hwids.mjs --apply`; it writes HMAC mappings, normalizes trial/share hashes, verifies mappings, then clears old raw `licenses.hwid` values. It does not print keys or HWIDs. Deploy the new handlers only after the backfill succeeds.
6. Configure the same variables in Vercel Project Settings before deploying. This project has not been deployed.

Run the public welcome page at `/`, user registration/login at `/register` and `/login`, the user dashboard at `/dashboard`, and the admin console at `/admin` locally with `npm run dev` (Vite listens on `http://localhost:3000`). Admins review bank-transfer orders at `/admin/orders`. All pages share the same origin. Use Vercel's local function runtime with the environment configured to exercise API routes end to end. Build the static UI with `npm run build`.

All `/api/*` endpoints are rewritten to a single Vercel function so the deployment stays within the Hobby plan function limit. Route implementations live under `server/api/`; the deployment entry point is `api/router.ts`.

`SUPABASE_SERVICE_ROLE_KEY`, `ADMIN_SECRET`, `LICENSE_SIGNING_PRIVATE_KEY`, and `HWID_HASH_SECRET` must only be configured in server environments. Keep `HWID_HASH_SECRET` stable: changing it invalidates existing device hashes. The Supabase anon key is public and is used only for Supabase Auth. RLS is enabled with no client-facing table policies; the service role is used only by server handlers after validating the signed-in, email-verified user.

## Endpoints

`POST /api/activate`

```json
{"key":"license-key","hwid":"device-identifier"}
```

Legacy key activation uses a server-side HMAC-SHA256 HWID mapping and honors each license's device limit. A key linked to an account must use the account routes instead. Timed plan expiry is set once, using PostgreSQL time, and is not extended by subsequent activation or validation. Lifetime licenses have `expires_at: null` and `lifetime: true`. Legacy responses keep their existing `key`/`hwid` shape for client compatibility; the signed bytes remain UTF-8 of compact `JSON.stringify([key, hwid, plan, expires_at])`, with no trailing newline. The signature is standard Base64 of the 64-byte Ed25519 signature. Keep the PKCS#8 private key server-side; clients verify with the corresponding public key.

`POST /api/validate` accepts the same body. It checks revocation, HWID, and expiry; successful validation updates `last_seen_at` but never changes expiry.

`GET /api/license/signing-public-key` returns `{ "algorithm": "Ed25519", "public_key_pem": "..." }`, derived from the server-only `LICENSE_SIGNING_PRIVATE_KEY`. The endpoint never returns the private key. Desktop clients should use the matching public key to verify signatures; pinning it in the client provides stronger protection than trusting a key fetched at runtime.

`POST /api/trial` accepts `{ "hwid": "device-identifier", "key": "" }`. A new HWID receives a random key and a three-day trial; a known HWID gets its existing license instead. HWIDs are HMACed for the one-trial registry. The API does not log raw HWIDs.

User accounts use Supabase Auth email/password signup, email confirmation, sign-in, and password recovery. Customer API routes require a valid access token for an email-confirmed account:

- `GET /api/user/dashboard` returns only that account's licenses and purchase orders. License keys are masked in account API responses; use the stable `license_id` to select a linked license.
- `POST /api/user/licenses/link` accepts `{ "key": "license-key" }` to attach an unowned key (such as one returned to the desktop client) to the account. Its response is masked.
- `POST /api/user/licenses/activate` and `POST /api/user/licenses/validate` accept `{ "license_id": "uuid", "hwid": "device-identifier" }`. The signed response includes `license_id` and `key_masked` rather than the full key; its signed bytes are UTF-8 of compact `JSON.stringify([license_id, normalized_hwid, plan, expires_at])`, with no trailing newline. The server verifies account ownership and stores only an HMAC-SHA256 hash of the normalized HWID.
- Each license supports multiple device mappings. `max_hwid_count` defaults to `-1` (unlimited); set a nonnegative value in the admin editor to enforce a limit.
- `POST /api/user/orders` accepts `{ "plan_code": "day|month|three_months|lifetime" }`. Prices are assigned server-side (5,000 / 60,000 / 120,000 / 250,000 VND). Orders remain pending until an admin confirms the transfer.
- `POST /api/share/create` accepts `{ "license_id": "uuid" }`. It returns a share URL that expires in 24 hours and allows at most 10 claims.
- `GET /api/share/:code` returns public, non-owner link status.
- `POST /api/share/reward` accepts `{ "code": "...", "license_id": "uuid" }`. It only extends an owned, active trial; the claim is transactional, unique by link/account/license/HWID hash, and total bonus is capped at 30 days.

Configure `PAYMENT_BANK_NAME`, `PAYMENT_ACCOUNT_NAME`, and `PAYMENT_ACCOUNT_NUMBER` to enable bank-transfer order creation. Without these values, the API returns `payment_not_configured` and creates no order. The admin order console uses the existing admin session:

- `GET /api/admin/orders` lists orders.
- `POST /api/admin/orders/:id` with `{ "action": "approve" }` creates and attaches the license; `{ "action": "reject" }` rejects the pending order.

`POST /api/admin/create-key` accepts `{ "plan": "trial", "duration_hours": 24 }` or `{ "plan": "lifetime" }`. Authenticate with `Authorization: Bearer <ADMIN_SECRET>`. Trial duration must be a positive integer; lifetime duration is stored as zero.

The admin UI signs in through `POST /api/admin/login` with `{ "secret": "..." }`. A successful login exchanges the secret for an eight-hour HMAC-signed `HttpOnly`, `SameSite=Strict` cookie; the browser does not persist the secret or send it again when creating keys. `GET /api/admin/session` checks that cookie, and `POST /api/admin/logout` clears it. The create-key route accepts either this session cookie or the existing Bearer authentication. Admin login is limited to five attempts per 15 minutes per forwarded IP when Upstash is configured.

## License management

The management console uses the same server-only session or Bearer authentication:

- `GET /api/admin/licenses` lists licenses with derived status and database-calculated `remaining_seconds`.
- `POST /api/admin/licenses` creates `trial`, `hour`, `day`, `week`, `month`, or `lifetime` licenses. Timed plans accept `duration_hours`.
- `PATCH /api/admin/licenses/:key` updates plan, duration, expiry, `max_hwid_count`, and revoked state.
- `POST /api/admin/licenses/:key/extend` accepts `{ "hours": 72, "base": "now" }` or `{ "hours": 72, "base": "expiry" }`.
- `POST /api/admin/licenses/:key/lifetime` sets lifetime while preserving device mappings and activation timestamps.
- `POST /api/admin/licenses/:key/revoke` revokes the key; validation rejects it on its next request.
- `POST /api/admin/licenses/:key/reset-hwid` clears all device mappings without resetting trial activation or expiry.
- `GET /api/admin/licenses/:key/history` returns the license audit history.

Timed plans begin on first activation. Extending an unactivated license adds to its duration but leaves expiry unset. Every create, first activation, edit, extension, lifetime conversion, revoke, and device reset writes an audit row in the same PostgreSQL transaction as the change. Raw HWIDs are not returned by admin inventory; it reports per-license device counts. RLS is enabled for both tables; direct access is revoked from `anon` and `authenticated`, and only the server-side `service_role` can call the management RPCs. The browser countdown starts from the database-provided remaining-time snapshot and uses a monotonic timer locally.

Unknown, revoked, expired, and wrong-HWID licenses return `{ "valid": false }`. Invalid requests return HTTP 400; unauthorized admin requests return HTTP 401. Internal errors are deliberately generic.

## Rate limiting

Activation uses an Upstash sliding-window limit of 10 requests per minute per forwarded IP when both `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` are configured. Configure both for production; without them the endpoint remains functional but this distributed rate limit is disabled. Upstash values are server-only secrets.

Trial requests use a distributed limit of five requests per minute per IP and HWID hash. Customer order/share actions use eight requests per minute per IP. These distributed limits require the same Upstash configuration.

## Verification

Run `npm test`, `npm run lint`, `npm run typecheck`, and `npm run build`.