package com.finora.api.statementimport;

import com.finora.api.transaction.TransactionType;
import jakarta.persistence.LockModeType;
import java.math.BigDecimal;
import java.time.Instant;
import java.time.LocalDate;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface StatementImportItemRepository extends JpaRepository<StatementImportItem, Long> {

    Optional<StatementImportItem> findByIdAndUserId(Long id, Long userId);

    List<StatementImportItem> findAllByBatchIdAndUserIdOrderBySourceIndexAsc(Long batchId,
                                                                             Long userId);

    /**
     * Claims one item for confirmation or undo: the row lock serializes
     * concurrent attempts so the second one re-reads the final state instead
     * of double-materializing (the partial unique index on
     * transactions.statement_import_item_id remains the database backstop).
     */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select i from StatementImportItem i where i.id = :id and i.userId = :userId")
    Optional<StatementImportItem> lockByIdAndUserId(@Param("id") Long id,
                                                    @Param("userId") Long userId);

    /** Claims every row of one batch, always in id order, to classify it again. */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("""
            select i from StatementImportItem i
            where i.batchId = :batchId and i.userId = :userId
            order by i.id
            """)
    List<StatementImportItem> lockAllByBatchIdAndUserId(@Param("batchId") Long batchId,
                                                        @Param("userId") Long userId);

    /** Already-imported external ids among the given ones (strong identity). */
    @Query("""
            select i.externalId from StatementImportItem i
            where i.userId = :userId
              and i.accountId = :accountId
              and i.status = com.finora.api.statementimport.StatementImportItemStatus.IMPORTED
              and i.externalId in :externalIds
            """)
    List<String> findImportedExternalIds(@Param("userId") Long userId,
                                         @Param("accountId") Long accountId,
                                         @Param("externalIds") Collection<String> externalIds);

    /** Content fingerprints among the given ones that another batch has imported. */
    @Query("""
            select i.fingerprint from StatementImportItem i
            where i.userId = :userId
              and i.accountId = :accountId
              and i.batchId <> :batchId
              and i.status = com.finora.api.statementimport.StatementImportItemStatus.IMPORTED
              and i.fingerprint in :fingerprints
            """)
    List<String> findImportedFingerprints(@Param("userId") Long userId,
                                          @Param("accountId") Long accountId,
                                          @Param("batchId") Long batchId,
                                          @Param("fingerprints") Collection<String> fingerprints);

    /**
     * What the file said about the rows that other batches have imported,
     * within a range of original dates, each with the time its live
     * transaction was saved or changed (null when it has none). Rows of
     * another account come only when their transaction is now in this one.
     */
    @Query("""
            select i.originalType as originalType, i.originalAmount as originalAmount,
                   i.originalDate as originalDate, i.originalDescription as originalDescription,
                   i.externalId as externalId, i.accountId as accountId, t.updatedAt as savedAt
            from StatementImportItem i
            left join Transaction t on t.statementImportItemId = i.id
              and t.userId = i.userId and t.financiallyActive = true
            left join t.account a
            where i.userId = :userId
              and (i.accountId = :accountId or a.id = :accountId)
              and i.batchId <> :batchId
              and i.status = com.finora.api.statementimport.StatementImportItemStatus.IMPORTED
              and i.originalDate between :from and :to
            """)
    List<ImportedOriginal> findImportedOriginals(@Param("userId") Long userId,
                                                 @Param("accountId") Long accountId,
                                                 @Param("batchId") Long batchId,
                                                 @Param("from") LocalDate from,
                                                 @Param("to") LocalDate to);

    interface ImportedOriginal {
        TransactionType getOriginalType();

        BigDecimal getOriginalAmount();

        LocalDate getOriginalDate();

        String getOriginalDescription();

        String getExternalId();

        Long getAccountId();

        Instant getSavedAt();
    }

    long countByBatchIdAndStatus(Long batchId, StatementImportItemStatus status);

    /** Bulk lookup for transaction responses' import audit metadata. */
    List<StatementImportItem> findAllByUserIdAndIdIn(Long userId, Collection<Long> ids);
}
