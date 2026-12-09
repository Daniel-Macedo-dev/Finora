package com.finora.api.dataexport;

import com.finora.api.dataexport.ExportRows.TransactionRow;
import com.finora.api.transaction.Transaction;
import jakarta.persistence.EntityManager;
import java.util.List;
import org.springframework.stereotype.Component;

/**
 * Reads the owner's transactions for the export, one keyset batch per call:
 * {@code id > :afterId order by id}, at most {@code limit} rows. Reads by its
 * own JPQL so no repository of the transaction domain changes for the export.
 *
 * <p>Category and account are fetched in the same query (a transaction always
 * has a category, and the row needs both names), so a batch costs one query and
 * the exporter clears the persistence context before the next one.
 *
 * <p>Must be called inside a transaction; the owner is the caller's argument and
 * always comes from {@code CurrentUserProvider}.
 */
@Component
public class TransactionBatchReader {

    private final EntityManager entityManager;

    public TransactionBatchReader(EntityManager entityManager) {
        this.entityManager = entityManager;
    }

    public List<TransactionRow> readBatch(Long userId, long afterId, int limit) {
        return entityManager.createQuery("""
                        select t from Transaction t
                        join fetch t.category
                        left join fetch t.account
                        where t.userId = :userId and t.id > :afterId
                        order by t.id
                        """, Transaction.class)
                .setParameter("userId", userId)
                .setParameter("afterId", afterId)
                .setMaxResults(limit)
                .getResultList()
                .stream()
                .map(TransactionRow::from)
                .toList();
    }
}
