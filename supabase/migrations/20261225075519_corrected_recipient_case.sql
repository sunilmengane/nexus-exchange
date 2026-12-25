-- P4-04 · P8-03 · BR-TR-25 · OQ-88 n · rules 4, 12, 15: a corrected recipient that screens as a
-- potential match is decided through a compliance case, like any screening hold. The case says which
-- recipient version it is about; the transfer meanwhile waits at FX_BOOKED (07 has no hold move there).
-- Expand-only: a nullable column, null for every case opened for a held transfer.
alter table compliance.case add column recipient_version_id uuid;
comment on column compliance.case.recipient_version_id is
  'Set when the case is about a corrected recipient''s screening match (BR-TR-25, OQ-88 n): the pinned recipient version its check is for. Null for a held transfer''s own screening. Set at insert only.';
-- Rule 12: the tenant pool does not read it (no grant to app_user, like decision_rationale); the
-- platform pool reads it with every column (select, insert above). Nobody may change it: no update
-- grant is given on this column to any role.
