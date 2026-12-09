# License Server

TypeScript API routes for Vercel with Supabase PostgreSQL storage. All database access uses the Supabase service-role key from server environment variables; never place it or any signing/admin secret in a client app.

## Setup

1. Install dependencies with `npm install`.
2. Copy `.env.example` to `.env.local` and configure the values. Set `LICENSE_SIGNING_PRIVATE_KEY`, `ADMIN_SECRET`, and `HWID_HASH_SECRET` to cryptographically secure values; do not commit actual secrets. Set the public `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` for browser auth. Configure bank name, account name, and account number before enabling orders.
3. Enable email confirmation in Supabase Auth. Add `http://localhost:3000/**` and the deployed site's `https://<your-domain>/**` to the allowed redirect URLs; set the Supabase Site URL to the deployed site, not localhost. Set `VITE_AUTH_REDIRECT_URL` to the deployed site's origin in the build environment to make verification and password-reset emails return there even when requested from localhost. Leave it unset only when intentionally testing locally; then keep `npm run dev` running and request a fresh email. Supabase links expire and can only be used once.
4. Apply every migration in timestamped filename order, including `20261208000000_dll_library.sql`, `20261208020000_game_catalog.sql`, `20261208030000_fps_app.sql`, `20261208050000_fps_executable_mime_types.sql`, `20261208080000_license_editions_and_minutes.sql`, and `20261209000000_universal_one_hour_license.sql`. These migrations create the private DLL and FPS app storage buckets and the admin/client RPCs required by their APIs; the game migration adds the server-managed game catalogue and process names. Do not deploy the matching UI/API until the migrations are applied.
5. Schedule a brief API maintenance window while applying the multi-HWID migrations and backfill because the RPC signatures and stored HWID data change. Run `node scripts/backfill-license-hwids.mjs` to preview the HWID migration. After taking a database backup and reviewing the preview, run `node scripts/backfill-license-hwids.mjs --apply`; it writes HMAC mappings, normalizes trial/share hashes, verifies mappings, then clears old raw `licenses.hwid` values. It does not print keys or HWIDs. Deploy the new handlers only after the backfill and migrations succeed.
6. Configure the same variables in Vercel Project Settings before deploying. This project has not been deployed.

Run the public welcome page at `/`, user registration/login at `/register` and `/login`, the user dashboard at `/dashboard`, and the admin console at `/admin` locally with `npm run dev` (Vite listens on `http://localhost:3000`). Admins review bank-transfer orders at `/admin/orders`. All pages share the same origin. Use Vercel's local function runtime with the environment configured to exercise API routes end to end. Build the static UI with `npm run build`.

All `/api/*` endpoints are rewritten to a single Vercel function so the deployment stays within the Hobby plan function limit. Route implementations live under `server/api/`; the deployment entry point is `api/router.ts`.

`SUPABASE_SERVICE_ROLE_KEY`, `ADMIN_SECRET`, `LICENSE_SIGNING_PRIVATE_KEY`, and `HWID_HASH_SECRET` must only be configured in server environments. Keep `HWID_HASH_SECRET` stable: changing it invalidates existing device hashes. The Supabase anon key is public and is used only for Supabase Auth. RLS is enabled with no client-facing table policies; the service role is used only by server handlers after validating the signed-in, email-verified user.

## Endpoints

### FPS counter release

The desktop client calls `POST /api/fps/latest` with an account `license_id` and `client_protocol: 2`, or a legacy `key`, plus the machine `hwid`. The endpoint validates the license and device before returning release metadata and a short-lived download URL. The client checks this endpoint when opening the FPS Counter view and installs a newer release automatically; launching the FPS executable remains a separate action.

`POST /api/activate`

```json
{"key":"license-key","hwid":"device-identifier","client_protocol":2}
```

Legacy key activation uses a server-side HMAC-SHA256 HWID mapping and honors each license's device limit. A key linked to an account must use the account routes instead. New desktop clients must send `client_protocol: 2`; an omitted or unsupported protocol is treated as version 1. Timed plan expiry is set once, using PostgreSQL time, and is not extended by subsequent activation or validation. Lifetime licenses have `expires_at: null` and `lifetime: true`. Legacy responses keep their existing `key`/`hwid` shape for client compatibility; the signed bytes remain UTF-8 of compact `JSON.stringify([key, hwid, plan, expires_at])`, with no trailing newline. The signature is standard Base64 of the 64-byte Ed25519 signature. Keep the PKCS#8 private key server-side; clients verify with the corresponding public key.

`POST /api/validate` accepts the same body. It checks revocation, HWID, and expiry; successful validation updates `last_seen_at` but never changes expiry, except for eligible Lifetime licenses in the cutover below.

### Existing Lifetime license cutover

`20261206030000_lifetime_client_cutover.sql` snapshots licenses whose plan is `lifetime` when the migration runs. Those licenses become one-year licenses starting at the first successful validation from protocol 2, using server time. Until then, they remain Lifetime. Protocol-1 clients receive HTTP 426 (`client_update_required`) for a license in this campaign. Lifetime licenses created after the migration are not included. Admin edits or explicitly restoring Lifetime status exempt that license from the campaign. Apply the migration before deploying the updated API and client; back up the database and review the migration before production use.

`GET /api/license/signing-public-key` returns `{ "algorithm": "Ed25519", "public_key_pem": "..." }`, derived from the server-only `LICENSE_SIGNING_PRIVATE_KEY`. The endpoint never returns the private key. Desktop clients should use the matching public key to verify signatures; pinning it in the client provides stronger protection than trusting a key fetched at runtime.

`POST /api/trial` accepts `{ "hwid": "device-identifier", "key": "" }`. A new HWID receives a random key and a three-day trial; a known HWID gets its existing license instead. HWIDs are HMACed for the one-trial registry. The API does not log raw HWIDs.

User accounts use Supabase Auth email/password signup, email confirmation, sign-in, and password recovery. Customer API routes require a valid access token for an email-confirmed account:

- `GET /api/user/dashboard` returns only that account's licenses and purchase orders. License keys are masked in account API responses; use the stable `license_id` to select a linked license.
- `POST /api/user/licenses/link` accepts `{ "key": "license-key" }` to attach an unowned key (such as one returned to the desktop client) to the account. Its response is masked.
- The user dashboard's **Activate key** action links the key to the signed-in account, creates a five-minute desktop code, and opens Wayne. The timed license starts only when Wayne successfully exchanges that code.
- `POST /api/user/licenses/activate` and `POST /api/user/licenses/validate` accept `{ "license_id": "uuid", "hwid": "device-identifier" }`. The signed response includes `license_id` and `key_masked` rather than the full key; its signed bytes are UTF-8 of compact `JSON.stringify([license_id, normalized_hwid, plan, expires_at])`, with no trailing newline. The server verifies account ownership and stores only an HMAC-SHA256 hash of the normalized HWID.
- `POST /api/user/licenses/desktop-code` requires a Supabase bearer token and `{ "license_id": "uuid" }`. It creates a one-time code valid for five minutes for an owned, non-revoked license that is unactivated or currently active. The first successful desktop exchange starts a timed license.
- `POST /api/user/licenses/desktop-exchange` is public and accepts `{ "code": "ONE_TIME_CODE", "hwid": "device-identifier" }`. It atomically consumes the code, adds a device mapping subject to `max_hwid_count`, and returns the same masked Ed25519-signed license response used by account activation. The client must verify this response before starting.
- `POST /api/user/licenses/desktop-validate` accepts `{ "license_id": "uuid", "hwid": "device-identifier" }` without account login. It checks that this HWID is already mapped to an active, non-revoked account license, updates last-seen timestamps, and returns a signed response. It never creates a license or adds a device mapping.
- The dashboard exposes `WAYNE_DOWNLOAD_URL` (defaults to `/downloads/wayne.exe`) to authenticated users and launches the Windows client with `wayne://activate?code=<one-time-code>`. Configure both `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`; desktop code creation, exchange, and validation fail closed if rate limiting is not configured.
- Wayne displays the exact HWID it sends under **Misc → General → Device ID**, where it can be copied.
- The Windows client must register the `wayne` URI scheme, parse the one-time `code`, POST it with the local HWID to `/api/user/licenses/desktop-exchange`, verify `signed_payload`/`signature` against the pinned Ed25519 public key, and only then resume/start the tool. The URI never contains Supabase tokens or license keys.
- Each license supports multiple device mappings. `max_hwid_count` defaults to `-1` (unlimited); set a nonnegative value in the admin editor to enforce a limit.
- `POST /api/user/orders` accepts `{ "plan_code": "day|month|three_months|lifetime|internal_day|internal_month|internal_three_months|internal_lifetime|universal_hour" }`. Prices are assigned server-side; the `universal_hour` plan is 5,000 VND and creates one key with both External and Internal access for one hour from first activation. Orders remain pending until an admin confirms the transfer.
- `POST /api/share/create` accepts `{ "license_id": "uuid" }`. It returns a share URL that expires in 24 hours and allows at most 10 claims.
- `GET /api/share/:code` returns public, non-owner link status.
- `POST /api/share/reward` accepts `{ "code": "...", "license_id": "uuid" }`. It only extends an owned, active trial; the claim is transactional, unique by link/account/license/HWID hash, and total bonus is capped at 30 days.

Configure `PAYMENT_BANK_NAME`, `PAYMENT_ACCOUNT_NAME`, and `PAYMENT_ACCOUNT_NUMBER` to include bank-transfer details in order responses. If these values are absent, order creation still records a pending request for the admin; the customer dashboard directs the user to contact admin through `https://t.me/+enKquWNQbLI1ZDE1` and share the order reference. The admin order console uses the existing admin session:

- `GET /api/admin/orders` lists orders.
- `POST /api/admin/orders/:id` with `{ "action": "approve" }` creates and attaches the license; `{ "action": "reject" }` rejects the pending order.

`POST /api/admin/create-key` accepts `{ "plan": "trial", "duration_hours": 24 }` or `{ "plan": "lifetime" }`. Authenticate with `Authorization: Bearer <ADMIN_SECRET>`. Trial duration must be a positive integer; lifetime duration is stored as zero.

The admin UI signs in through `POST /api/admin/login` with `{ "secret": "..." }`. A successful login exchanges the secret for an eight-hour HMAC-signed `HttpOnly`, `SameSite=Strict` cookie; the browser does not persist the secret or send it again when creating keys. `GET /api/admin/session` checks that cookie, and `POST /api/admin/logout` clears it. The create-key route accepts either this session cookie or the existing Bearer authentication. Admin login is limited to five attempts per 15 minutes per forwarded IP when Upstash is configured.

## License management

The management console uses the same server-only session or Bearer authentication:

- `GET /api/admin/licenses` lists licenses with derived status and database-calculated `remaining_seconds`.
- `GET /api/admin/devices` lists active license-to-device bindings, including the key, owning account, stable 16-character HWID fingerprint, and the raw HWID when it has been captured by a newer Wayne client.
- `POST /api/admin/licenses` creates `trial`, `hour`, `day`, `week`, `month`, or `lifetime` licenses for the `external` or `internal` edition. Timed plans accept `duration_minutes`; Internal is the Extreme edition and grants access to the DLL library.
- `PATCH /api/admin/licenses/:key` updates plan, duration, expiry, `max_hwid_count`, and revoked state.
- `POST /api/admin/licenses/:key/extend` accepts `{ "hours": 72, "base": "now" }` or `{ "hours": 72, "base": "expiry" }`.
- `POST /api/admin/licenses/:key/lifetime` sets lifetime while preserving device mappings and activation timestamps.
- `POST /api/admin/licenses/:key/revoke` revokes the key; validation rejects it on its next request.
- `POST /api/admin/licenses/:key/reset-hwid` clears all device mappings without resetting trial activation or expiry.
- `GET /api/admin/licenses/:key/history` returns the license audit history.

Timed plans begin on first activation. Extending an unactivated license adds to its duration but leaves expiry unset. The admin device count is registered HWID bindings / maximum allowed bindings; `Unlimited` means there is no configured cap, not that those devices are currently online. The device inventory shows active license bindings and last-seen timestamps; one HWID may appear against multiple keys. Every create, first activation, edit, extension, lifetime conversion, revoke, and device reset writes an audit row in the same PostgreSQL transaction as the change. Raw HWIDs are encrypted at rest using a key derived from the stable, server-only `HWID_HASH_SECRET` and returned only by the authenticated admin device inventory; existing hash-only bindings cannot be reversed and show no raw value until Wayne validates them again. RLS is enabled for the device tables; direct access is revoked from `anon` and `authenticated`, and only the server-side `service_role` can call the management RPCs. The browser countdown starts from the database-provided remaining-time snapshot and uses a monotonic timer locally. License and account dates are displayed in the browser's local timezone; tournament dates are displayed in `Asia/Ho_Chi_Minh`.

Unknown, revoked, expired, and wrong-HWID licenses return `{ "valid": false }`. Invalid requests return HTTP 400; unauthorized admin requests return HTTP 401. Internal errors are deliberately generic.

## Rate limiting

Activation uses an Upstash sliding-window limit of 10 requests per minute per forwarded IP when both `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` are configured. Configure both for production; without them the endpoint remains functional but this distributed rate limit is disabled. Upstash values are server-only secrets.

Trial requests use a distributed limit of five requests per minute per IP and HWID hash. Customer order/share actions use eight requests per minute per IP. These distributed limits require the same Upstash configuration.

## Verification

Run `npm test`, `npm run lint`, `npm run typecheck`, and `npm run build`.