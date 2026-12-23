package com.finora.api.commitment;

import jakarta.persistence.LockModeType;
import java.util.List;
import java.util.Optional;
import org.springframework.data.jpa.repository.EntityGraph;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface CommitmentRepository extends JpaRepository<Commitment, Long> {

    List<Commitment> findAllByUserIdOrderByActiveDescDescriptionAsc(Long userId);

    /**
     * With the category, which every caller that walks the definitions reads,
     * and the card, which the forecast reads for each card bill.
     */
    @EntityGraph(attributePaths = {"category", "creditCard"})
    List<Commitment> findAllByUserIdAndActiveTrue(Long userId);

    Optional<Commitment> findByIdAndUserId(Long id, Long userId);

    /**
     * The bill, locked: every transaction that writes a bill or its occurrences
     * loads it through here first, so they wait for each other and each one
     * reads what the previous one committed. Lock order: bill, then occurrence,
     * then card or entry. Not usable in a read-only transaction.
     */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select c from Commitment c where c.id = :id and c.userId = :userId")
    Optional<Commitment> findByIdAndUserIdForUpdate(@Param("id") Long id,
                                                    @Param("userId") Long userId);

    /** Definitions the due processor executes for one user. */
    @Query("""
            select c from Commitment c
            where c.userId = :userId
              and c.active = true
              and c.executionMode = com.finora.api.commitment.ExecutionMode.AUTOMATIC
              and c.targetKind <> com.finora.api.commitment.RecurrenceTarget.PROJECTION_ONLY
            """)
    List<Commitment> findAllAutomaticForUser(@Param("userId") Long userId);

    /** Users that currently have automatic recurring work to scan. */
    @Query("""
            select distinct c.userId from Commitment c
            where c.active = true
              and c.executionMode = com.finora.api.commitment.ExecutionMode.AUTOMATIC
              and c.targetKind <> com.finora.api.commitment.RecurrenceTarget.PROJECTION_ONLY
            """)
    List<Long> findUserIdsWithAutomaticDefinitions();
}
