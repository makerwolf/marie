-- 0067 import draft: the answer to the question about foreign-currency vouchers of open years (ADR-0041, section 3).
--
-- NULL means "not answered": the plan counts the vouchers with the reason `currency_foreign_choice_missing` and a run does not start.

ALTER TABLE import_draft
  ADD COLUMN foreign_currency_open_years text CHECK (foreign_currency_open_years IN ('as_booked', 'marie'));
