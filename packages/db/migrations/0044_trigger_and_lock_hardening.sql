-- 0044 trigger and lock hardening (code review section 6.3):
--   1. fixed_asset_guard and journal_entry_asset_posted: enforce matching journal_entry status on insert/state transitions,
--      check disposal entry references, keep disposed assets from being voided or having prior-year depreciation reversed.
--   2. bank_match: filter journal lines by tx.currency and re-verify invariants when draft journal lines change or an entry posts.
--   3. document_payment and receipt_guard: enforce (organization_id, document_id, journal_entry_id) uniqueness, lock journal_entry
--      FOR SHARE before document FOR UPDATE on insert, and lock document FOR UPDATE on payment state transitions.

-- ---------------------------------------------------------------------------------------------------------------
-- 1. fixed_asset_guard & journal_entry_asset_posted
-- ---------------------------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION fixed_asset_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'marie:fixed_asset_kept: an asset of the register is never deleted' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.state = 'void' THEN
      RAISE EXCEPTION 'marie:fixed_asset_transition: an asset starts as a draft or active' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NEW.disposal_date IS NOT NULL THEN
      RAISE EXCEPTION 'marie:fixed_asset_transition: an asset starts without a disposal' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NEW.journal_entry_id IS NULL THEN
      IF COALESCE(NEW.carried_over_value = 0, false) AND NEW.state <> 'active' THEN
        RAISE EXCEPTION 'marie:fixed_asset_transition: a zero-value taken-over asset starts active' USING ERRCODE = 'integrity_constraint_violation';
      END IF;
    ELSIF NEW.state = 'draft' THEN
      IF NOT EXISTS (SELECT 1 FROM journal_entry e WHERE e.organization_id = NEW.organization_id AND e.id = NEW.journal_entry_id AND e.status = 'draft') THEN
        RAISE EXCEPTION 'marie:fixed_asset_transition: a draft asset requires a draft journal entry' USING ERRCODE = 'integrity_constraint_violation';
      END IF;
    ELSIF NEW.state = 'active' THEN
      IF NOT EXISTS (SELECT 1 FROM journal_entry e WHERE e.organization_id = NEW.organization_id AND e.id = NEW.journal_entry_id AND e.status = 'posted') THEN
        RAISE EXCEPTION 'marie:fixed_asset_transition: an active asset requires a posted journal entry' USING ERRCODE = 'integrity_constraint_violation';
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.organization_id, NEW.designation, NEW.asset_class, NEW.supplier_name, NEW.supplier_address, NEW.acquisition_date, NEW.in_service_date,
      NEW.cost, NEW.useful_life_years, NEW.method, NEW.receipt_id, NEW.receipt_line_position,
      NEW.carried_over_on, NEW.carried_over_value, NEW.remaining_life_half_years, NEW.import_candidate_key,
      NEW.created_at, NEW.created_by_actor_type, NEW.created_by_actor_id)
     IS DISTINCT FROM
     (OLD.id, OLD.organization_id, OLD.designation, OLD.asset_class, OLD.supplier_name, OLD.supplier_address, OLD.acquisition_date, OLD.in_service_date,
      OLD.cost, OLD.useful_life_years, OLD.method, OLD.receipt_id, OLD.receipt_line_position,
      OLD.carried_over_on, OLD.carried_over_value, OLD.remaining_life_half_years, OLD.import_candidate_key,
      OLD.created_at, OLD.created_by_actor_type, OLD.created_by_actor_id) THEN
    RAISE EXCEPTION 'marie:fixed_asset_kept: the record of an asset cannot be changed; reverse the booking and book again'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF (NEW.disposal_date, NEW.disposal_kind, NEW.disposal_proceeds, NEW.disposal_book_value, NEW.disposal_depreciation_entry_id, NEW.disposal_book_value_entry_id)
     IS DISTINCT FROM
     (OLD.disposal_date, OLD.disposal_kind, OLD.disposal_proceeds, OLD.disposal_book_value, OLD.disposal_depreciation_entry_id, OLD.disposal_book_value_entry_id) THEN
    IF OLD.disposal_date IS NULL THEN
      IF NEW.disposal_date IS NULL OR OLD.state <> 'active' OR NEW.state <> 'active' THEN
        RAISE EXCEPTION 'marie:fixed_asset_kept: only an active asset can be disposed of' USING ERRCODE = 'integrity_constraint_violation';
      END IF;
      IF NEW.disposal_depreciation_entry_id IS NOT NULL AND NOT EXISTS (
           SELECT 1 FROM journal_entry e
            WHERE e.organization_id = NEW.organization_id AND e.id = NEW.disposal_depreciation_entry_id
              AND e.status = 'posted' AND e.reverses_entry_id IS NULL AND e.source_type = 'fixed_asset' AND e.source_id = NEW.id) THEN
        RAISE EXCEPTION 'marie:fixed_asset_transition: disposal depreciation entry must be a posted entry of this asset'
          USING ERRCODE = 'integrity_constraint_violation';
      END IF;
      IF NEW.disposal_book_value_entry_id IS NOT NULL AND NOT EXISTS (
           SELECT 1 FROM journal_entry e
            WHERE e.organization_id = NEW.organization_id AND e.id = NEW.disposal_book_value_entry_id
              AND e.status = 'posted' AND e.reverses_entry_id IS NULL AND e.source_type = 'fixed_asset' AND e.source_id = NEW.id) THEN
        RAISE EXCEPTION 'marie:fixed_asset_transition: disposal book value entry must be a posted entry of this asset'
          USING ERRCODE = 'integrity_constraint_violation';
      END IF;
      IF NEW.disposal_depreciation_entry_id IS NOT NULL AND NEW.disposal_book_value_entry_id IS NOT NULL
         AND NEW.disposal_depreciation_entry_id = NEW.disposal_book_value_entry_id THEN
        RAISE EXCEPTION 'marie:fixed_asset_transition: disposal depreciation and book value entries must differ'
          USING ERRCODE = 'integrity_constraint_violation';
      END IF;
    ELSIF NEW.disposal_date IS NOT NULL THEN
      RAISE EXCEPTION 'marie:fixed_asset_kept: a disposal is not changed; take it back and record it again' USING ERRCODE = 'integrity_constraint_violation';
    ELSIF OLD.state <> 'active' OR NEW.state <> 'active' THEN
      RAISE EXCEPTION 'marie:fixed_asset_kept: clearing a disposal keeps the asset active' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  IF NEW.state IS DISTINCT FROM OLD.state THEN
    IF NOT ((OLD.state = 'draft' AND NEW.state IN ('active', 'void')) OR (OLD.state = 'active' AND NEW.state = 'void')) THEN
      RAISE EXCEPTION 'marie:fixed_asset_transition: a % asset cannot become %', OLD.state, NEW.state USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF OLD.state = 'draft' AND NEW.state = 'active' THEN
      IF NEW.journal_entry_id IS NULL OR NOT EXISTS (
           SELECT 1 FROM journal_entry e WHERE e.organization_id = NEW.organization_id AND e.id = NEW.journal_entry_id AND e.status = 'posted') THEN
        RAISE EXCEPTION 'marie:fixed_asset_transition: an asset becomes active only when its entry is posted' USING ERRCODE = 'integrity_constraint_violation';
      END IF;
    ELSIF OLD.state = 'draft' AND NEW.state = 'void' THEN
      IF NEW.journal_entry_id IS NOT NULL AND NOT EXISTS (
           SELECT 1 FROM journal_entry r WHERE r.organization_id = NEW.organization_id AND r.reverses_entry_id = OLD.journal_entry_id AND r.status = 'posted') THEN
        RAISE EXCEPTION 'marie:fixed_asset_transition: a draft asset is voided only by discarding or reversing its entry' USING ERRCODE = 'integrity_constraint_violation';
      END IF;
    ELSIF OLD.state = 'active' AND NEW.state = 'void' THEN
      IF OLD.disposal_date IS NOT NULL OR NEW.disposal_date IS NOT NULL THEN
        RAISE EXCEPTION 'marie:asset_disposed: a disposed asset cannot be voided; take the disposal back (asset.undo_disposal) first'
          USING ERRCODE = 'integrity_constraint_violation';
      END IF;
      IF OLD.journal_entry_id IS NOT NULL AND NOT EXISTS (
           SELECT 1 FROM journal_entry r WHERE r.organization_id = NEW.organization_id AND r.reverses_entry_id = OLD.journal_entry_id AND r.status = 'posted') THEN
        RAISE EXCEPTION 'marie:fixed_asset_transition: an active asset is voided only when its entry is reversed' USING ERRCODE = 'integrity_constraint_violation';
      END IF;
      IF EXISTS (
           SELECT 1 FROM journal_entry d
            WHERE d.organization_id = NEW.organization_id AND d.source_type = 'fixed_asset' AND d.source_id = NEW.id
              AND d.status = 'posted' AND d.reverses_entry_id IS NULL
              AND NOT EXISTS (SELECT 1 FROM journal_entry r WHERE r.organization_id = d.organization_id AND r.reverses_entry_id = d.id AND r.status = 'posted')) THEN
        RAISE EXCEPTION 'marie:asset_has_depreciation: the asset has posted depreciation; reverse the depreciation first'
          USING ERRCODE = 'integrity_constraint_violation';
      END IF;
    END IF;
  ELSIF NEW.journal_entry_id IS DISTINCT FROM OLD.journal_entry_id THEN
    RAISE EXCEPTION 'marie:fixed_asset_transition: the entry of an asset changes only along with its state' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.journal_entry_id IS DISTINCT FROM OLD.journal_entry_id AND NOT (OLD.state = 'draft' AND NEW.state = 'void' AND NEW.journal_entry_id IS NULL) THEN
    RAISE EXCEPTION 'marie:fixed_asset_transition: the link to the entry is released only when the draft is discarded' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE OR REPLACE FUNCTION journal_entry_asset_posted() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  IF NEW.reverses_entry_id IS NOT NULL THEN
    IF EXISTS (
      SELECT 1 FROM fixed_asset a
       WHERE a.organization_id = NEW.organization_id AND a.disposal_date IS NOT NULL
         AND (
           NEW.reverses_entry_id IN (a.disposal_depreciation_entry_id, a.disposal_book_value_entry_id)
           OR EXISTS (
             SELECT 1 FROM journal_entry d
              WHERE d.organization_id = a.organization_id AND d.id = NEW.reverses_entry_id
                AND d.source_type = 'fixed_asset' AND d.source_id = a.id
           )
         )
    ) THEN
      RAISE EXCEPTION 'marie:asset_disposed: the entry belongs to a disposed asset; take the disposal back (asset.undo_disposal) instead'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF EXISTS (
      SELECT 1
        FROM fixed_asset a
        JOIN journal_entry d ON d.organization_id = a.organization_id AND d.source_type = 'fixed_asset' AND d.source_id = a.id
                            AND d.status = 'posted' AND d.reverses_entry_id IS NULL
       WHERE a.organization_id = NEW.organization_id AND a.journal_entry_id = NEW.reverses_entry_id AND a.state = 'active'
         AND NOT EXISTS (SELECT 1 FROM journal_entry r WHERE r.organization_id = d.organization_id AND r.reverses_entry_id = d.id AND r.status = 'posted')
    ) THEN
      RAISE EXCEPTION 'marie:asset_has_depreciation: the entry holds the cost of an asset whose depreciation is posted; reverse the depreciation first'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF EXISTS (
      SELECT 1 FROM fixed_asset a
       WHERE a.organization_id = NEW.organization_id AND a.disposal_date IS NOT NULL AND a.journal_entry_id = NEW.reverses_entry_id
    ) THEN
      RAISE EXCEPTION 'marie:asset_disposed: the asset is disposed; take the disposal back (asset.undo_disposal) instead'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    UPDATE fixed_asset SET state = 'void'
      WHERE organization_id = NEW.organization_id AND journal_entry_id = NEW.reverses_entry_id AND state IN ('draft', 'active');
  ELSE
    UPDATE fixed_asset SET state = 'active'
      WHERE organization_id = NEW.organization_id AND journal_entry_id = NEW.id AND state = 'draft';
  END IF;
  RETURN NULL;
END
$$;

-- ---------------------------------------------------------------------------------------------------------------
-- 2. bank_match currency filter & draft line / posting verification
-- ---------------------------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION bank_match_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
DECLARE
  tx bank_transaction%ROWTYPE;
  entry journal_entry%ROWTYPE;
  ledger_account uuid;
  covered bigint;
  moved bigint;
  linked bigint;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'marie:bank_match_immutable: a link between a bank transaction and an entry cannot be changed; remove it (unmatch) and link again'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;

  -- INSERT. The transaction first, then the entry: links of one transaction (and of one entry) queue up.
  SELECT * INTO tx FROM bank_transaction WHERE organization_id = NEW.organization_id AND id = NEW.transaction_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'marie:bank_match_invalid: there is no such bank transaction' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  SELECT * INTO entry FROM journal_entry WHERE organization_id = NEW.organization_id AND id = NEW.journal_entry_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'marie:bank_match_invalid: there is no such journal entry' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF tx.ignored_reason IS NOT NULL THEN
    RAISE EXCEPTION 'marie:bank_match_ignored: an ignored bank transaction cannot be linked' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF entry.reverses_entry_id IS NOT NULL THEN
    RAISE EXCEPTION 'marie:bank_match_entry_not_counting: a reversal entry cannot be linked to a bank transaction' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NOT bank_match_entry_counts(NEW.organization_id, NEW.journal_entry_id) THEN
    RAISE EXCEPTION 'marie:bank_match_entry_not_counting: the entry is reversed' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF sign(NEW.amount) <> sign(tx.amount) THEN
    RAISE EXCEPTION 'marie:bank_match_sign: the link (%) must have the direction of the transaction (%)', NEW.amount, tx.amount USING ERRCODE = 'check_violation';
  END IF;

  covered := bank_transaction_covered(NEW.organization_id, NEW.transaction_id);
  IF abs(covered + NEW.amount) > abs(tx.amount) THEN
    RAISE EXCEPTION 'marie:bank_match_over_transaction: the links would cover % of a transaction of %', covered + NEW.amount, tx.amount USING ERRCODE = 'check_violation';
  END IF;

  SELECT ledger_account_id INTO ledger_account FROM bank_account WHERE organization_id = NEW.organization_id AND id = tx.bank_account_id;
  SELECT coalesce(sum(l.amount), 0) INTO moved FROM journal_line l
    WHERE l.organization_id = NEW.organization_id AND l.entry_id = NEW.journal_entry_id
      AND l.account_id = ledger_account AND l.currency = tx.currency;
  IF moved = 0 OR sign(moved) <> sign(NEW.amount) THEN
    RAISE EXCEPTION 'marie:bank_match_over_entry: the entry moves % on the ledger account of this bank account, not in the direction of the link (%)', moved, NEW.amount USING ERRCODE = 'check_violation';
  END IF;
  SELECT coalesce(sum(m.amount), 0) INTO linked FROM bank_match m JOIN bank_transaction t ON t.organization_id = m.organization_id AND t.id = m.transaction_id
    WHERE m.organization_id = NEW.organization_id AND m.journal_entry_id = NEW.journal_entry_id AND t.bank_account_id = tx.bank_account_id;
  IF abs(linked + NEW.amount) > abs(moved) THEN
    RAISE EXCEPTION 'marie:bank_match_over_entry: the links would cover % of the % the entry moves on this bank account', linked + NEW.amount, moved USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE FUNCTION bank_match_verify_entry(p_organization uuid, p_entry uuid) RETURNS void
LANGUAGE plpgsql AS
$$
DECLARE
  grp record;
  moved bigint;
BEGIN
  FOR grp IN
    SELECT ba.ledger_account_id, t.currency, sum(m.amount)::bigint AS linked,
           bool_and(sign(m.amount) = 1) AS all_pos,
           bool_and(sign(m.amount) = -1) AS all_neg
      FROM bank_match m
      JOIN bank_transaction t ON t.organization_id = m.organization_id AND t.id = m.transaction_id
      JOIN bank_account ba ON ba.organization_id = t.organization_id AND ba.id = t.bank_account_id
     WHERE m.organization_id = p_organization AND m.journal_entry_id = p_entry
     GROUP BY ba.ledger_account_id, t.currency
  LOOP
    SELECT coalesce(sum(l.amount), 0)::bigint INTO moved FROM journal_line l
     WHERE l.organization_id = p_organization AND l.entry_id = p_entry
       AND l.account_id = grp.ledger_account_id AND l.currency = grp.currency;
    IF moved = 0 OR NOT ((sign(moved) = 1 AND grp.all_pos) OR (sign(moved) = -1 AND grp.all_neg)) OR abs(grp.linked) > abs(moved) THEN
      RAISE EXCEPTION 'marie:bank_match_over_entry: the entry moves % on the ledger account of this bank account, not matching its links (%)', moved, grp.linked
        USING ERRCODE = 'check_violation';
    END IF;
  END LOOP;
END
$$;

CREATE FUNCTION journal_line_bank_match_check() RETURNS trigger
LANGUAGE plpgsql AS
$$
DECLARE
  v_org uuid;
  v_entry uuid;
BEGIN
  FOR v_org, v_entry IN
    SELECT DISTINCT x.org, x.entry_id
      FROM (VALUES
        (CASE WHEN TG_OP IN ('UPDATE', 'DELETE') THEN OLD.organization_id END, CASE WHEN TG_OP IN ('UPDATE', 'DELETE') THEN OLD.entry_id END),
        (CASE WHEN TG_OP IN ('INSERT', 'UPDATE') THEN NEW.organization_id END, CASE WHEN TG_OP IN ('INSERT', 'UPDATE') THEN NEW.entry_id END)
      ) AS x(org, entry_id)
     WHERE x.org IS NOT NULL AND x.entry_id IS NOT NULL
  LOOP
    IF EXISTS (SELECT 1 FROM bank_match m WHERE m.organization_id = v_org AND m.journal_entry_id = v_entry) THEN
      PERFORM bank_match_verify_entry(v_org, v_entry);
    END IF;
  END LOOP;
  RETURN NULL;
END
$$;
CREATE CONSTRAINT TRIGGER journal_line_bank_match_check
  AFTER INSERT OR UPDATE OR DELETE ON journal_line
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION journal_line_bank_match_check();

CREATE FUNCTION journal_entry_bank_match_posted() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  IF EXISTS (SELECT 1 FROM bank_match m WHERE m.organization_id = NEW.organization_id AND m.journal_entry_id = NEW.id) THEN
    PERFORM bank_match_verify_entry(NEW.organization_id, NEW.id);
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER journal_entry_bank_match_posted
  AFTER UPDATE OF status ON journal_entry
  FOR EACH ROW WHEN (OLD.status = 'draft' AND NEW.status = 'posted')
  EXECUTE FUNCTION journal_entry_bank_match_posted();

-- ---------------------------------------------------------------------------------------------------------------
-- 3. document_payment uniqueness, lock ordering & receipt_guard entry lock
-- ---------------------------------------------------------------------------------------------------------------

ALTER TABLE document_payment
  ADD CONSTRAINT document_payment_doc_entry_unique UNIQUE (organization_id, document_id, journal_entry_id);

CREATE OR REPLACE FUNCTION document_payment_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
DECLARE
  doc document%ROWTYPE;
  entry journal_entry%ROWTYPE;
  entry_found boolean := false;
  reserved bigint;
  refundable bigint;
  remaining bigint;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.state <> 'draft' THEN
      RAISE EXCEPTION 'marie:document_kept: a posted payment is never deleted; reverse its entry' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.state <> 'draft' THEN
      RAISE EXCEPTION 'marie:document_transition: a payment starts as a draft, with its draft entry' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    -- Lock the entry before the document (same order as posting) so a concurrent post cannot slip past the draft check.
    SELECT * INTO entry FROM journal_entry WHERE organization_id = NEW.organization_id AND id = NEW.journal_entry_id FOR SHARE;
    entry_found := FOUND;
    -- serialises concurrent payments and refunds on one invoice
    SELECT * INTO doc FROM document WHERE organization_id = NEW.organization_id AND id = NEW.document_id FOR UPDATE;
    IF NOT FOUND OR doc.type <> 'invoice' THEN
      RAISE EXCEPTION 'marie:document_transition: a payment is recorded on an invoice' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF doc.status = 'settled' THEN
      RAISE EXCEPTION 'marie:settled_by_final_invoice: a final invoice settles this advance invoice; nothing is paid or paid back on it any more' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NEW.amount > 0 AND doc.status NOT IN ('issued', 'partly_paid') THEN
      RAISE EXCEPTION 'marie:document_transition: a payment is recorded on an issued, unpaid or partly paid invoice' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NEW.amount < 0 AND doc.status NOT IN ('partly_paid', 'paid') THEN
      RAISE EXCEPTION 'marie:document_transition: a refund is recorded on a partly paid or paid invoice' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NOT entry_found OR entry.status <> 'draft' OR NOT (
         (entry.source_type = 'document' AND entry.source_id IS NOT DISTINCT FROM NEW.document_id)
         OR (entry.source_type = 'manual' AND EXISTS (SELECT FROM journal_line l WHERE l.organization_id = entry.organization_id AND l.entry_id = entry.id AND l.document_id = NEW.document_id))) THEN
      RAISE EXCEPTION 'marie:document_transition: a payment points at a draft entry that was made from its invoice' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NEW.amount > 0 THEN
      -- posted rows (refunds included) and draft payments; a draft refund does not make room
      SELECT coalesce(sum(p.amount), 0) INTO reserved FROM document_payment p
        WHERE p.organization_id = NEW.organization_id AND p.document_id = NEW.document_id AND (p.state = 'posted' OR (p.state = 'draft' AND p.amount > 0));
      IF reserved + NEW.amount > doc.gross_total - document_deducted(NEW.organization_id, NEW.document_id) THEN
        RAISE EXCEPTION 'marie:overpayment: the payments would exceed what is open on the invoice (% of % less the deductions)', reserved + NEW.amount, doc.gross_total
          USING ERRCODE = 'check_violation';
      END IF;
    ELSE
      -- what posted payments less posted refunds cover, less what draft refunds reserve
      SELECT coalesce(sum(p.amount), 0) INTO refundable FROM document_payment p
        WHERE p.organization_id = NEW.organization_id AND p.document_id = NEW.document_id AND (p.state = 'posted' OR (p.state = 'draft' AND p.amount < 0));
      IF refundable + NEW.amount < 0 THEN
        RAISE EXCEPTION 'marie:overrefund: the refund (%) is more than the posted payments less refunds cover (%)', -NEW.amount, refundable
          USING ERRCODE = 'check_violation';
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  -- UPDATE: only the state moves, along the entry
  IF (to_jsonb(NEW) - 'state') IS DISTINCT FROM (to_jsonb(OLD) - 'state') THEN
    RAISE EXCEPTION 'marie:document_frozen: a payment cannot be changed' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.state IS DISTINCT FROM OLD.state THEN
    -- Serialises payment posting/reversal against concurrent draft payments or refunds on the same invoice.
    SELECT * INTO doc FROM document WHERE organization_id = NEW.organization_id AND id = NEW.document_id FOR UPDATE;
    IF doc.status = 'settled' THEN
      RAISE EXCEPTION 'marie:settled_by_final_invoice: a final invoice settles this advance invoice; its payments stay as they are' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  IF OLD.state = 'draft' AND NEW.state = 'posted' THEN
    IF NOT EXISTS (SELECT FROM journal_entry e WHERE e.organization_id = NEW.organization_id AND e.id = NEW.journal_entry_id AND e.status = 'posted') THEN
      RAISE EXCEPTION 'marie:document_transition: a payment counts only when its entry is posted' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  ELSIF OLD.state = 'posted' AND NEW.state = 'reversed' THEN
    IF NOT EXISTS (SELECT FROM journal_entry r WHERE r.organization_id = NEW.organization_id AND r.reverses_entry_id = NEW.journal_entry_id AND r.status = 'posted') THEN
      RAISE EXCEPTION 'marie:document_transition: a payment is retired only when a posted entry reverses its entry' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF OLD.amount > 0 THEN
      -- the refunds (posted or reserved) must stay covered
      SELECT coalesce(sum(p.amount), 0) INTO remaining FROM document_payment p
        WHERE p.organization_id = NEW.organization_id AND p.document_id = NEW.document_id AND (p.state = 'posted' OR (p.state = 'draft' AND p.amount < 0));
      IF remaining - OLD.amount < 0 THEN
        RAISE EXCEPTION 'marie:overrefund: this payment was paid back (in part) already; reverse the refund first' USING ERRCODE = 'check_violation';
      END IF;
    END IF;
  ELSIF NEW.state IS DISTINCT FROM OLD.state THEN
    RAISE EXCEPTION 'marie:document_transition: a % payment cannot become %', OLD.state, NEW.state USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE OR REPLACE FUNCTION receipt_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
DECLARE
  frozen boolean;
  linked journal_entry%ROWTYPE;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'marie:receipt_kept: receipts are never deleted'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'inbox' OR NEW.journal_entry_id IS NOT NULL THEN
      RAISE EXCEPTION 'marie:receipt_transition: a receipt starts in the inbox, without an entry'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN NEW;
  END IF;

  -- UPDATE
  IF (NEW.id, NEW.organization_id, NEW.created_at, NEW.created_by_actor_type, NEW.created_by_actor_id, NEW.origin)
     IS DISTINCT FROM (OLD.id, OLD.organization_id, OLD.created_at, OLD.created_by_actor_type, OLD.created_by_actor_id, OLD.origin) THEN
    RAISE EXCEPTION 'marie:receipt_frozen: id, organization and origin of a receipt cannot change'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;

  IF OLD.status = 'imported' THEN
    RAISE EXCEPTION 'marie:receipt_frozen: an imported receipt cannot be changed'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.status = 'imported' THEN
    IF NEW.origin <> 'import' OR OLD.status <> 'inbox' OR NEW.journal_entry_id IS NOT NULL THEN
      RAISE EXCEPTION 'marie:receipt_transition: only an imported receipt in the inbox of its import becomes imported'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.origin = 'import' AND OLD.status = 'inbox' AND NEW.status NOT IN ('imported', 'needs_review') THEN
    RAISE EXCEPTION 'marie:receipt_transition: a receipt of an import leaves the inbox as imported or as needs_review'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;

  frozen := OLD.status = 'booked' OR OLD.journal_entry_id IS NOT NULL;
  IF frozen THEN
    IF (NEW.kind, NEW.supplier_name, NEW.supplier_vat_id, NEW.document_number, NEW.issue_date, NEW.service_date_from,
        NEW.service_date_to, NEW.due_date, NEW.currency, NEW.net_total, NEW.tax_total, NEW.gross_total, NEW.payment_hints,
        NEW.rejected_reason, NEW.reviewed_at, NEW.reviewed_by_actor_type, NEW.reviewed_by_actor_id)
       IS DISTINCT FROM
       (OLD.kind, OLD.supplier_name, OLD.supplier_vat_id, OLD.document_number, OLD.issue_date, OLD.service_date_from,
        OLD.service_date_to, OLD.due_date, OLD.currency, OLD.net_total, OLD.tax_total, OLD.gross_total, OLD.payment_hints,
        OLD.rejected_reason, OLD.reviewed_at, OLD.reviewed_by_actor_type, OLD.reviewed_by_actor_id) THEN
      RAISE EXCEPTION 'marie:receipt_frozen: a booked receipt, or one with a booking draft, cannot be changed'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;

  -- the link to the entry
  IF NEW.journal_entry_id IS DISTINCT FROM OLD.journal_entry_id THEN
    IF OLD.journal_entry_id IS NULL THEN
      -- linking: a ready receipt, a draft entry that was made from this very receipt (locked FOR SHARE against concurrent post)
      SELECT * INTO linked FROM journal_entry
        WHERE organization_id = NEW.organization_id AND id = NEW.journal_entry_id
        FOR SHARE;
      IF OLD.status <> 'ready' OR NEW.status <> 'ready' OR NOT FOUND OR linked.status <> 'draft'
         OR NOT (
           (linked.source_type = 'receipt' AND linked.source_id IS NOT DISTINCT FROM NEW.id)
           OR (linked.source_type = 'manual' AND EXISTS (SELECT FROM journal_line l WHERE l.organization_id = linked.organization_id AND l.entry_id = linked.id AND l.receipt_id = NEW.id))) THEN
        RAISE EXCEPTION 'marie:receipt_transition: a receipt links to a draft entry that was made from it, and only when ready'
          USING ERRCODE = 'integrity_constraint_violation';
      END IF;
    ELSIF NEW.journal_entry_id IS NOT NULL THEN
      RAISE EXCEPTION 'marie:receipt_transition: the entry of a receipt cannot be replaced'
        USING ERRCODE = 'integrity_constraint_violation';
    ELSIF NOT ((OLD.status = 'ready' AND NEW.status = 'ready') OR (OLD.status = 'booked' AND NEW.status = 'ready')) THEN
      RAISE EXCEPTION 'marie:receipt_transition: the link to the entry is released only along with the entry'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NOT (
      (OLD.status = 'inbox'        AND NEW.status IN ('needs_review', 'rejected'))
      OR (OLD.status = 'needs_review' AND NEW.status IN ('ready', 'rejected'))
      OR (OLD.status = 'ready'        AND NEW.status IN ('needs_review', 'rejected', 'booked'))
      OR (OLD.status = 'booked'       AND NEW.status = 'ready')
      OR (OLD.status = 'rejected'     AND NEW.status IN ('inbox', 'needs_review'))
    ) THEN
      RAISE EXCEPTION 'marie:receipt_transition: a % receipt cannot become %', OLD.status, NEW.status
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF frozen AND NOT ((OLD.status = 'ready' AND NEW.status = 'booked') OR (OLD.status = 'booked' AND NEW.status = 'ready')) THEN
      RAISE EXCEPTION 'marie:receipt_frozen: a receipt with a booking draft cannot change status except by posting its entry'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NEW.status = 'booked' THEN
      IF NOT EXISTS (SELECT FROM journal_entry e
                     WHERE e.organization_id = NEW.organization_id AND e.id = NEW.journal_entry_id AND e.status = 'posted') THEN
        RAISE EXCEPTION 'marie:receipt_transition: a receipt is booked only when its entry is posted'
          USING ERRCODE = 'integrity_constraint_violation';
      END IF;
    ELSIF OLD.status = 'booked' THEN
      IF NEW.journal_entry_id IS NOT NULL OR NOT EXISTS (
           SELECT FROM journal_entry r
           WHERE r.organization_id = OLD.organization_id AND r.reverses_entry_id = OLD.journal_entry_id AND r.status = 'posted') THEN
        RAISE EXCEPTION 'marie:receipt_transition: a booked receipt is released only when its entry was reversed'
          USING ERRCODE = 'integrity_constraint_violation';
      END IF;
    END IF;
  ELSIF OLD.status = 'booked' THEN
    RAISE EXCEPTION 'marie:receipt_frozen: a booked receipt cannot be changed'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;
