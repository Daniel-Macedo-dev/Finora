-- Losing the linked entry no longer returns a date of an AUTOMATIC bill to
-- pending, where the next run would post it again: it becomes a failure, which
-- only the person retries. Other bills go back to pending, as before. Rows
-- released before this migration stay as they are.
CREATE OR REPLACE FUNCTION release_linked_occurrence_of_transaction() RETURNS trigger AS $$
BEGIN
    UPDATE commitment_occurrences o
       SET status = CASE WHEN c.execution_mode = 'AUTOMATIC'
                         THEN 'FAILED' ELSE 'SCHEDULED' END,
           failure_code = CASE WHEN c.execution_mode = 'AUTOMATIC'
                               THEN 'OCCURRENCE_ENTRY_REMOVED' END,
           failure_message = CASE WHEN c.execution_mode = 'AUTOMATIC'
               THEN 'O lançamento ligado a esta data foi retirado. Lance, pule ou ligue outro.' END,
           transaction_id = NULL, linked = FALSE, materialized_at = NULL, updated_at = now()
      FROM commitments c
     WHERE c.id = o.commitment_id AND o.linked AND o.transaction_id = OLD.id;
    RETURN OLD;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION release_linked_occurrence_of_purchase() RETURNS trigger AS $$
BEGIN
    UPDATE commitment_occurrences o
       SET status = CASE WHEN c.execution_mode = 'AUTOMATIC'
                         THEN 'FAILED' ELSE 'SCHEDULED' END,
           failure_code = CASE WHEN c.execution_mode = 'AUTOMATIC'
                               THEN 'OCCURRENCE_ENTRY_REMOVED' END,
           failure_message = CASE WHEN c.execution_mode = 'AUTOMATIC'
               THEN 'O lançamento ligado a esta data foi retirado. Lance, pule ou ligue outro.' END,
           card_purchase_id = NULL, linked = FALSE, materialized_at = NULL, updated_at = now()
      FROM commitments c
     WHERE c.id = o.commitment_id AND o.linked AND o.card_purchase_id = OLD.id;
    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
