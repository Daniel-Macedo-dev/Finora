-- The login becomes a username, and a one-time recovery code replaces the
-- e-mail as the way back into an account.
--
-- All or nothing: every statement is transactional, so Flyway runs the file in
-- one transaction and any failure leaves the previous schema as it was. That is
-- why the unique index is not built CONCURRENTLY.
--
-- Locks, held until commit: ACCESS EXCLUSIVE on users and on spring_session.
-- Adding the columns and widening a VARCHAR rewrite no table; the UPDATE writes
-- every user row once, and the NOT NULL check and the index build read them.
-- Both tables hold one installation's accounts and live sessions, so this takes
-- milliseconds. If a lock cannot be taken within the timeout, the migration
-- fails and can simply run again.
--
-- Going back is a restore of the backup taken before the upgrade: accounts
-- created afterwards have no e-mail.

SET LOCAL lock_timeout = '10s';

ALTER TABLE users
    ADD COLUMN username VARCHAR(255),
    ADD COLUMN recovery_code_hash VARCHAR(100),
    ADD COLUMN credentials_version BIGINT NOT NULL DEFAULT 0;

-- Verbatim: whoever signed in with an e-mail keeps typing that same text.
UPDATE users SET username = email;

ALTER TABLE users
    ALTER COLUMN username SET NOT NULL,
    ALTER COLUMN email DROP NOT NULL;

CREATE UNIQUE INDEX uq_users_username ON users (lower(username));

-- Sessions are indexed by the username, which can be as long as the old e-mail.
ALTER TABLE spring_session ALTER COLUMN principal_name TYPE VARCHAR(255);
