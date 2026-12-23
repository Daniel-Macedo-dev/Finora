package com.finora.api.commitment.occurrence;

import com.finora.api.commitment.Commitment;
import com.finora.api.commitment.CommitmentRepository;
import com.finora.api.commitment.RecurrenceCalculator;
import com.finora.api.common.error.BusinessRuleException;
import com.finora.api.common.error.NotFoundException;
import com.finora.api.common.web.PageResponse;
import com.finora.api.commitment.occurrence.OccurrenceDtos.LinkCandidate;
import com.finora.api.commitment.occurrence.OccurrenceDtos.LinkRequest;
import com.finora.api.commitment.occurrence.OccurrenceDtos.OccurrencePreviewResponse;
import com.finora.api.commitment.occurrence.OccurrenceDtos.OccurrenceResponse;
import com.finora.api.commitment.occurrence.OccurrenceDtos.ProcessDueResponse;
import com.finora.api.creditcard.purchase.CardPurchaseRepository;
import com.finora.api.creditcard.purchase.CardPurchaseService;
import com.finora.api.identity.CurrentUserProvider;
import com.finora.api.transaction.Transaction;
import com.finora.api.transaction.TransactionRepository;
import java.time.Clock;
import java.time.LocalDate;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.data.domain.PageRequest;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Occurrence lifecycle (preview, history, skip, reschedule, reversal) and the
 * orchestration around the transactional {@link OccurrenceMaterializer}.
 *
 * <p>Manual execution, automatic processing and downtime catch-up all funnel
 * through {@link #materialize} — one idempotent path. Occurrence identities
 * derive from the calendar (never from scheduler ticks), so work missed while
 * the application was offline is found again on the next scan.
 */
@Service
public class OccurrenceService {

    static final int MAX_PREVIEW_DAYS = 731; // ~24 months

    private static final Logger log = LoggerFactory.getLogger(OccurrenceService.class);

    private final CommitmentOccurrenceRepository occurrences;
    private final CommitmentRepository commitments;
    private final TransactionRepository transactions;
    private final CardPurchaseService cardPurchases;
    private final CardPurchaseRepository purchases;
    private final OccurrenceMaterializer materializer;
    private final OccurrenceLinker linker;
    private final OccurrenceEntryMatcher matcher;
    private final CommitmentOccurrenceConfirmation confirmation;
    private final CurrentUserProvider currentUser;
    private final Clock clock;

    public OccurrenceService(CommitmentOccurrenceRepository occurrences,
                             CommitmentOccurrenceConfirmation confirmation,
                             CommitmentRepository commitments,
                             TransactionRepository transactions,
                             CardPurchaseService cardPurchases,
                             CardPurchaseRepository purchases,
                             OccurrenceMaterializer materializer,
                             OccurrenceLinker linker,
                             OccurrenceEntryMatcher matcher,
                             CurrentUserProvider currentUser,
                             Clock clock) {
        this.confirmation = confirmation;
        this.linker = linker;
        this.matcher = matcher;
        this.occurrences = occurrences;
        this.commitments = commitments;
        this.transactions = transactions;
        this.cardPurchases = cardPurchases;
        this.purchases = purchases;
        this.materializer = materializer;
        this.currentUser = currentUser;
        this.clock = clock;
    }

    // ── queries ───────────────────────────────────────────────────────────────

    /** Calculated occurrences overlaid with their persisted lifecycle state. */
    @Transactional(readOnly = true)
    public OccurrencePreviewResponse preview(Long commitmentId, LocalDate from, LocalDate to) {
        Long userId = currentUser.currentUserId();
        Commitment commitment = find(userId, commitmentId);
        if (to.isBefore(from) || ChronoUnit.DAYS.between(from, to) > MAX_PREVIEW_DAYS) {
            throw new BusinessRuleException("OCCURRENCE_RANGE_INVALID",
                    "O período consultado deve ser crescente e de no máximo 24 meses.");
        }
        Map<LocalDate, CommitmentOccurrence> persisted = new HashMap<>();
        for (CommitmentOccurrence occurrence : occurrences
                .findAllByCommitmentIdAndUserIdAndScheduledDateBetween(
                        commitmentId, userId, from, to)) {
            persisted.put(occurrence.getScheduledDate(), occurrence);
        }
        Map<Long, Long> cards = purchaseCards(userId, persisted.values());
        List<OccurrenceResponse> items = new ArrayList<>();
        for (LocalDate date : RecurrenceCalculator.occurrencesBetween(commitment, from, to)) {
            CommitmentOccurrence row = persisted.remove(date);
            items.add(row != null
                    ? OccurrenceResponse.from(row, cards.get(row.getCardPurchaseId()))
                    : OccurrenceResponse.virtualScheduled(commitmentId, date));
        }
        // Rows whose scheduled date the current schedule no longer produces
        // (definition edits, historical entries) remain visible.
        persisted.values().forEach(row -> items.add(
                OccurrenceResponse.from(row, cards.get(row.getCardPurchaseId()))));
        items.sort(Comparator.comparing(OccurrenceResponse::effectiveDate)
                .thenComparing(OccurrenceResponse::scheduledDate));
        var question = confirmation.forOwner(userId, items.stream()
                .map(OccurrenceResponse::effectiveDate)
                .toList());
        items.replaceAll(item -> item.answered(
                question.asks(commitment, item.status(), item.effectiveDate())));
        return new OccurrencePreviewResponse(from, to, items);
    }

    @Transactional(readOnly = true)
    public PageResponse<OccurrenceResponse> history(Long commitmentId, int page, int size) {
        Long userId = currentUser.currentUserId();
        Commitment commitment = find(userId, commitmentId);
        var rows = occurrences.findAllByCommitmentIdAndUserIdOrderByScheduledDateDesc(
                commitmentId, userId,
                PageRequest.of(Math.max(page, 0), Math.clamp(size, 1, 100)));
        var question = confirmation.forOwner(userId, rows.stream()
                .map(CommitmentOccurrence::getEffectiveDate)
                .toList());
        Map<Long, Long> cards = purchaseCards(userId, rows.getContent());
        return PageResponse.from(rows.map(row -> OccurrenceResponse
                .from(row, cards.get(row.getCardPurchaseId()))
                .answered(question.asks(
                        commitment, row.getStatus(), row.getEffectiveDate()))));
    }

    /** Purchase id to the id of its card, read once however many rows there are. */
    private Map<Long, Long> purchaseCards(Long userId, Collection<CommitmentOccurrence> rows) {
        List<Long> ids = rows.stream()
                .map(CommitmentOccurrence::getCardPurchaseId)
                .filter(Objects::nonNull)
                .toList();
        Map<Long, Long> cards = new HashMap<>();
        if (!ids.isEmpty()) {
            purchases.findCardIds(ids, userId)
                    .forEach(found -> cards.put(found.getPurchaseId(), found.getCardId()));
        }
        return cards;
    }

    private OccurrenceResponse response(Long userId, CommitmentOccurrence row) {
        return OccurrenceResponse.from(row,
                purchaseCards(userId, List.of(row)).get(row.getCardPurchaseId()));
    }

    private OccurrenceResponse answered(Long userId, Commitment commitment,
                                        CommitmentOccurrence row) {
        return response(userId, row).answered(confirmation
                .forOwner(userId, List.of(row.getEffectiveDate()))
                .asks(commitment, row.getStatus(), row.getEffectiveDate()));
    }

    // ── lifecycle actions (authenticated user) ────────────────────────────────

    /** Manual materialization; also the retry path for FAILED occurrences. */
    public OccurrenceResponse materializeManually(Long commitmentId, LocalDate scheduledDate) {
        Long userId = currentUser.currentUserId();
        return response(userId, materialize(userId, commitmentId, scheduledDate, false));
    }

    @Transactional
    public OccurrenceResponse skip(Long commitmentId, LocalDate scheduledDate) {
        Long userId = currentUser.currentUserId();
        Commitment commitment = findForUpdate(userId, commitmentId);
        CommitmentOccurrence occurrence = materializer.claim(userId, commitment, scheduledDate);
        if (occurrence.getStatus() != OccurrenceStatus.SCHEDULED
                && occurrence.getStatus() != OccurrenceStatus.FAILED) {
            throw new BusinessRuleException("OCCURRENCE_NOT_SKIPPABLE",
                    "Apenas ocorrências pendentes podem ser puladas.");
        }
        occurrence.markSkipped();
        return response(userId, occurrence);
    }

    /** Undoes a skip, returning the occurrence to the schedule. */
    @Transactional
    public OccurrenceResponse unskip(Long commitmentId, LocalDate scheduledDate) {
        Long userId = currentUser.currentUserId();
        Commitment commitment = findForUpdate(userId, commitmentId);
        CommitmentOccurrence occurrence = materializer.claim(userId, commitment, scheduledDate);
        if (occurrence.getStatus() != OccurrenceStatus.SKIPPED) {
            throw new BusinessRuleException("OCCURRENCE_NOT_SKIPPED",
                    "Esta ocorrência não está pulada.");
        }
        occurrence.markScheduled();
        return answered(userId, commitment, occurrence);
    }

    /** Moves the effective date; the identity (scheduled date) never changes. */
    @Transactional
    public OccurrenceResponse reschedule(Long commitmentId, LocalDate scheduledDate,
                                         LocalDate newDate) {
        Long userId = currentUser.currentUserId();
        Commitment commitment = findForUpdate(userId, commitmentId);
        CommitmentOccurrence occurrence = materializer.claim(userId, commitment, scheduledDate);
        if (occurrence.getStatus() != OccurrenceStatus.SCHEDULED
                && occurrence.getStatus() != OccurrenceStatus.FAILED) {
            throw new BusinessRuleException("OCCURRENCE_NOT_RESCHEDULABLE",
                    "Apenas ocorrências pendentes podem ser reagendadas.");
        }
        occurrence.setEffectiveDate(newDate);
        return answered(userId, commitment, occurrence);
    }

    /**
     * Undoes a materialized occurrence exactly once. The generated transaction
     * is deleted (unlinked first); a generated card purchase is cancelled via
     * the card domain's own rules — a settled invoice therefore blocks the
     * reversal with the card domain's error. Terminal: never reprocessed.
     */
    @Transactional
    public OccurrenceResponse reverse(Long commitmentId, LocalDate scheduledDate) {
        Long userId = currentUser.currentUserId();
        findForUpdate(userId, commitmentId);
        CommitmentOccurrence occurrence = occurrences
                .findByIdentityForUpdate(commitmentId, scheduledDate, userId)
                .orElseThrow(() -> new NotFoundException("Ocorrência", commitmentId));
        if (occurrence.getStatus() != OccurrenceStatus.MATERIALIZED) {
            throw new BusinessRuleException("OCCURRENCE_NOT_MATERIALIZED",
                    "Apenas ocorrências executadas podem ser estornadas.");
        }
        // Reversal deletes what the app posted; a linked entry is the person's.
        if (occurrence.isLinked()) {
            throw new BusinessRuleException("OCCURRENCE_LINKED",
                    "Esta ocorrência está vinculada a um lançamento seu. Desfaça o vínculo.");
        }
        if (occurrence.getTransactionId() != null) {
            Transaction transaction = transactions
                    .findByIdAndUserId(occurrence.getTransactionId(), userId)
                    .orElseThrow(() -> new NotFoundException(
                            "Transação", occurrence.getTransactionId()));
            occurrence.clearTransactionLink();
            occurrences.flush();
            transactions.delete(transaction);
        } else if (occurrence.getCardPurchaseId() != null) {
            // The purchase's card, not the bill's: the bill may have moved since.
            Long purchaseId = occurrence.getCardPurchaseId();
            Long cardId = purchases.findCardId(purchaseId, userId)
                    .orElseThrow(() -> new NotFoundException("Compra", purchaseId));
            cardPurchases.cancelGenerated(userId, cardId, purchaseId);
        }
        occurrence.markReversed(clock.instant());
        return response(userId, occurrence);
    }

    // ── linking an entry the person already recorded ──────────────────────────

    /** Entries offered for one occurrence; none unless it is still pending. */
    @Transactional(readOnly = true)
    public List<LinkCandidate> linkCandidates(Long commitmentId, LocalDate scheduledDate) {
        Long userId = currentUser.currentUserId();
        Commitment commitment = find(userId, commitmentId);
        CommitmentOccurrence row = occurrences
                .findByCommitmentIdAndScheduledDateAndUserId(commitmentId, scheduledDate, userId)
                .orElse(null);
        if (row == null && RecurrenceCalculator
                .occurrencesBetween(commitment, scheduledDate, scheduledDate).isEmpty()) {
            return List.of();
        }
        if (row != null && row.getStatus() != OccurrenceStatus.SCHEDULED
                && row.getStatus() != OccurrenceStatus.FAILED) {
            return List.of();
        }
        LocalDate effective = row != null ? row.getEffectiveDate() : scheduledDate;
        return matcher.candidates(commitment, effective,
                        matcher.freeEntries(userId, effective, effective))
                .stream()
                .map(entry -> new LinkCandidate(entry.source(), entry.id(), entry.description(),
                        entry.date(), entry.amount(), entry.currency(),
                        matcher.likely(commitment, effective, entry)))
                .toList();
    }

    public OccurrenceResponse link(Long commitmentId, LocalDate scheduledDate,
                                   LinkRequest request) {
        Long userId = currentUser.currentUserId();
        CommitmentOccurrence linked;
        try {
            linked = linker.link(userId, commitmentId, scheduledDate,
                    request.transactionId(), request.cardPurchaseId());
        } catch (DataIntegrityViolationException race) {
            // Lost a race for the occurrence row or the entry: the second look
            // sees the winner and answers with its typed error.
            linked = linker.link(userId, commitmentId, scheduledDate,
                    request.transactionId(), request.cardPurchaseId());
        }
        return response(userId, linked);
    }

    @Transactional
    public OccurrenceResponse unlink(Long commitmentId, LocalDate scheduledDate) {
        Long userId = currentUser.currentUserId();
        CommitmentOccurrence row = linker.unlink(userId, commitmentId, scheduledDate);
        return answered(userId, find(userId, commitmentId), row);
    }

    // ── materialization funnel ────────────────────────────────────────────────

    /**
     * The single idempotent execution path. Attempts in its own transaction;
     * a business failure is recorded on the occurrence (FAILED, retryable)
     * and rethrown for the caller to surface.
     */
    public CommitmentOccurrence materialize(Long userId, Long commitmentId,
                                            LocalDate scheduledDate, boolean automatic) {
        try {
            return materializer.attempt(userId, commitmentId, scheduledDate, automatic);
        } catch (DataIntegrityViolationException race) {
            // Another processor inserted the identity first; converge on it.
            return materializer.attempt(userId, commitmentId, scheduledDate, automatic);
        } catch (BusinessRuleException failure) {
            if (isMaterializationFailure(failure)) {
                materializer.recordFailure(userId, commitmentId, scheduledDate,
                        failure.getCode(), failure.getMessage(), automatic);
            }
            throw failure;
        }
    }

    /**
     * Processes everything due for one user through the current business date:
     * the scheduled runs, the after-downtime catch-up and the explicit API
     * trigger all land here. Every occurrence gets its own transaction, so a
     * large backlog neither holds one giant transaction nor stops at the first
     * failure.
     */
    public ProcessDueResponse processDueForUser(Long userId) {
        LocalDate today = LocalDate.now(clock);
        int materialized = 0;
        int failed = 0;
        int alreadyProcessed = 0;
        for (Commitment commitment : commitments.findAllAutomaticForUser(userId)) {
            // Catch-up never reaches behind the automation horizon: a legacy
            // definition mapped to a card must not backfill its history.
            List<LocalDate> due = RecurrenceCalculator.occurrencesBetween(
                    commitment, commitment.automationStart(), today);
            Map<LocalDate, CommitmentOccurrence> persisted = new HashMap<>();
            for (CommitmentOccurrence occurrence : occurrences
                    .findAllByCommitmentIdAndUserId(commitment.getId(), userId)) {
                persisted.put(occurrence.getScheduledDate(), occurrence);
            }
            for (LocalDate date : due) {
                CommitmentOccurrence existing = persisted.get(date);
                if (existing != null && existing.getStatus() != OccurrenceStatus.SCHEDULED) {
                    alreadyProcessed++;
                    continue;
                }
                if (existing != null && existing.getEffectiveDate().isAfter(today)) {
                    continue; // rescheduled into the future — not due yet
                }
                try {
                    materialize(userId, commitment.getId(), date, true);
                    materialized++;
                } catch (BusinessRuleException failure) {
                    log.warn("Recurring occurrence {} of commitment {} was not posted: {}",
                            date, commitment.getId(), failure.getCode());
                    // A refusal records nothing, so there is no failure to count.
                    if (isMaterializationFailure(failure)) {
                        failed++;
                    }
                } catch (NotFoundException missing) {
                    requireDeleted(userId, commitment.getId(), missing);
                    break;
                }
            }
            // Rescheduled occurrences pulled before their original date.
            for (CommitmentOccurrence occurrence : persisted.values()) {
                if (occurrence.getStatus() == OccurrenceStatus.SCHEDULED
                        && commitment.automationCovers(occurrence.getScheduledDate())
                        && !occurrence.getEffectiveDate().isAfter(today)
                        && !due.contains(occurrence.getScheduledDate())) {
                    try {
                        materialize(userId, commitment.getId(),
                                occurrence.getScheduledDate(), true);
                        materialized++;
                    } catch (BusinessRuleException failure) {
                        if (isMaterializationFailure(failure)) {
                            failed++;
                        }
                    } catch (NotFoundException missing) {
                        requireDeleted(userId, commitment.getId(), missing);
                        break;
                    }
                }
            }
        }
        return new ProcessDueResponse(materialized, failed, alreadyProcessed);
    }

    /** API entry: processes the authenticated user's due occurrences. */
    public ProcessDueResponse processDueForCurrentUser() {
        return processDueForUser(currentUser.currentUserId());
    }

    /** A bill deleted while the run waited is left out; anything else not found is not. */
    private void requireDeleted(Long userId, Long commitmentId, NotFoundException missing) {
        if (commitments.findByIdAndUserId(commitmentId, userId).isPresent()) {
            throw missing;
        }
        log.info("Commitment {} no longer exists; skipped", commitmentId);
    }

    /**
     * Failures that describe the occurrence's own state (already materialized,
     * skipped, reversed), or that say an automatic run no longer owes it, must
     * not overwrite that state with FAILED.
     */
    private static boolean isMaterializationFailure(BusinessRuleException failure) {
        return switch (failure.getCode()) {
            case "OCCURRENCE_ALREADY_MATERIALIZED", "OCCURRENCE_SKIPPED",
                 "OCCURRENCE_REVERSED", "OCCURRENCE_DATE_INVALID",
                 "COMMITMENT_NOT_AUTOMATIC", "OCCURRENCE_NOT_DUE", "OCCURRENCE_FAILED" -> false;
            default -> true;
        };
    }

    private Commitment find(Long userId, Long commitmentId) {
        return commitments.findByIdAndUserId(commitmentId, userId)
                .orElseThrow(() -> new NotFoundException("Compromisso", commitmentId));
    }

    /** For writes: must be the first load of the bill in the transaction. */
    private Commitment findForUpdate(Long userId, Long commitmentId) {
        return commitments.findByIdAndUserIdForUpdate(commitmentId, userId)
                .orElseThrow(() -> new NotFoundException("Compromisso", commitmentId));
    }
}
