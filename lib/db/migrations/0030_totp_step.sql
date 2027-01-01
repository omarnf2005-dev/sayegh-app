-- 0030_totp_step: the last two-factor time step accepted at sign-in, for store users and platform admins (engineering review
-- 2027-01-01, L4). A code stays valid about 90 seconds (the step before, the current one and the next); a sign-in now accepts a
-- code only if its step is later than the one stored, and stores it, so a code seen once cannot sign in again. 0 means none yet.
-- Backward compatible: two columns with a default, nothing else; db.js has the same columns (EXTRA). The store user's row is
-- written inside its store's context like last_login_at; the admin's row like last_login. Applied before the server that uses it.
ALTER TABLE users ADD COLUMN totp_step INTEGER NOT NULL DEFAULT 0;
ALTER TABLE platform_admins ADD COLUMN totp_step INTEGER NOT NULL DEFAULT 0;
