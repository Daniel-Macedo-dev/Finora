package com.finora.api.statementimport;

import com.finora.api.creditcard.payment.InvoicePayment;
import com.finora.api.creditcard.payment.InvoicePaymentRepository;
import com.finora.api.creditcard.payment.PaymentStatus;
import com.finora.api.statementimport.StatementImportItemRepository.ImportedOriginal;
import com.finora.api.statementimport.parser.Fingerprints;
import com.finora.api.statementimport.parser.TextNormalizer;
import com.finora.api.transaction.Transaction;
import com.finora.api.transaction.TransactionRepository;
import com.finora.api.transaction.TransactionType;
import java.math.BigDecimal;
import java.time.Instant;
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
import java.util.function.BinaryOperator;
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
 *       a row another batch has imported, when at least one of the two has no
 *       strong id. An expense is also one when a card invoice payment of the
 *       same amount left the account within that window: a payment is not a
 *       transaction.</li>
 *   <li><b>DUPLICATE_WITHIN_FILE</b>: repeats an earlier row of the same
 *       upload (same external id or same content fingerprint), only when nothing
 *       equal is saved: how many times the file has it does not say how many
 *       are saved already.</li>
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
     * when the row matches a transaction or an invoice payment it did not
     * match before, and when something equal was saved or changed after the
     * row was last written.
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
            Long transaction = matchedTransaction.get(item.getId());
            Long payment = matchedPayment.get(item.getId());
            if (transaction != null && !transaction.equals(item.getMatchedTransactionId())
                    || payment != null && !payment.equals(item.getMatchedPaymentId())) {
                item.setDuplicateOverride(false);
            }
            item.setMatchedTransactionId(transaction);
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
        // Every row that is not blocked is compared with what is saved, even
        // when it repeats an earlier row of the file.
        List<StatementImportItem> open = candidates.stream()
                .filter(item -> classification.get(item.getId()) != DuplicateStatus.EXACT_DUPLICATE)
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
        Map<Long, List<ImportedOriginal>> sameOriginals = findSameOriginals(userId, accountId,
                batchItems.getFirst().getBatchId(), open);
        Set<String> savedLines = open.stream()
                // One saved on another account only dates an answer: it asks nothing.
                .filter(item -> sameOriginals.getOrDefault(item.getId(), List.of()).stream()
                        .anyMatch(source -> accountId.equals(source.getAccountId())))
                .map(DuplicateDetectionService::lineValues)
                .collect(Collectors.toSet());
        // The repeats of a bank line ask with it, before payments are given out.
        open.stream()
                .filter(item -> savedLines.contains(lineValues(item)))
                .forEach(item -> classification.put(item.getId(),
                        DuplicateStatus.POSSIBLE_DUPLICATE));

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
        Comparator<Transaction> lastSaved = Comparator.comparing(Transaction::getUpdatedAt)
                .thenComparing(Transaction::getId);
        // The same over all rows of a bank line with the same values.
        Map<String, Transaction> lineMatch = new HashMap<>();
        for (StatementImportItem item : open) {
            List<Transaction> matches = byIdentity.get(identityKey(item));
            if (matches == null) {
                continue;
            }
            matches.stream()
                    .filter(match -> daysApart(match.getOccurredOn(), item) <= DATE_WINDOW_DAYS)
                    // The one saved or changed last: what is saved after an
                    // answer becomes the match. The same on every run while
                    // nothing is saved, so the answer holds.
                    .max(lastSaved)
                    .ifPresent(best -> {
                        classification.put(item.getId(), DuplicateStatus.POSSIBLE_DUPLICATE);
                        matchedTransaction.put(item.getId(), best.getId());
                        lineMatch.merge(lineValues(item), best, BinaryOperator.maxBy(lastSaved));
                    });
        }

        List<InvoicePayment> paid = payments.findAllByUserIdAndAccountIdAndStatusAndPaidOnBetween(
                userId, accountId, PaymentStatus.COMPLETED,
                min.minusDays(DATE_WINDOW_DAYS), max.plusDays(DATE_WINDOW_DAYS));
        // Read before outdated answers are cleared: such a row asks again, and
        // what it refused still goes on to the next equal row in this count.
        Set<String> refusals = candidates.stream()
                .filter(item -> item.isIncluded() && item.isDuplicateOverride()
                        && item.getMatchedPaymentId() != null)
                .map(item -> refusal(item, item.getMatchedPaymentId()))
                .collect(Collectors.toSet());
        clearOutdatedAnswers(open, lineMatch, paid, sameOriginals);
        markInvoicePayments(refusals, open, paid, classification, matchedTransaction,
                matchedPayment);
        markRepeatedBankLines(open, lineMatch, classification, matchedTransaction,
                matchedPayment);
    }

    /**
     * An answer is outdated when something equal to its row was saved or
     * changed after the row was last written. What counts is what equals any
     * open row of its bank line, whatever that row's values: a transaction, an
     * invoice payment or what another import saved from the same original
     * values, wherever an edit moved it.
     */
    private static void clearOutdatedAnswers(List<StatementImportItem> open,
                                             Map<String, Transaction> lineMatch,
                                             List<InvoicePayment> paid,
                                             Map<Long, List<ImportedOriginal>> sameOriginals) {
        Map<String, Instant> savedAt = new HashMap<>();
        for (StatementImportItem item : open) {
            Transaction match = lineMatch.get(lineValues(item));
            if (match != null) {
                keepLatest(savedAt, item, match.getUpdatedAt());
            }
            if (item.getType() == TransactionType.EXPENSE) {
                paid.stream()
                        .filter(payment -> canBe(item, payment))
                        .forEach(payment -> keepLatest(savedAt, item, payment.getUpdatedAt()));
            }
            sameOriginals.getOrDefault(item.getId(), List.of()).stream()
                    .map(ImportedOriginal::getSavedAt)
                    .filter(Objects::nonNull)
                    .forEach(saved -> keepLatest(savedAt, item, saved));
        }
        for (StatementImportItem item : open) {
            Instant saved = savedAt.get(line(item));
            if (saved != null && saved.isAfter(item.getUpdatedAt())) {
                item.setDuplicateOverride(false);
            }
        }
    }

    private static void keepLatest(Map<String, Instant> savedAt, StatementImportItem item,
                                   Instant saved) {
        savedAt.merge(line(item), saved, BinaryOperator.maxBy(Comparator.naturalOrder()));
    }

    /**
     * A row that repeats a bank line, with its type and amount, asks about
     * what any row of that line matched: skipping that one must not save the
     * repeat.
     */
    private static void markRepeatedBankLines(List<StatementImportItem> open,
                                              Map<String, Transaction> lineMatch,
                                              Map<Long, DuplicateStatus> classification,
                                              Map<Long, Long> matchedTransaction,
                                              Map<Long, Long> matchedPayment) {
        Map<String, Long> payments = new HashMap<>();
        for (StatementImportItem item : open) {
            Long payment = matchedPayment.get(item.getId());
            if (payment != null) {
                payments.putIfAbsent(lineValues(item), payment);
            }
        }
        for (StatementImportItem item : open) {
            if (item.getStatus() == StatementImportItemStatus.INVALID
                    || matchedTransaction.containsKey(item.getId())
                    || matchedPayment.containsKey(item.getId())) {
                continue;
            }
            Transaction transaction = lineMatch.get(lineValues(item));
            Long payment = payments.get(lineValues(item));
            if (transaction != null) {
                matchedTransaction.put(item.getId(), transaction.getId());
            } else if (payment != null) {
                matchedPayment.put(item.getId(), payment);
            } else {
                continue;
            }
            classification.put(item.getId(), DuplicateStatus.POSSIBLE_DUPLICATE);
        }
    }

    /**
     * An expense can be a card invoice payment, which leaves no transaction.
     * An equal transaction wins, and a row that cannot be saved takes no part.
     *
     * <p>A payment answers for one row, or for the rows of one bank line, and
     * rows nothing else asks about choose first. Refusing it ("import anyway")
     * keeps it there without using it up, so the next equal row is asked about
     * it. A bank line already answered for spends none. The answer of a skipped
     * row refuses nothing. A row that asks about a payment goes on asking while
     * it can be that payment, the person does not answer it and its bank line
     * has an included row without an answer.
     */
    private static void markInvoicePayments(Set<String> refusals,
                                            List<StatementImportItem> open,
                                            List<InvoicePayment> paid,
                                            Map<Long, DuplicateStatus> classification,
                                            Map<Long, Long> matchedTransaction,
                                            Map<Long, Long> matchedPayment) {
        List<StatementImportItem> payable = open.stream()
                .filter(item -> item.getType() == TransactionType.EXPENSE
                        && item.getStatus() != StatementImportItemStatus.INVALID
                        && !matchedTransaction.containsKey(item.getId()))
                .toList();
        // What needs no payment spent: a transaction or a refused payment
        // already answers for these values of the line.
        Set<String> answered = open.stream()
                .filter(item -> matchedTransaction.containsKey(item.getId()))
                .map(DuplicateDetectionService::lineValues)
                .collect(Collectors.toCollection(HashSet::new));
        Map<Long, Long> paymentByItem = new HashMap<>();
        for (StatementImportItem item : payable) {
            paid.stream()
                    .filter(payment -> canBe(item, payment)
                            && refusals.contains(refusal(item, payment.getId())))
                    // Of several refused on the line, the one this row shows.
                    .min(Comparator
                            .comparing((InvoicePayment payment) ->
                                    !payment.getId().equals(item.getMatchedPaymentId()))
                            .thenComparing(InvoicePayment::getId))
                    .ifPresent(payment -> {
                        paymentByItem.put(item.getId(), payment.getId());
                        answered.add(lineValues(item));
                    });
        }
        // A bank line with such a row spends none, whatever its other rows say.
        Set<String> covered = open.stream()
                .filter(item -> answered.contains(lineValues(item)))
                .map(DuplicateDetectionService::line)
                .collect(Collectors.toSet());
        List<StatementImportItem> unasked = new ArrayList<>();
        List<StatementImportItem> asked = new ArrayList<>();
        for (StatementImportItem item : payable) {
            if (!covered.contains(line(item))) {
                (classification.get(item.getId()) == DuplicateStatus.POSSIBLE_DUPLICATE
                        ? asked : unasked).add(item);
            }
        }

        Map<String, List<Long>> reachable = new HashMap<>();
        Map<Long, String> lineByPayment = new HashMap<>();
        givePayments(unasked, asked, paid, reachable, lineByPayment);
        givePayments(asked, unasked, paid, reachable, lineByPayment);
        // Each row of a line that took a payment, or is covered, asks: about the
        // one taken where it can be it, otherwise about one it can be, which
        // stays unspent.
        Set<String> holding = new HashSet<>(lineByPayment.values());
        holding.addAll(covered);
        for (StatementImportItem item : payable) {
            String line = line(item);
            if (!holding.contains(line) || answered.contains(lineValues(item))) {
                continue;
            }
            paid.stream()
                    .filter(payment -> canBe(item, payment))
                    .min(Comparator
                            .comparing((InvoicePayment payment) ->
                                    !line.equals(lineByPayment.get(payment.getId())))
                            .thenComparing(InvoicePayment::getId))
                    .ifPresent(payment -> paymentByItem.putIfAbsent(item.getId(), payment.getId()));
        }

        // What happens to another row never takes a question away, a skipped
        // row of the same bank line included.
        Set<String> unanswered = payable.stream()
                .filter(item -> item.isIncluded() && !item.isDuplicateOverride())
                .map(DuplicateDetectionService::line)
                .collect(Collectors.toSet());
        for (StatementImportItem item : payable) {
            if (!item.isDuplicateOverride() && unanswered.contains(line(item))) {
                paid.stream()
                        .filter(payment -> payment.getId().equals(item.getMatchedPaymentId())
                                && canBe(item, payment))
                        .forEach(payment -> paymentByItem.put(item.getId(), payment.getId()));
            }
        }

        paymentByItem.forEach((itemId, paymentId) -> {
            classification.put(itemId, DuplicateStatus.POSSIBLE_DUPLICATE);
            matchedPayment.put(itemId, paymentId);
        });
    }

    /** The bank line of a row; without a strong id, the row itself. */
    private static String line(StatementImportItem item) {
        return item.getExternalId() != null
                ? "bank:" + item.getExternalId() : "row:" + item.getId();
    }

    /** The rows of a bank line that have the same type and amount. */
    private static String lineValues(StatementImportItem item) {
        return item.getType().name() + '|'
                + item.getAmount().stripTrailingZeros().toPlainString() + '|' + line(item);
    }

    /** A payment refused by a row, or by its bank line where it has an id. */
    private static String refusal(StatementImportItem item, Long paymentId) {
        return paymentId + "|" + line(item);
    }

    /** Same amount, inside the date window. */
    private static boolean canBe(StatementImportItem item, InvoicePayment payment) {
        return daysApart(payment.getPaidOn(), item) <= DATE_WINDOW_DAYS
                && payment.getAmount().compareTo(item.getAmount()) == 0;
    }

    private static long daysApart(LocalDate date, StatementImportItem item) {
        return Math.abs(date.toEpochDay() - item.getPostedDate().toEpochDay());
    }

    /** A payment a row of a line can be. */
    private record Reach(String line, int sourceIndex, Long paymentId, long days) {
    }

    /**
     * Gives the lines of these rows payments nobody has, one each, none to a
     * line that already has one. The nearest dates go first (then file order).
     * A line left without one then takes it where an earlier choice has another
     * payment to move to, so no line goes unasked while there is a payment for
     * it, and no line loses its place. In that move a line can use what any of
     * its rows can be, the rows of the other call included.
     */
    private static void givePayments(List<StatementImportItem> rows,
                                     List<StatementImportItem> otherRows,
                                     List<InvoicePayment> paid,
                                     Map<String, List<Long>> reachable,
                                     Map<Long, String> lineByPayment) {
        List<Reach> reaches = new ArrayList<>();
        for (StatementImportItem row : rows) {
            for (InvoicePayment payment : paid) {
                if (canBe(row, payment)) {
                    reaches.add(new Reach(line(row), row.getSourceIndex(), payment.getId(),
                            daysApart(payment.getPaidOn(), row)));
                }
            }
        }
        reaches.sort(Comparator.comparingLong(Reach::days)
                .thenComparingInt(Reach::sourceIndex)
                .thenComparing(Reach::paymentId));

        Set<String> matched = new HashSet<>(lineByPayment.values());
        Map<String, List<Long>> inReach = new LinkedHashMap<>();
        for (Reach reach : reaches) {
            inReach.computeIfAbsent(reach.line(), k -> new ArrayList<>()).add(reach.paymentId());
            if (!matched.contains(reach.line())
                    && lineByPayment.putIfAbsent(reach.paymentId(), reach.line()) == null) {
                matched.add(reach.line());
            }
        }
        for (StatementImportItem row : otherRows) {
            List<Long> reach = inReach.get(line(row));
            if (reach != null) {
                paid.stream().filter(payment -> canBe(row, payment))
                        .map(InvoicePayment::getId).sorted().forEach(reach::add);
            }
        }
        reachable.putAll(inReach);
        for (String line : inReach.keySet()) {
            if (!matched.contains(line)) {
                takePayment(line, reachable, lineByPayment, new HashSet<>());
            }
        }
    }

    /** Augmenting path: holders move along to free a payment for this line. */
    private static boolean takePayment(String line, Map<String, List<Long>> reachable,
                                       Map<Long, String> lineByPayment, Set<Long> tried) {
        for (Long paymentId : reachable.get(line)) {
            if (!tried.add(paymentId)) {
                continue;
            }
            String holder = lineByPayment.get(paymentId);
            if (holder == null || takePayment(holder, reachable, lineByPayment, tried)) {
                lineByPayment.put(paymentId, line);
                return true;
            }
        }
        return false;
    }

    /**
     * A row edited before it was imported is saved with the edited values, so
     * rows are also compared by what the files said: original type, amount,
     * date and canonical description. Gives each row the rows other batches
     * imported that are the same line. Two rows that both have a strong id are
     * told apart by the id only.
     */
    private Map<Long, List<ImportedOriginal>> findSameOriginals(Long userId, Long accountId,
            Long batchId, List<StatementImportItem> open) {
        Map<Long, String> keys = new HashMap<>();
        LocalDate min = null;
        LocalDate max = null;
        for (StatementImportItem item : open) {
            String key = originalKey(item.getOriginalType(), item.getOriginalAmount(),
                    item.getOriginalDate(), item.getOriginalDescription());
            if (key == null) {
                continue;
            }
            keys.put(item.getId(), key);
            LocalDate date = item.getOriginalDate();
            min = min == null || date.isBefore(min) ? date : min;
            max = max == null || date.isAfter(max) ? date : max;
        }
        if (keys.isEmpty()) {
            return Map.of();
        }
        Map<String, List<ImportedOriginal>> imported = new HashMap<>();
        for (ImportedOriginal row : items.findImportedOriginals(userId, accountId, batchId,
                min, max)) {
            String key = originalKey(row.getOriginalType(), row.getOriginalAmount(),
                    row.getOriginalDate(), row.getOriginalDescription());
            if (key != null) {
                imported.computeIfAbsent(key, k -> new ArrayList<>()).add(row);
            }
        }
        Map<Long, List<ImportedOriginal>> same = new HashMap<>();
        for (StatementImportItem item : open) {
            List<ImportedOriginal> sources = imported
                    .getOrDefault(keys.get(item.getId()), List.of()).stream()
                    .filter(source -> item.getExternalId() == null
                            || source.getExternalId() == null)
                    .toList();
            if (!sources.isEmpty()) {
                same.put(item.getId(), sources);
            }
        }
        return same;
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
