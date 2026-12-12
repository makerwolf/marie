-- 0083 account_default_private_share: the default private share of an expense category (ADR-0051, slice 3, default per category).
--
-- default_private_share_bp  the share a receipt line gets when its category is chosen, in basis points (1 to 10000); null: none
-- default_private_share_note  how the share was found, optional, only with a share
-- The share is a default only: a receipt line stores its own share and booking reads the line, so a later change here changes no receipt.
-- The command `account.set_private_share_default` refuses accounts that are not an expense category (income, asset, system, private).
ALTER TABLE account
  ADD COLUMN default_private_share_bp integer CONSTRAINT account_default_private_share_range CHECK (default_private_share_bp BETWEEN 1 AND 10000),
  ADD COLUMN default_private_share_note text CONSTRAINT account_default_private_share_note_length CHECK (default_private_share_note IS NULL OR length(default_private_share_note) BETWEEN 1 AND 200),
  ADD CONSTRAINT account_default_private_share_note_needs_share CHECK (default_private_share_note IS NULL OR default_private_share_bp IS NOT NULL);
