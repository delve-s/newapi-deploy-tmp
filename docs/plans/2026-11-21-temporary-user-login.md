# Temporary user login implementation plan

> Execute sequentially with the executing-plans and test-driven-development skills.

**Goal:** Let a root administrator issue a short-lived, single-use temporary password for an existing ordinary user, without changing their password or revoking existing sessions.

**Architecture:** Reuse `auth_flows` for hashed one-time grants and issuer/target binding, and `user_sessions` for a normal user session capped at 30 minutes. Only a live root browser session with operation-bound step-up proof may issue or revoke a grant. This is explicit administrator delegation, not proof of the target user's identity; existing target MFA and sensitive-operation requirements remain unchanged. Never turn the temporary password into an account password or security proof.

**Tech Stack:** Go/Gin/GORM, React/TypeScript/Bun, SQLite/MySQL/PostgreSQL.

### 1. Authentication regression tests

- Add `controller/temporary_login_test.go` using the existing security enrollment fixture.
- Assert original password/auth version/session survive, normal target identity is issued, grant replay/expiry/cross-target/disabled or promoted target/revoked issuer fail, and refresh preserves the absolute deadline.
- Assert root browser authorization and a user-bound single-use step-up proof are required. Exercise revoke before and after redemption and rollback on session-limit failure.
- Run `go test ./controller -run TestTemporaryLogin -count=1 -timeout=180s`, observe missing-feature failure before implementation.

### 2. Backend

- Add model/service/controller temporary-login files; reuse `ConsumeAuthFlowWithAction`, session cache publishing and session limits.
- Add strict creation/revocation proof scopes in `service/security_verification.go`.
- Redeem through the existing password login endpoint and add root-only management routes. Preserve origin guard for delegation, body limits, rate limits, password encryption and no-store.
- Store no plaintext secrets. Grant TTL=5m, session TTL=30m. Persist issuer, target auth version and session reference; recheck issuer/target at redemption. Revoke only the grant and its own session. Audit issue/use/revoke without credentials.
- No schema changes. Never bump target AuthVersion, reset password or evict another session to make room.

### 3. Frontend

- Add root-only ordinary-user menu entry and modal: identify target, explain full permissions, issue/copy password, list/revoke grants.
- Keep the public sign-in page unchanged: enter the target username and temporary password in its existing form. No public temporary-login button or separate exchange endpoint. Preserve successful login handling, CAPTCHA and encrypted password transport. Do not put credentials in URLs or persistent client storage.
- Translate new strings in all seven locales and label temporary sessions.
- Add focused UI/API tests, run targeted Vitest, typecheck and production build.

### 4. Validation and release

- Run authentication-adjacent regression tests, backend vet/build and three real database dialects in isolated test databases. Test concurrent redemption and session-limit rollback.
- Review authorization, expiry, replay, CSRF, session refresh/revoke and audit boundaries against OWASP ASVS 5.0.0 V6/V7/V8, Authentication and Session Management Cheat Sheets. Do not claim general compliance.
- Commit only this feature, publish through the existing GitHub image workflow, retain the current pinned production image and compose/start scripts for rollback. Deploy only verified image and smoke-test using disposable accounts; never generate grants for real users without identifying the requested target.
- Record exact commands, versions, results and any limitations in the delivery report.
