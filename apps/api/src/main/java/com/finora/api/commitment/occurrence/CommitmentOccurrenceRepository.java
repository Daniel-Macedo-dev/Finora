package com.finora.api.commitment.occurrence;

import jakarta.persistence.LockModeType;
import java.time.LocalDate;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface CommitmentOccurrenceRepository extends JpaRepository<CommitmentOccurrence, Long> {

    Optional<CommitmentOccurrence> findByCommitmentIdAndScheduledDateAndUserId(
            Long commitmentId, LocalDate scheduledDate, Long userId);

    /** Claim for materialization/reversal: serializes every state transition. */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("""
            select o from CommitmentOccurrence o
            where o.commitment.id = :commitmentId
              and o.scheduledDate = :scheduledDate
              and o.userId = :userId
            """)
    Optional<CommitmentOccurrence> findByIdentityForUpdate(
            @Param("commitmentId") Long commitmentId,
            @Param("scheduledDate") LocalDate scheduledDate,
            @Param("userId") Long userId);

    List<CommitmentOccurrence> findAllByCommitmentIdAndUserIdAndScheduledDateBetween(
            Long commitmentId, Long userId, LocalDate from, LocalDate to);

    Page<CommitmentOccurrence> findAllByCommitmentIdAndUserIdOrderByScheduledDateDesc(
            Long commitmentId, Long userId, Pageable pageable);

    Optional<CommitmentOccurrence> findByTransactionIdAndUserId(Long transactionId, Long userId);

    Optional<CommitmentOccurrence> findByCardPurchaseIdAndUserId(Long cardPurchaseId, Long userId);

    /** Rows in one status, each with its definition loaded by the same query. */
    @Query("""
            select o from CommitmentOccurrence o
            join fetch o.commitment
            where o.userId = :userId
              and o.status = :status
            """)
    List<CommitmentOccurrence> findAllByUserIdAndStatus(@Param("userId") Long userId,
                                                        @Param("status") OccurrenceStatus status);

    /** Failures still owed: scheduled inside the start and the end of the bill. */
    default List<CommitmentOccurrence> findAllOpenFailures(Long userId) {
        return findAllByUserIdAndStatus(userId, OccurrenceStatus.FAILED).stream()
                .filter(o -> !o.getScheduledDate().isBefore(o.getCommitment().getStartDate())
                        && !o.getCommitment().endsBefore(o.getScheduledDate()))
                .toList();
    }

    /**
     * Every row that can influence a window overlay, across all of one user's
     * definitions in a single query: identity (scheduled) date inside the
     * window, or rescheduled into it (effective date inside the window).
     */
    @Query("""
            select o from CommitmentOccurrence o
            where o.userId = :userId
              and (o.scheduledDate between :from and :to
                   or o.effectiveDate between :from and :to)
            """)
    List<CommitmentOccurrence> findAllByUserTouchingWindow(@Param("userId") Long userId,
                                                           @Param("from") LocalDate from,
                                                           @Param("to") LocalDate to);

    /** The owner's entries that no longer count: a card purchase replaced them. */
    @Query("""
            select t.id from Transaction t
            where t.userId = :userId and t.financiallyActive = false
            """)
    Set<Long> findInactiveTransactionIds(@Param("userId") Long userId);

    /** All persisted occurrences of one user's definition (any window). */
    List<CommitmentOccurrence> findAllByCommitmentIdAndUserId(Long commitmentId, Long userId);

    boolean existsByCommitmentIdAndStatusIn(Long commitmentId, List<OccurrenceStatus> statuses);
}
