package com.finora.api.statementimport;

import com.finora.api.creditcard.payment.InvoicePayment;
import com.finora.api.creditcard.payment.InvoicePaymentRepository;
import com.finora.api.creditcard.payment.PaymentStatus;
import com.finora.api.statementimport.parser.Fingerprints;
import com.finora.api.statementimport.parser.TextNormalizer;
import com.finora.api.transaction.Transaction;
import com.finora.api.transaction.TransactionRepository;
import com.finora.api.transaction.TransactionType;
import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.stream.Collectors;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/**
 * Classifies every item of a batch against the user's existing data and the
 * rest of its own file — always in bulk, always owner-scoped.
 *
 * <ul>
 *   <li><b>EXACT_DUPLICATE</b> (blocked): the strong identity — external id
 *       (OFX FITID / mapped CSV id) — was already IMPORTED into the same
 *       account. Only strong identities block: content matches can be
 *       legitimate repetitions, so they never silently block.</li>
 *   <li><b>POSSIBLE_DUPLICATE</b> (user decides): something equal is already
 *       saved — same type, amount and canonical description within a
 *       {@value #DATE_WINDOW_DAYS}-day window of an existing live transaction,
 *       or, for a row without a strong id, the same content fingerprint imported
 *       by another batch, or the same original values (what the file said) as
 *       a row another batch has imported. An expense is also one when a card
 *       invoice payment of the same amount left the account within that
 *       window: a payment is not a transaction.</li>
 *   <li><b>DUPLICATE_WITHIN_FILE</b>: repeats an earlier row of the same
 *       upload (same external id or same content fingerprint). A row without a
 *       strong id gets it only when nothing equal is saved: how many times the
 *       file has it does not say how many are saved already.</li>
 * </ul>
 *
 * <p>What a batch has imported itself never counts as "already saved" for its
 * own rows, so confirming one of two equal rows does not turn the other one
 * into a question.
 */
@Service
public class DuplicateDetectionService {

    /** Possible-duplicate tolerance for settlement-date drift. */
    static final int DATE_WINDOW_DAYS = 3;

    private final TransactionRepository transactions;
    private final StatementImportItemRepository items;
    private final InvoicePaymentRepository payments;

    public DuplicateDetectionService(TransactionRepository transactions,
                                     StatementImportItemRepository items,
                                     InvoicePaymentRepository payments) {
        this.transactions = transactions;
        this.items = items;
        this.payments = payments;
    }

    /**
     * Classifies a stored batch again against what is saved now. The rows stay
     * locked until the new classes are committed, so another confirmation of
     * the same batch cannot have a row it just imported written over.
     *
     * <p>The destination account is read from the locked rows, never passed in:
     * an account change still being written when the caller arrived has
     * finished by the time the lock is granted.
     */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public void reclassify(Long userId, Long batchId) {
        List<StatementImportItem> locked = items.lockAllByBatchIdAndUserId(batchId, userId).stream()
                .sorted(Comparator.comparingInt(StatementImportItem::getSourceIndex))
                .toList();
        if (!locked.isEmpty()) {
            classify(userId, locked.getFirst().getAccountId(), locked);
        }
    }

    /**
     * Recomputes fingerprint and duplicate classification of a whole batch, in
     * file order (after parse, reparse, account change, item edit or before a
     * confirmation). Imported and undone rows keep what they have. An explicit
     * override was decided about the row as it was, so it is cleared when the
     * fingerprint (account, date, type, amount or canonical description) or the
     * classification changes, even if the same request also sent the override,
     * and when the row matches an invoice payment it did not match before.
     */
    public void classify(Long userId, Long accountId, List<StatementImportItem> batchItems) {
        List<StatementImportItem> candidates = batchItems.stream()
                .filter(item -> item.getStatus() == StatementImportItemStatus.READY
                        || item.getStatus() == StatementImportItemStatus.INVALID
                        || item.getStatus() == StatementImportItemStatus.FAILED
                        || item.getStatus() == StatementImportItemStatus.SKIPPED)
                .toList();
        for (StatementImportItem item : candidates) {
            String before = item.getFingerprint();
            if (item.getType() != null && item.getAmount() != null
                    && item.getPostedDate() != null) {
                item.setFingerprint(Fingerprints.contentFingerprint(
                        userId, accountId, item.getPostedDate(), item.getType(),
                        item.getAmount(), item.getNormalizedDescription()));
            } else {
                item.setFingerprint(null);
            }
            if (!Objects.equals(before, item.getFingerprint())) {
                item.setDuplicateOverride(false);
            }
        }

        Map<Long, DuplicateStatus> classification = new HashMap<>();
        Map<Long, Long> matchedTransaction = new HashMap<>();
        Map<Long, Long> matchedPayment = new HashMap<>();

        markWithinFile(batchItems, classification);
        markExactDuplicates(userId, accountId, candidates, classification);
        markPossibleDuplicates(userId, accountId, batchItems, candidates, classification,
                matchedTransaction, matchedPayment);

        for (StatementImportItem item : candidates) {
            DuplicateStatus status = classification.getOrDefault(item.getId(),
                    DuplicateStatus.UNIQUE);
            if (item.getDuplicateStatus() != status) {
                item.setDuplicateStatus(status);
                item.setDuplicateOverride(false);
            }
            item.setMatchedTransactionId(matchedTransaction.get(item.getId()));
            Long payment = matchedPayment.get(item.getId());
            if (payment != null && !payment.equals(item.getMatchedPaymentId())) {
                item.setDuplicateOverride(false);
            }
            item.setMatchedPaymentId(payment);
        }
    }

    /** Later copies of an identity already seen in the same file. */
    private void markWithinFile(List<StatementImportItem> batchItems,
                                Map<Long, DuplicateStatus> classification) {
        Set<String> seenExternal = new HashSet<>();
        Set<String> seenFingerprint = new HashSet<>();
        for (StatementImportItem item : batchItems) {
            if (item.getExternalId() != null) {
                if (!seenExternal.add(item.getExternalId())) {
                    classification.put(item.getId(), DuplicateStatus.DUPLICATE_WITHIN_FILE);
                }
            } else if (item.getFingerprint() != null
                    && !seenFingerprint.add(item.getFingerprint())) {
                classification.put(item.getId(), DuplicateStatus.DUPLICATE_WITHIN_FILE);
            }
        }
    }

    /** Strong identity already imported into this account (blocked). */
    private void markExactDuplicates(Long userId, Long accountId,
                                     List<StatementImportItem> candidates,
                                     Map<Long, DuplicateStatus> classification) {
        List<String> externalIds = candidates.stream()
                .map(StatementImportItem::getExternalId)
                .filter(Objects::nonNull)
                .distinct()
                .toList();
        if (externalIds.isEmpty()) {
            return;
        }
        Set<String> imported = new HashSet<>(
                items.findImportedExternalIds(userId, accountId, externalIds));
        if (imported.isEmpty()) {
            return;
        }
        for (StatementImportItem item : candidates) {
            if (item.getExternalId() != null && imported.contains(item.getExternalId())) {
                classification.put(item.getId(), DuplicateStatus.EXACT_DUPLICATE);
            }
        }
    }

    /**
     * Content matches that require a human decision: never auto-blocked,
     * never auto-merged. The whole candidate transaction pool is loaded in
     * one query over the padded statement date range.
     */
    private void markPossibleDuplicates(Long userId, Long accountId,
                                        List<StatementImportItem> batchItems,
                                        List<StatementImportItem> candidates,
                                        Map<Long, DuplicateStatus> classification,
                                        Map<Long, Long> matchedTransaction,
                                        Map<Long, Long> matchedPayment) {
        // A row without a strong id is compared with what is saved even when
        // it repeats an earlier row of the file.
        List<StatementImportItem> open = candidates.stream()
                .filter(item -> item.getExternalId() == null
                        || !classification.containsKey(item.getId()))
                .filter(item -> item.getFingerprint() != null)
                .toList();
        if (open.isEmpty()) {
            return;
        }

        // Fingerprints already imported without a strong id (e.g. overlapping
        // statement periods re-exported by the bank).
        Set<String> importedFingerprints = new HashSet<>(items.findImportedFingerprints(
                userId, accountId, batchItems.getFirst().getBatchId(),
                open.stream().map(StatementImportItem::getFingerprint).distinct().toList()));
        for (StatementImportItem item : open) {
            if (item.getExternalId() == null
                    && importedFingerprints.contains(item.getFingerprint())) {
                classification.put(item.getId(), DuplicateStatus.POSSIBLE_DUPLICATE);
            }
        }
        markImportedOriginals(userId, accountId, batchItems.getFirst().getBatchId(), open,
                classification);

        LocalDate min = null;
        LocalDate max = null;
        for (StatementImportItem item : open) {
            LocalDate date = item.getPostedDate();
            min = min == null || date.isBefore(min) ? date : min;
            max = max == null || date.isAfter(max) ? date : max;
        }
        List<Transaction> pool =
                transactions.findAllByUserIdAndAccountIdAndFinanciallyActiveTrueAndOccurredOnBetween(
                        userId, accountId,
                        min.minusDays(DATE_WINDOW_DAYS), max.plusDays(DATE_WINDOW_DAYS));
        // Group the pool by (type, amount, canonical description), leaving out
        // what this batch generated itself.
        Set<Long> ownItemIds = batchItems.stream()
                .map(StatementImportItem::getId)
                .collect(Collectors.toCollection(HashSet::new));
        Map<String, List<Transaction>> byIdentity = new HashMap<>();
        for (Transaction transaction : pool) {
            if (ownItemIds.contains(transaction.getStatementImportItemId())) {
                continue;
            }
            byIdentity.computeIfAbsent(identityKey(transaction), k -> new ArrayList<>())
                    .add(transaction);
        }
        for (StatementImportItem item : open) {
            List<Transaction> matches = byIdentity.get(identityKey(item));
            if (matches == null) {
                continue;
            }
            Transaction best = null;
            for (Transaction match : matches) {
                long distance = Math.abs(
                        match.getOccurredOn().toEpochDay() - item.getPostedDate().toEpochDay());
                if (distance <= DATE_WINDOW_DAYS
                        && (best == null || distance < Math.abs(best.getOccurredOn().toEpochDay()
                                - item.getPostedDate().toEpochDay()))) {
                    best = match;
                }
            }
            if (best != null) {
                classification.put(item.getId(), DuplicateStatus.POSSIBLE_DUPLICATE);
                matchedTransaction.put(item.getId(), best.getId());
            }
        }

        // An equal transaction wins: its row does not use up a payment.
        List<StatementImportItem> unexplained = open.stream()
                .filter(item -> item.getType() == TransactionType.EXPENSE
                        && !matchedTransaction.containsKey(item.getId()))
                .toList();
        if (unexplained.isEmpty()) {
            return;
        }
        // What a row of this batch was imported over stays answered for.
        Set<Long> answered = batchItems.stream()
                .filter(item -> item.getStatus() == StatementImportItemStatus.IMPORTED)
                .map(StatementImportItem::getMatchedPaymentId)
                .collect(Collectors.toSet());
        List<InvoicePayment> paid = payments
                .findAllByUserIdAndAccountIdAndStatusAndPaidOnBetween(userId, accountId,
                        PaymentStatus.COMPLETED,
                        min.minusDays(DATE_WINDOW_DAYS), max.plusDays(DATE_WINDOW_DAYS))
                .stream()
                .filter(payment -> !answered.contains(payment.getId()))
                .toList();
        matchPayments(unexplained, paid).forEach((itemId, paymentId) -> {
            classification.put(itemId, DuplicateStatus.POSSIBLE_DUPLICATE);
            matchedPayment.put(itemId, paymentId);
        });
    }

    /** A payment a row can be: same amount, inside the date window. */
    private record Reach(Long itemId, int sourceIndex, Long paymentId, long days) {
    }

    /**
     * Gives each payment to at most one row, as {@code itemId -> paymentId}.
     * The nearest dates go first (then file order). A row left without one
     * then takes it where an earlier choice has another payment to move to, so
     * no row goes unasked while there is a payment for it.
     */
    private static Map<Long, Long> matchPayments(List<StatementImportItem> rows,
                                                 List<InvoicePayment> paid) {
        List<Reach> reaches = new ArrayList<>();
        for (StatementImportItem row : rows) {
            for (InvoicePayment payment : paid) {
                long days = Math.abs(
                        payment.getPaidOn().toEpochDay() - row.getPostedDate().toEpochDay());
                if (days <= DATE_WINDOW_DAYS
                        && payment.getAmount().compareTo(row.getAmount()) == 0) {
                    reaches.add(new Reach(row.getId(), row.getSourceIndex(), payment.getId(), days));
                }
            }
        }
        reaches.sort(Comparator.comparingLong(Reach::days)
                .thenComparingInt(Reach::sourceIndex)
                .thenComparing(Reach::paymentId));

        Map<Long, Long> itemByPayment = new HashMap<>();
        Set<Long> matched = new HashSet<>();
        Map<Long, List<Long>> reachable = new LinkedHashMap<>();
        for (Reach reach : reaches) {
            reachable.computeIfAbsent(reach.itemId(), k -> new ArrayList<>()).add(reach.paymentId());
            if (!matched.contains(reach.itemId())
                    && itemByPayment.putIfAbsent(reach.paymentId(), reach.itemId()) == null) {
                matched.add(reach.itemId());
            }
        }
        for (Long itemId : reachable.keySet()) {
            if (!matched.contains(itemId)) {
                takePayment(itemId, reachable, itemByPayment, new HashSet<>());
            }
        }
        return itemByPayment.entrySet().stream()
                .collect(Collectors.toMap(Map.Entry::getValue, Map.Entry::getKey));
    }

    /** Augmenting path: holders move along to free a payment for this row. */
    private static boolean takePayment(Long itemId, Map<Long, List<Long>> reachable,
                                       Map<Long, Long> itemByPayment, Set<Long> tried) {
        for (Long paymentId : reachable.get(itemId)) {
            if (!tried.add(paymentId)) {
                continue;
            }
            Long holder = itemByPayment.get(paymentId);
            if (holder == null || takePayment(holder, reachable, itemByPayment, tried)) {
                itemByPayment.put(paymentId, itemId);
                return true;
            }
        }
        return false;
    }

    /**
     * A row edited before it was imported is saved with the edited values, so
     * rows without a strong id are also compared by what the files said:
     * original type, amount, date and canonical description.
     */
    private void markImportedOriginals(Long userId, Long accountId, Long batchId,
                                       List<StatementImportItem> open,
                                       Map<Long, DuplicateStatus> classification) {
        Map<Long, String> keys = new HashMap<>();
        LocalDate min = null;
        LocalDate max = null;
        for (StatementImportItem item : open) {
            String key = item.getExternalId() != null ? null : originalKey(item.getOriginalType(),
                    item.getOriginalAmount(), item.getOriginalDate(),
                    item.getOriginalDescription());
            if (key == null) {
                continue;
            }
            keys.put(item.getId(), key);
            LocalDate date = item.getOriginalDate();
            min = min == null || date.isBefore(min) ? date : min;
            max = max == null || date.isAfter(max) ? date : max;
        }
        if (keys.isEmpty()) {
            return;
        }
        Set<String> imported = items.findImportedOriginals(userId, accountId, batchId, min, max)
                .stream()
                .map(row -> originalKey(row.getOriginalType(), row.getOriginalAmount(),
                        row.getOriginalDate(), row.getOriginalDescription()))
                .filter(Objects::nonNull)
                .collect(Collectors.toSet());
        keys.forEach((id, key) -> {
            if (imported.contains(key)) {
                classification.put(id, DuplicateStatus.POSSIBLE_DUPLICATE);
            }
        });
    }

    /** {@code null} when the originals are incomplete: nothing to compare. */
    private static String originalKey(TransactionType type, BigDecimal amount, LocalDate date,
                                      String description) {
        if (type == null || amount == null || date == null || description == null) {
            return null;
        }
        return type.name() + '|' + amount.stripTrailingZeros().toPlainString() + '|' + date + '|'
                + TextNormalizer.canonical(description);
    }

    private static String identityKey(Transaction transaction) {
        return transaction.getType().name() + '|'
                + transaction.getAmount().stripTrailingZeros().toPlainString() + '|'
                + TextNormalizer.canonical(transaction.getDescription());
    }

    private static String identityKey(StatementImportItem item) {
        return item.getType().name() + '|'
                + item.getAmount().stripTrailingZeros().toPlainString() + '|'
                + item.getNormalizedDescription();
    }
}
