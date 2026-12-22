-- A pending occurrence can be tied to an entry the person had already recorded
-- (typed or imported). "linked" tells that apart from an app-posted artifact:
-- the entry belongs to the person, so it is never changed or deleted by the
-- occurrence, and losing it returns the occurrence to pending.

ALTER TABLE commitment_occurrences ADD COLUMN linked BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE notifications DROP CONSTRAINT ck_notifications_type;
ALTER TABLE notifications ADD CONSTRAINT ck_notifications_type CHECK (type IN (
    'RECURRING_DUE_SOON', 'RECURRING_DUE_TODAY', 'RECURRING_OVERDUE',
    'RECURRING_FAILED', 'RECURRING_CONFIRM_POSTED', 'INVOICE_DUE_SOON',
    'INVOICE_DUE_TODAY', 'INVOICE_OVERDUE', 'INSUFFICIENT_CASH_PROJECTED'));

-- Triggers, so every path that removes an entry (manual delete, import undo,
-- offline replay) releases the link. They touch linked rows only.
CREATE FUNCTION release_linked_occurrence_of_transaction() RETURNS trigger AS $$
BEGIN
    UPDATE commitment_occurrences
       SET status = 'SCHEDULED', transaction_id = NULL, linked = FALSE,
           materialized_at = NULL, updated_at = now()
     WHERE linked AND transaction_id = OLD.id;
    RETURN OLD;
END;
$$ LANGUAGE plpgsql;

CREATE FUNCTION release_linked_occurrence_of_purchase() RETURNS trigger AS $$
BEGIN
    UPDATE commitment_occurrences
       SET status = 'SCHEDULED', card_purchase_id = NULL, linked = FALSE,
           materialized_at = NULL, updated_at = now()
     WHERE linked AND card_purchase_id = OLD.id;
    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_transactions_release_link
    BEFORE DELETE ON transactions
    FOR EACH ROW EXECUTE FUNCTION release_linked_occurrence_of_transaction();

CREATE TRIGGER trg_card_purchases_release_link_delete
    BEFORE DELETE ON credit_card_purchases
    FOR EACH ROW EXECUTE FUNCTION release_linked_occurrence_of_purchase();

CREATE TRIGGER trg_card_purchases_release_link_cancel
    AFTER UPDATE OF status ON credit_card_purchases
    FOR EACH ROW WHEN (NEW.status = 'CANCELLED' AND OLD.status <> 'CANCELLED')
    EXECUTE FUNCTION release_linked_occurrence_of_purchase();
