-- 0015_branch_scope: the branch of an audit row and of a sync conflict (BM.4, docs/migration-plan.md «13. BM»; the owner's answer
-- ب1, 2026-12-30: «1 فرعه», the accountant sees their own branch only, and the branch manager their branch's audit and conflicts).
-- Backward compatible: two nullable columns, NULL on every row before this migration (an untagged row: the owner alone reads it).
-- db.js has the same columns (EXTRA). Applied by the manual migration job (decision 35), never from these sessions to Supabase.
--
-- audit.branch_id: the branch of the user who acted, read when the row is written (NULL for a name that is not a store user).
-- It is outside the hash chain (prev, t, type, user, det), so older rows verify unchanged; a known limit: the branch tag itself is not
-- tamper-evident, while the row it sits on still is. audit stays append-only (audit_no_update, audit_no_delete).
-- conflicts.branch_id: the branch of the op's item, or else of the user who sent the op.
ALTER TABLE audit ADD COLUMN branch_id TEXT COLLATE "C";
ALTER TABLE conflicts ADD COLUMN branch_id TEXT COLLATE "C";

-- the branch reads: /audit and /reports/attempts newest first, /conflicts open ones by id, for one store and one branch
CREATE INDEX ix_audit_branch ON audit(store_id, branch_id, seq);
CREATE INDEX ix_conflicts_branch ON conflicts(store_id, branch_id, status, id);
