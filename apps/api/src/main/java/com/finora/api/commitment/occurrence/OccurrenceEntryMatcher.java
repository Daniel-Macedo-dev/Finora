package com.finora.api.commitment.occurrence;

import com.finora.api.category.CategoryType;
import com.finora.api.commitment.Commitment;
import com.finora.api.commitment.CommitmentCadence;
import com.finora.api.commitment.RecurrenceTarget;
import com.finora.api.common.money.CurrencyCode;
import jakarta.persistence.EntityManager;
import java.math.BigDecimal;
import java.time.LocalDate;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import org.springframework.stereotype.Component;

/**
 * The one rule for "which recorded entry may be this bill", shared by the link
 * endpoints and the due events.
 */
@Component
public class OccurrenceEntryMatcher {

    static final int CANDIDATE_DAYS = 31;
    private static final int LIKELY_DAYS = 7;
    /** Well short of the next weekly period, still covering a weekend. */
    private static final int LIKELY_DAYS_WEEKLY = 3;

    public enum EntrySource {
        TRANSACTION,
        CARD_PURCHASE
    }

    /** An entry the owner recorded that no occurrence is tied to yet. */
    public record Entry(EntrySource source, Long id, Long cardId, CategoryType kind,
                        String description, LocalDate date, BigDecimal amount,
                        CurrencyCode currency) {
    }

    private final EntityManager entityManager;

    OccurrenceEntryMatcher(EntityManager entityManager) {
        this.entityManager = entityManager;
    }

    /**
     * Every free, financially active, not app-posted entry of one owner that
     * could serve an occurrence effective between {@code from} and {@code to}.
     * Two queries, whatever the number of occurrences.
     */
    public List<Entry> freeEntries(Long userId, LocalDate from, LocalDate to) {
        LocalDate start = from.minusDays(CANDIDATE_DAYS);
        LocalDate end = to.plusDays(CANDIDATE_DAYS);
        List<Entry> entries = new ArrayList<>();
        entityManager.createQuery("""
                        select t.id, t.type, t.description, t.occurredOn, t.amount, t.currency
                        from Transaction t
                        where t.userId = :userId and t.commitmentId is null
                          and t.financiallyActive = true
                          and t.occurredOn between :start and :end
                          and not exists (select o.id from CommitmentOccurrence o
                                          where o.transactionId = t.id)
                        """, Object[].class)
                .setParameter("userId", userId)
                .setParameter("start", start)
                .setParameter("end", end)
                .getResultList()
                .forEach(row -> entries.add(new Entry(EntrySource.TRANSACTION, (Long) row[0],
                        null, CategoryType.valueOf(row[1].toString()), (String) row[2],
                        (LocalDate) row[3], (BigDecimal) row[4], (CurrencyCode) row[5])));
        entityManager.createQuery("""
                        select p.id, p.card.id, p.description, p.purchaseDate, p.totalAmount,
                               p.card.currency
                        from CardPurchase p
                        where p.userId = :userId and p.commitmentId is null
                          and p.status = com.finora.api.creditcard.purchase.PurchaseStatus.ACTIVE
                          and p.purchaseDate between :start and :end
                          and not exists (select o.id from CommitmentOccurrence o
                                          where o.cardPurchaseId = p.id
                                             or o.transactionId = p.legacyTransactionId)
                        """, Object[].class)
                .setParameter("userId", userId)
                .setParameter("start", start)
                .setParameter("end", end)
                .getResultList()
                .forEach(row -> entries.add(new Entry(EntrySource.CARD_PURCHASE, (Long) row[0],
                        (Long) row[1], CategoryType.EXPENSE, (String) row[2],
                        (LocalDate) row[3], (BigDecimal) row[4], (CurrencyCode) row[5])));
        return entries;
    }

    /** The entries this occurrence may be linked to: likely ones first, then nearest. */
    public List<Entry> candidates(Commitment commitment, LocalDate effectiveDate,
                                  List<Entry> freeEntries) {
        return freeEntries.stream()
                .filter(entry -> fitsTarget(commitment, entry.source(), entry.cardId()))
                .filter(entry -> entry.kind() == commitment.getCategory().getType())
                .filter(entry -> entry.currency() == commitment.getCurrency())
                .filter(entry -> withinWindow(effectiveDate, entry.date()))
                .sorted(Comparator
                        .comparing((Entry entry) -> !likely(commitment, effectiveDate, entry))
                        .thenComparingLong(entry -> distance(effectiveDate, entry.date()))
                        .thenComparing(Entry::id))
                .toList();
    }

    /** Exact same amount, close to the effective date. */
    public boolean likely(Commitment commitment, LocalDate effectiveDate, Entry entry) {
        int days = commitment.getCadence() == CommitmentCadence.WEEKLY
                ? LIKELY_DAYS_WEEKLY
                : LIKELY_DAYS;
        return entry.amount().compareTo(commitment.getAmount()) == 0
                && distance(effectiveDate, entry.date()) <= days;
    }

    static boolean withinWindow(LocalDate effectiveDate, LocalDate entryDate) {
        return distance(effectiveDate, entryDate) <= CANDIDATE_DAYS;
    }

    /** A card bill is paid by a purchase on that card; any other by a transaction. */
    static boolean fitsTarget(Commitment commitment, EntrySource source, Long cardId) {
        if (commitment.getTargetKind() == RecurrenceTarget.CREDIT_CARD_PURCHASE) {
            return source == EntrySource.CARD_PURCHASE
                    && commitment.getCreditCard().getId().equals(cardId);
        }
        return source == EntrySource.TRANSACTION;
    }

    private static long distance(LocalDate from, LocalDate to) {
        return Math.abs(ChronoUnit.DAYS.between(from, to));
    }
}
