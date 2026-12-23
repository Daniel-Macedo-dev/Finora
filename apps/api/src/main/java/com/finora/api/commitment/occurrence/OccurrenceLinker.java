package com.finora.api.commitment.occurrence;

import com.finora.api.category.CategoryType;
import com.finora.api.commitment.Commitment;
import com.finora.api.commitment.CommitmentRepository;
import com.finora.api.commitment.occurrence.OccurrenceEntryMatcher.EntrySource;
import com.finora.api.common.error.BusinessRuleException;
import com.finora.api.common.error.NotFoundException;
import com.finora.api.common.money.CurrencyCode;
import com.finora.api.creditcard.purchase.CardPurchase;
import com.finora.api.creditcard.purchase.PurchaseStatus;
import com.finora.api.transaction.Transaction;
import com.finora.api.transaction.TransactionRepository;
import jakarta.persistence.EntityManager;
import jakarta.persistence.LockModeType;
import java.time.Clock;
import java.time.LocalDate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * The transactional core of linking. The bill and the occurrence are claimed
 * under the same locks as materialization, then the entry row is locked so it
 * cannot be deleted or cancelled underneath. Nothing on the entry is written.
 */
@Service
public class OccurrenceLinker {

    private final CommitmentRepository commitments;
    private final CommitmentOccurrenceRepository occurrences;
    private final OccurrenceMaterializer materializer;
    private final TransactionRepository transactions;
    private final EntityManager entityManager;
    private final Clock clock;

    OccurrenceLinker(CommitmentRepository commitments,
                     CommitmentOccurrenceRepository occurrences,
                     OccurrenceMaterializer materializer,
                     TransactionRepository transactions,
                     EntityManager entityManager,
                     Clock clock) {
        this.commitments = commitments;
        this.occurrences = occurrences;
        this.materializer = materializer;
        this.transactions = transactions;
        this.entityManager = entityManager;
        this.clock = clock;
    }

    @Transactional
    public CommitmentOccurrence link(Long userId, Long commitmentId, LocalDate scheduledDate,
                                     Long transactionId, Long cardPurchaseId) {
        if ((transactionId == null) == (cardPurchaseId == null)) {
            throw new BusinessRuleException("OCCURRENCE_LINK_ENTRY_REQUIRED",
                    "Escolha um único lançamento para vincular.");
        }
        Commitment commitment = commitments.findByIdAndUserIdForUpdate(commitmentId, userId)
                .orElseThrow(() -> new NotFoundException("Compromisso", commitmentId));
        CommitmentOccurrence occurrence = materializer.claim(userId, commitment, scheduledDate);
        switch (occurrence.getStatus()) {
            case MATERIALIZED -> throw new BusinessRuleException("OCCURRENCE_ALREADY_MATERIALIZED",
                    "Esta ocorrência já está lançada.");
            case SKIPPED -> throw new BusinessRuleException("OCCURRENCE_SKIPPED",
                    "Esta ocorrência foi pulada. Reative-a antes de vincular.");
            case REVERSED -> throw new BusinessRuleException("OCCURRENCE_REVERSED",
                    "Esta ocorrência foi estornada.");
            case SCHEDULED, FAILED -> { /* linkable */ }
        }
        if (transactionId != null) {
            Transaction entry = transactions.findByIdAndUserIdForUpdate(transactionId, userId)
                    .orElseThrow(() -> new NotFoundException("Transação", transactionId));
            check(commitment, occurrence, EntrySource.TRANSACTION, null,
                    CategoryType.valueOf(entry.getType().name()), entry.getCurrency(),
                    entry.getOccurredOn(), entry.isFinanciallyActive(),
                    entry.getCommitmentId() != null
                            || occurrences.findByTransactionIdAndUserId(transactionId, userId)
                                    .isPresent());
        } else {
            // The owner is part of the locking query: no one else's row is locked.
            CardPurchase entry = entityManager.createQuery("""
                            select p from CardPurchase p
                            where p.id = :id and p.userId = :userId
                            """, CardPurchase.class)
                    .setParameter("id", cardPurchaseId)
                    .setParameter("userId", userId)
                    .setLockMode(LockModeType.PESSIMISTIC_WRITE)
                    .getResultStream()
                    .findFirst()
                    .orElseThrow(() -> new NotFoundException("Compra", cardPurchaseId));
            check(commitment, occurrence, EntrySource.CARD_PURCHASE, entry.getCard().getId(),
                    CategoryType.EXPENSE, entry.getCard().getCurrency(), entry.getPurchaseDate(),
                    entry.getStatus() == PurchaseStatus.ACTIVE,
                    entry.getCommitmentId() != null
                            || occurrences.findByCardPurchaseIdAndUserId(cardPurchaseId, userId)
                                    .isPresent()
                            // Converted from an entry that already settles a bill.
                            || entry.getLegacyTransactionId() != null
                            && occurrences.findByTransactionIdAndUserId(
                                    entry.getLegacyTransactionId(), userId).isPresent());
        }
        occurrence.markLinked(transactionId, cardPurchaseId, clock.instant());
        occurrences.flush();
        return occurrence;
    }

    @Transactional
    public CommitmentOccurrence unlink(Long userId, Long commitmentId, LocalDate scheduledDate) {
        // Bill before occurrence. An absent or foreign bill locks nothing and
        // is answered by the occurrence lookup below.
        commitments.findByIdAndUserIdForUpdate(commitmentId, userId);
        CommitmentOccurrence occurrence = occurrences
                .findByIdentityForUpdate(commitmentId, scheduledDate, userId)
                .orElseThrow(() -> new NotFoundException("Ocorrência", commitmentId));
        if (!occurrence.isLinked()) {
            throw new BusinessRuleException("OCCURRENCE_NOT_LINKED",
                    "Esta ocorrência não está vinculada a um lançamento.");
        }
        occurrence.unlink();
        // The response is built outside this transaction.
        occurrence.getCommitment().getId();
        return occurrence;
    }

    private static void check(Commitment commitment, CommitmentOccurrence occurrence,
                              EntrySource source, Long cardId, CategoryType kind,
                              CurrencyCode currency, LocalDate date, boolean active,
                              boolean taken) {
        if (taken) {
            throw new BusinessRuleException("OCCURRENCE_LINK_ENTRY_TAKEN",
                    "Este lançamento já está ligado a um recorrente.");
        }
        if (!OccurrenceEntryMatcher.fitsTarget(commitment, source, cardId)
                || kind != commitment.getCategory().getType()) {
            throw new BusinessRuleException("OCCURRENCE_LINK_KIND_MISMATCH",
                    "O tipo deste lançamento não corresponde ao recorrente.");
        }
        if (currency != commitment.getCurrency()) {
            throw new BusinessRuleException("OCCURRENCE_LINK_CURRENCY_MISMATCH",
                    "A moeda deste lançamento é diferente da do recorrente.");
        }
        if (!active) {
            throw new BusinessRuleException("OCCURRENCE_LINK_ENTRY_INACTIVE",
                    "Este lançamento não está mais ativo.");
        }
        if (!OccurrenceEntryMatcher.withinWindow(occurrence.getEffectiveDate(), date)) {
            throw new BusinessRuleException("OCCURRENCE_LINK_DATE_OUT_OF_RANGE",
                    "O lançamento está a mais de 31 dias da data desta ocorrência.");
        }
    }
}
