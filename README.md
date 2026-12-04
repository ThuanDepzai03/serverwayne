# License Server

TypeScript API routes for Vercel with Supabase PostgreSQL storage. All database access uses the Supabase service-role key from server environment variables; never place it or any signing/admin secret in a client app.

## Setup

1. Install dependencies with `npm install`.
<<<<<<< HEAD
2. Copy `.env.example` to `.env.local` and set the server-side values. Set `LICENSE_SIGNING_PRIVATE_KEY` to an Ed25519 PKCS#8 private key and generate `ADMIN_SECRET` with a cryptographically secure random generator; do not commit actual values.
3. Apply the migrations in order: `20261205000000_create_licenses.sql`, `20261205010000_license_management.sql`, then `20261205020000_rebuild_license_rpcs.sql`.
=======
2. Copy `.env.example` to `.env.local` and set the server-side values. Generate `LICENSE_SIGNING_SECRET` and `ADMIN_SECRET` with a cryptographically secure random generator; do not commit actual values.
3. Apply the migrations in order: `20261205000000_create_licenses.sql`, then `20261205010000_license_management.sql`.
>>>>>>> 8888fd3ccdf46cd4f308804c2772be1cad711d85
4. Configure the same variables in Vercel Project Settings before deploying. This project has not been deployed.

Run the admin UI locally with `npm run dev`. The Vite page uses the same-origin `/api/admin/*` routes; use Vercel's local function runtime with the environment configured to exercise the API end to end. Build the static UI with `npm run build`.

`SUPABASE_SERVICE_ROLE_KEY` must only be configured in server environments. RLS is enabled, and there are no client-facing policies. The migrations grant RPC execution and table access only to `service_role`; admin database operations run through server-side handlers.

## Endpoints

`POST /api/activate`

```json
{"key":"license-key","hwid":"device-identifier"}
```

<<<<<<< HEAD
First activation binds the key to one HWID. Timed plan expiry is set once, using PostgreSQL time, and is not extended by subsequent activation or validation. Lifetime licenses have `expires_at: null` and `lifetime: true`. Successful responses include `key`, `hwid`, `plan`, `expires_at`, `signed_payload`, and an Ed25519 `signature`. The exact signed bytes are UTF-8 of compact `JSON.stringify([key, hwid, plan, expires_at])`, with no trailing newline. The signature is standard Base64 of the 64-byte Ed25519 signature. Keep the PKCS#8 private key server-side; clients verify with the corresponding public key.
=======
First activation binds the key to one HWID. Timed plan expiry is set once, using PostgreSQL time, and is not extended by subsequent activation or validation. Lifetime licenses have `expires_at: null` and `lifetime: true`. Successful responses include an HMAC-SHA256 `signature` over the JSON tuple `[key, hwid, plan, expires_at]`; clients should verify it with the secret kept in a trusted verification service, not embed that secret in a distributed client.
>>>>>>> 8888fd3ccdf46cd4f308804c2772be1cad711d85

`POST /api/validate` accepts the same body. It checks revocation, HWID, and expiry; successful validation updates `last_seen_at` but never changes expiry.

`POST /api/admin/create-key` accepts `{ "plan": "trial", "duration_hours": 24 }` or `{ "plan": "lifetime" }`. Authenticate with `Authorization: Bearer <ADMIN_SECRET>`. Trial duration must be a positive integer; lifetime duration is stored as zero.

The admin UI signs in through `POST /api/admin/login` with `{ "secret": "..." }`. A successful login exchanges the secret for an eight-hour HMAC-signed `HttpOnly`, `SameSite=Strict` cookie; the browser does not persist the secret or send it again when creating keys. `GET /api/admin/session` checks that cookie, and `POST /api/admin/logout` clears it. The create-key route accepts either this session cookie or the existing Bearer authentication. Admin login is limited to five attempts per 15 minutes per forwarded IP when Upstash is configured.

## License management

The management console uses the same server-only session or Bearer authentication:

- `GET /api/admin/licenses` lists licenses with derived status and database-calculated `remaining_seconds`.
- `POST /api/admin/licenses` creates `trial`, `hour`, `day`, `week`, `month`, or `lifetime` licenses. Timed plans accept `duration_hours`.
- `PATCH /api/admin/licenses/:key` updates plan, duration, expiry, HWID, and revoked state.
- `POST /api/admin/licenses/:key/extend` accepts `{ "hours": 72, "base": "now" }` or `{ "hours": 72, "base": "expiry" }`.
- `POST /api/admin/licenses/:key/lifetime` sets lifetime while preserving HWID and activation timestamps.
- `POST /api/admin/licenses/:key/revoke` revokes the key; validation rejects it on its next request.
- `POST /api/admin/licenses/:key/reset-hwid` clears the binding without resetting trial activation or expiry.
- `GET /api/admin/licenses/:key/history` returns the license audit history.

Timed plans begin on first activation. Extending an unactivated license adds to its duration but leaves expiry unset. Every create, first activation, edit, extension, lifetime conversion, revoke, and HWID reset writes an audit row in the same PostgreSQL transaction as the change. RLS is enabled for both tables; direct access is revoked from `anon` and `authenticated`, and only the server-side `service_role` can call the management RPCs. The browser countdown starts from the database-provided remaining-time snapshot and uses a monotonic timer locally.

Unknown, revoked, expired, and wrong-HWID licenses return `{ "valid": false }`. Invalid requests return HTTP 400; unauthorized admin requests return HTTP 401. Internal errors are deliberately generic.

## Rate limiting

Activation uses an Upstash sliding-window limit of 10 requests per minute per forwarded IP when both `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` are configured. Configure both for production; without them the endpoint remains functional but this distributed rate limit is disabled. Upstash values are server-only secrets.

## Verification

Run `npm test`, `npm run lint`, `npm run typecheck`, and `npm run build`.