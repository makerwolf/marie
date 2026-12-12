-- 0080 account_report_category: the category an account reports as in the annual report (ADR-0051, slice 1).
--
-- The E 1a line of an account is found through its template key and the chart template of the country module. An account a person made, and
-- an imported account of a closed year, has no template key and so no line. `reports_as` names the template key of a category of the
-- country (for example AT:ea.office_supplies) that the report counts such an account under. It names a category, not a line: a form mapping
-- belongs to a form version (ADR-0017). The ledger stores the key and never interprets it; the command `account.set_report_category` checks
-- it against the country module.
ALTER TABLE account
  ADD COLUMN reports_as text,
  ADD CONSTRAINT account_reports_as_format CHECK (reports_as ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,95}$');
