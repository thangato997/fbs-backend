# `fbs-backend` Engineering Guardrails

Mandatory technical rules for all contributors and AI coding agents working on `fbs-backend` (`BE-01`..`BE-26`, `QA-03`, `QA-04`, `DEP-01`).

## 1. Tech Stack & Runtime Decisions
- **Runtime:** Node.js 26 LTS (`engines.node >= 26.0.0`), TypeScript (`strict: true`).
- **HTTP:** Express 4 (`^4.21`) + explicit `asyncHandler` wrapper on all async routes/middlewares.
- **Database:** MySQL 8.0 (`timezone: '+00:00'`, `utf8mb4_unicode_ci`) via Sequelize v6 (`mysql2`) + `sequelize-cli` `.cjs` migrations. **Never** use `sequelize.sync({ alter: true })` or `force: true`.
- **Cache & Lock:** Redis 7 via `ioredis`.
- **Validation & Money:** `zod` for env/boundary validation, `decimal.js` for all monetary math.
- **i18n & Logging:** `i18next` + `i18next-http-middleware` (`vi` default, `en` via `Accept-Language`), `pino` structured logging (with PII/secret redaction).
- **Testing:** `Vitest` + `@vitest/coverage-v8` + `supertest`.

## 2. Single Source of Truth (`docs/openapi.yaml`)
- **`docs/openapi.yaml` is the binding contract** for HTTP status codes, JSON envelopes (`ApiResponse<T>` / `ApiErrorResponse`), and the 18 `error.code` values — even if `docs/io-flow.md` differs (e.g., `/public/flights/reprice` uses HTTP `409` with `PRICE_CHANGED` | `OUT_OF_SEATS`; `POST /public/bookings` uses HTTP `400` for passenger/age/passport validation).
- **Do not modify `docs/` (`fbs-docs` submodule)** unless explicitly instructed.
- **CI Submodule Safety:** `.github/workflows/ci.yml` checks out with `submodules: false`. Always guard `docs/openapi.yaml` reads (such as Swagger UI mounting) with `fs.existsSync(...)` so `npm test` and server imports never crash with `ENOENT` on CI.

## 3. MySQL Types & Monetary Precision
- `mysql2` (`decimalNumbers: false`) returns `DECIMAL(15, 2)` and `BIGINT UNSIGNED` columns as `string`.
- Perform all fare, tax, surcharge, markup, `CHD`/`INF` ratio, voucher, and refund math in `decimal.js`, rounding `ROUND_HALF_UP` to integer VND.
- Always map Sequelize models through explicit DTO serializers (`toVndNumber()`, `toSafeId()` checking `Number.isSafeInteger`) so JSON responses match OpenAPI `number` / `integer` types instead of leaking `"1690000.00"` strings.
- **Functional Index Migrations:** `idx_booking_passengers_lastname` (`UPPER(last_name)`) must be created via raw SQL in migrations (with an `information_schema.STATISTICS` guard), not `queryInterface.addIndex`.

## 4. Concurrency, Transactions & State Machine
- **Transaction Isolation:** Use `READ_COMMITTED` for booking/payment transactions; keep transactions short (never call GDS, VNPay, SMTP, or S3 inside an open DB transaction).
- **Deadlock Prevention:** Sort `flightId`, `fareClassId`, and `seatInventoryId` in ascending order before locking/updating multiple rows.
- **Row-Level Locks on State Transitions:** Always lock the `bookings` row with `SELECT ... FOR UPDATE` (`lock: t.LOCK.UPDATE`) before transitioning `PENDING_PAYMENT` ↔ `PAID_PENDING_TICKET` / `EXPIRED` / `LATE_PAYMENT` so the 60s TTL cron (`BE-11`) and payment IPN (`BE-12`) cannot race. Cron batches must also use `skipLocked: true`.
- **SeatInventory Lifecycle:** `LOCKED` on `PENDING_PAYMENT`, `BOOKED` on `TICKETED`, `AVAILABLE` on `EXPIRED` / `CANCELLED` / `REFUNDED`.
- **Sequelize Optimistic Locking Trap:** `version: true` only triggers `OptimisticLockError` on `instance.save({ transaction })`, **not** on static `Model.update(...)`. For `FlightFareClass` seat decrements, use `instance.save({ transaction })` or an atomic `UPDATE ... SET seats_available = seats_available - :n, version = version + 1 WHERE id = :id AND seats_available >= :n AND version = :version` and verify `affectedRows === 1`.
- **Voucher Atomicity (`promotions`):** `promotions` has no `version` column. Always increment `used_count` atomically:
  ```sql
  UPDATE promotions
  SET used_count = used_count + 1
  WHERE id = :id AND is_active = 1 AND used_count < usage_limit
    AND start_date <= UTC_TIMESTAMP(3) AND end_date >= UTC_TIMESTAMP(3)
  ```
  Verify `affectedRows === 1` inside the booking transaction, and decrement with `GREATEST(0, used_count - 1)` on `EXPIRED`/`CANCELLED`.
- **Redis Best Practices:** Never use `KEYS *` (use `MGET` on known seat keys, `SCAN`, or Redis Hash). Always release distributed locks using an ownership-checking Lua script (`if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end`).

## 5. Security, Webhooks & Lifecycle
- **Fail-Fast Env:** Parse and validate `process.env` at startup using `zod`.
- **Timing-Safe Checks:** Use `crypto.timingSafeEqual` for HMAC signatures, OTP hashes, and reset tokens.
- **VNPay Sandbox v2.1.0 IPN:** Support `GET` query parameters with `HMAC-SHA512` (`vnp_SecureHash`, excluding `vnp_SecureHash` & `vnp_SecureHashType`, ASCII-sorted keys, `+` for spaces), verify `Number(vnp_Amount) / 100 === grandTotal`, and respond HTTP `200` with `{ RspCode, Message }`, while also supporting `POST /webhooks/payments/{gateway}` per OpenAPI.
- **PII Encryption (`NFR-03`):** `AesGcmCryptoUtil` must generate a fresh random 12-byte IV per write (`iv:authTag:ciphertext`); never reuse IVs.
- **Immutable Audit Logs:** Append to `audit_logs` inside the same transaction for all booking status transitions and financial/admin actions; never `UPDATE` or `DELETE` `audit_logs`.
- **Graceful Shutdown (`SIGTERM`/`SIGINT`):** Stop HTTP server → stop cron schedules → drain active async workers → `sequelize.close()` → `redis.quit()`.

## 6. Verification Gate
- Every PR must pass `npm run lint`, `npm run typecheck`, `npm test`, and `npm run build` with a clean `git status` (no leftover `.env` overrides or scratch test files).
