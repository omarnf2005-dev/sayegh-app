-- 0020_session_ver: ending sessions when an account changes, FX.6 (docs/migration-plan.md «14. FX ثم P8a», SEC-4). Backward compatible:
-- two columns on users and two on platform_admins, with defaults, so the existing rows keep their data and every token signed
-- before this step (no sv in it) reads as version 0 and keeps working until the account's first change. db.js adds the same columns.
--
-- sess_ver: the account's session version. It goes up by one at each password change or reset, TOTP enable, disable or reset,
-- rename, deactivation and (platform admins) role change; a token whose sv is older is refused.
-- sess_keep: the session (the sid in its token) that made the change itself, so the device that changed its own password stays
-- signed in while every other device is signed out; NULL when someone else made the change. Not a secret: a sid without the
-- token's signature opens nothing.
ALTER TABLE users ADD COLUMN sess_ver INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN sess_keep TEXT COLLATE "C";
ALTER TABLE platform_admins ADD COLUMN sess_ver INTEGER NOT NULL DEFAULT 0;
ALTER TABLE platform_admins ADD COLUMN sess_keep TEXT COLLATE "C";
