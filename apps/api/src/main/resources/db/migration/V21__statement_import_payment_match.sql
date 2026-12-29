-- The card-invoice payment a statement row matched: its money already left the
-- account, so the row is a possible duplicate. Informational, like
-- matched_transaction_id: no FK. Existing rows start without a match.
ALTER TABLE statement_import_items ADD COLUMN matched_payment_id BIGINT;
