package com.finora.api.commitment;

import com.finora.api.account.Account;
import com.finora.api.account.AccountRepository;
import com.finora.api.category.Category;
import com.finora.api.category.CategoryRepository;
import com.finora.api.category.CategoryType;
import com.finora.api.commitment.CommitmentDtos.CommitmentCategory;
import com.finora.api.commitment.CommitmentDtos.CommitmentRequest;
import com.finora.api.commitment.CommitmentDtos.CommitmentResponse;
import com.finora.api.commitment.CommitmentDtos.UpcomingCommitment;
import com.finora.api.commitment.CommitmentDtos.UpcomingResponse;
import com.finora.api.commitment.occurrence.CommitmentOccurrence;
import com.finora.api.commitment.occurrence.CommitmentOccurrenceRepository;
import com.finora.api.commitment.occurrence.OccurrenceStatus;
import com.finora.api.common.error.BusinessRuleException;
import com.finora.api.common.error.NotFoundException;
import com.finora.api.common.money.CurrencyCode;
import com.finora.api.common.money.CurrencyTotals;
import com.finora.api.common.money.MoneyRules;
import com.finora.api.creditcard.CreditCard;
import com.finora.api.creditcard.CreditCardRepository;
import com.finora.api.creditcard.installment.InstallmentAllocator;
import com.finora.api.identity.CurrentUserProvider;
import com.finora.api.settings.SettingsService;
import com.finora.api.transaction.PaymentMethod;
import java.math.BigDecimal;
import java.time.Clock;
import java.time.DayOfWeek;
import java.time.LocalDate;
import java.time.YearMonth;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.function.Function;
import java.util.function.Predicate;
import java.util.stream.Collectors;
import java.util.stream.Stream;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Recurring definitions (commitments). A definition is planning data until it
 * gains a concrete target; occurrences and materialization live in the
 * {@code occurrence} subpackage. Editing a definition never rewrites
 * materialized history — it reshapes only the future.
 */
@Service
@Transactional
public class CommitmentService {

    private final CommitmentRepository commitments;
    private final CommitmentOccurrenceRepository occurrences;
    private final CategoryRepository categories;
    private final AccountRepository accounts;
    private final CreditCardRepository cards;
    private final CurrentUserProvider currentUser;
    private final Clock clock;
    private final SettingsService settings;

    public CommitmentService(CommitmentRepository commitments,
                             CommitmentOccurrenceRepository occurrences,
                             CategoryRepository categories,
                             AccountRepository accounts,
                             CreditCardRepository cards,
                             CurrentUserProvider currentUser,
                             Clock clock,
                             SettingsService settings) {
        this.commitments = commitments;
        this.occurrences = occurrences;
        this.categories = categories;
        this.accounts = accounts;
        this.cards = cards;
        this.currentUser = currentUser;
        this.clock = clock;
        this.settings = settings;
    }

    @Transactional(readOnly = true)
    public List<CommitmentResponse> list() {
        Long userId = currentUser.currentUserId();
        LocalDate today = LocalDate.now(clock);
        Map<Long, Long> failedCounts = failedCountsByCommitment(userId);
        // Rows that can change a next due date, in one query for every definition.
        var overlay = overlayByCommitment(userId, today, today.plusYears(100));
        return commitments.findAllByUserIdOrderByActiveDescDescriptionAsc(userId).stream()
                .map(c -> toResponse(c, today, failedCounts.getOrDefault(c.getId(), 0L),
                        overlay.getOrDefault(c.getId(), Map.of())))
                .toList();
    }

    @Transactional(readOnly = true)
    public CommitmentResponse get(Long id) {
        Commitment commitment = find(id);
        Map<Long, Long> failedCounts = failedCountsByCommitment(commitment.getUserId());
        return toResponse(commitment, LocalDate.now(clock),
                failedCounts.getOrDefault(commitment.getId(), 0L));
    }

    /**
     * Lists the pending occurrences of active definitions whose effective date
     * falls between {@code from} (inclusive) and the end of the window of
     * {@code months} months. Posted, linked, skipped and reversed occurrences
     * are settled and leave the list.
     */
    @Transactional(readOnly = true)
    public UpcomingResponse upcoming(LocalDate from, int months) {
        return upcomingForUser(currentUser.currentUserId(),
                from != null ? from : LocalDate.now(clock), months);
    }

    /** Owner-explicit variant used by services that already resolved identity. */
    @Transactional(readOnly = true)
    public UpcomingResponse upcomingForUser(Long userId, LocalDate from, int months) {
        int window = Math.clamp(months, 1, 12);
        LocalDate to = YearMonth.from(from).plusMonths(window - 1L).atEndOfMonth();
        // One query covers every definition: rows scheduled in the window or
        // rescheduled into it.
        var overlay = overlayByCommitment(userId, from, to);
        List<UpcomingCommitment> items = new ArrayList<>();
        for (Commitment commitment : commitments.findAllByUserIdAndActiveTrue(userId)) {
            for (PendingOccurrences.Pending pending : PendingOccurrences.between(
                    commitment, overlay.getOrDefault(commitment.getId(), Map.of()), from, to)) {
                LocalDate due = pending.effectiveDate();
                if (due.isBefore(from) || due.isAfter(to)) {
                    continue;
                }
                items.add(new UpcomingCommitment(
                        commitment.getId(),
                        commitment.getDescription(),
                        MoneyRules.normalize(commitment.getAmount(), commitment.getCurrency()),
                        commitment.getCurrency().name(),
                        toCategory(commitment.getCategory()),
                        due,
                        commitment.getPaymentMethod(),
                        pending.scheduledDate()));
            }
        }
        items.sort(Comparator.comparing(UpcomingCommitment::dueDate)
                .thenComparing(UpcomingCommitment::description));
        // What is to pay and what is to receive are separate figures: a salary
        // added to a rent would be neither.
        CurrencyCode base = settings.forUser(userId).getBaseCurrency();
        return new UpcomingResponse(from, to,
                totalsOf(items, CategoryType.EXPENSE, base),
                totalsOf(items, CategoryType.INCOME, base),
                items);
    }

    /**
     * Commitments in different currencies cannot be added, so each side of the
     * window reports grouped native totals and offers one consolidated figure
     * only when every commitment on it already settles in the base currency.
     */
    private static CurrencyTotals totalsOf(List<UpcomingCommitment> items, CategoryType type,
                                           CurrencyCode base) {
        return CurrencyTotals.of(
                items.stream()
                        .filter(item -> item.category().type() == type)
                        .map(item -> new CurrencyTotals.Entry(
                                item.amount(), CurrencyCode.parse(item.currency())))
                        .toList(),
                base);
    }

    @Transactional(readOnly = true)
    /**
     * The expense bills of one month, tagged with each definition's currency.
     *
     * <p>Each date counts once, in the month where it now falls, unless it was
     * skipped or reversed. A date that already is a card purchase, or whose
     * entry was converted into one, is left out: its installments belong to
     * the card figures.
     *
     * <p>Each date of a card bill in installments counts the first one only,
     * what one invoice is charged. An amount too small to be split is left
     * out, as in the forecast.
     *
     * <p>Commitments settle in their own denomination, so a single scalar would
     * add a dollar subscription to a real one. The grouping is left to the
     * caller, and the occurrence rows of all bills are read in one query.
     */
    public java.util.List<com.finora.api.common.money.CurrencyTotals.Entry> monthlyTotalEntries(
            Long userId, YearMonth month) {
        LocalDate from = month.atDay(1);
        LocalDate to = month.atEndOfMonth();
        var overlay = overlayByCommitment(userId, from, to);
        Set<Long> converted = occurrences.findInactiveTransactionIds(userId);
        java.util.List<com.finora.api.common.money.CurrencyTotals.Entry> entries =
                new java.util.ArrayList<>();
        for (Commitment commitment : commitments.findAllByUserIdAndActiveTrue(userId)) {
            if (commitment.getCategory().getType() != CategoryType.EXPENSE) {
                continue;
            }
            var rows = overlay.getOrDefault(commitment.getId(), Map.of());
            // Pending dates, then posted rows; a set, so none counts twice.
            var dates = Stream.concat(
                            PendingOccurrences.between(commitment, rows, from, to).stream()
                                    .map(p -> Map.entry(p.scheduledDate(), p.effectiveDate())),
                            rows.values().stream()
                                    .filter(row -> row.getStatus() == OccurrenceStatus.MATERIALIZED
                                            && row.getCardPurchaseId() == null
                                            && !converted.contains(row.getTransactionId()))
                                    .map(row -> Map.entry(
                                            row.getScheduledDate(), row.getEffectiveDate())))
                    .filter(date -> !date.getValue().isBefore(from) && !date.getValue().isAfter(to))
                    .map(Map.Entry::getKey)
                    .collect(Collectors.toSet());
            int count = dates.size();
            if (count > 0) {
                BigDecimal charge = commitment.getAmount();
                if (commitment.getTargetKind() == RecurrenceTarget.CREDIT_CARD_PURCHASE
                        && commitment.getInstallmentCount() > 1) {
                    try {
                        charge = InstallmentAllocator.allocate(charge,
                                commitment.getInstallmentCount(), commitment.getCurrency()).get(0);
                    } catch (IllegalArgumentException tooSmall) {
                        continue;
                    }
                }
                entries.add(new com.finora.api.common.money.CurrencyTotals.Entry(
                        charge.multiply(BigDecimal.valueOf(count)),
                        commitment.getCurrency()));
            }
        }
        return entries;
    }

    public CommitmentResponse create(CommitmentRequest request) {
        Long userId = currentUser.currentUserId();
        Category category = resolveCategory(userId, request.categoryId());
        validate(request, category);
        Commitment commitment = new Commitment(
                userId,
                request.description().trim(),
                MoneyRules.normalize(request.amount()),
                category,
                request.cadence(),
                request.dueDay(),
                request.startDate());
        commitment.setEndDate(request.endDate());
        applyTargetFields(userId, commitment, request);
        CurrencyCode currency = deriveCurrency(userId, commitment, request.currency());
        MoneyRules.validateScale(request.amount(), currency);
        commitment.setCurrency(currency);
        commitment.setAmount(MoneyRules.normalize(request.amount(), currency));
        if (request.active() != null) {
            commitment.setActive(request.active());
        }
        return toResponse(commitments.save(commitment), LocalDate.now(clock), 0L);
    }

    /**
     * Edits reshape the future only ({@link #keepThePast}). Untouched SCHEDULED
     * occurrences that the edit takes off the calendar are removed
     * ({@link #pruneStaleScheduledOccurrences}); skipped, failed and
     * materialized history stays.
     */
    public CommitmentResponse update(Long id, CommitmentRequest request) {
        Long userId = currentUser.currentUserId();
        Commitment commitment = findForUpdate(id);
        Before before = Before.of(commitment, LocalDate.now(clock));
        Category category = resolveCategory(userId, request.categoryId());
        validate(request, category);
        assertCurrencyUnchanged(commitment, request.currency());
        MoneyRules.validateScale(request.amount(), commitment.getCurrency());
        commitment.setDescription(request.description().trim());
        commitment.setAmount(
                MoneyRules.normalize(request.amount(), commitment.getCurrency()));
        commitment.setCategory(category);
        commitment.setCadence(request.cadence());
        commitment.setDueDay(request.dueDay());
        commitment.setStartDate(request.startDate());
        commitment.setEndDate(request.endDate());
        applyTargetFields(userId, commitment, request);
        assertTargetMatchesCurrency(commitment);
        if (request.active() != null) {
            commitment.setActive(request.active());
        }
        keepThePast(commitment, before);
        pruneStaleScheduledOccurrences(commitment, before);
        Map<Long, Long> failedCounts = failedCountsByCommitment(userId);
        return toResponse(commitment, before.today(),
                failedCounts.getOrDefault(commitment.getId(), 0L));
    }

    /**
     * Maps a legacy CREDIT definition (projection-only since V9) to a real
     * credit card. Only the target changes: description, amount, cadence and
     * every past occurrence stay untouched, and the automation horizon is set
     * to today so automatic processing never backfills historical occurrences.
     */
    public CommitmentResponse mapLegacyCredit(Long id,
                                              CommitmentDtos.MapLegacyCreditRequest request) {
        Long userId = currentUser.currentUserId();
        Commitment commitment = findForUpdate(id);
        boolean legacyCredit = commitment.getPaymentMethod() == PaymentMethod.CREDIT
                && commitment.getTargetKind() == RecurrenceTarget.PROJECTION_ONLY;
        if (!legacyCredit) {
            throw new BusinessRuleException("COMMITMENT_NOT_LEGACY_CREDIT",
                    "Este recorrente não é um crédito legado aguardando migração.");
        }
        if (commitment.getCategory().getType() != CategoryType.EXPENSE) {
            throw new BusinessRuleException("COMMITMENT_CARD_NEEDS_EXPENSE",
                    "Recorrentes no cartão exigem uma categoria de despesa.");
        }
        // Owner-scoped: another user's card id behaves as absent.
        CreditCard card = cards.findByIdAndUserId(request.creditCardId(), userId)
                .orElseThrow(() -> new NotFoundException("Cartão", request.creditCardId()));
        if (card.isArchived()) {
            throw new BusinessRuleException("CARD_ARCHIVED",
                    "Um cartão arquivado não pode receber compras recorrentes.");
        }
        // Checked after ownership so a foreign card stays a 404.
        if (card.getCurrency() != commitment.getCurrency()) {
            throw new BusinessRuleException("COMMITMENT_CURRENCY_MISMATCH",
                    ("Este recorrente é em %s e não pode ter um destino em %s.")
                            .formatted(commitment.getCurrency().name(), card.getCurrency().name()));
        }
        commitment.setTargetKind(RecurrenceTarget.CREDIT_CARD_PURCHASE);
        commitment.setCreditCard(card);
        commitment.setAccount(null);
        commitment.setInstallmentCount(request.installmentCount());
        commitment.setExecutionMode(request.executionMode());
        LocalDate today = LocalDate.now(clock);
        commitment.advanceAutomationFrom(today);
        Map<Long, Long> failedCounts = failedCountsByCommitment(userId);
        return toResponse(commitment, today,
                failedCounts.getOrDefault(commitment.getId(), 0L));
    }

    /** Pause: occurrences stop being projected and processed; history stays. */
    public CommitmentResponse pause(Long id) {
        return setActive(id, false);
    }

    public CommitmentResponse resume(Long id) {
        return setActive(id, true);
    }

    /** End: the definition stops recurring after the given date (inclusive). */
    public CommitmentResponse end(Long id, LocalDate endDate) {
        Commitment commitment = findForUpdate(id);
        if (endDate.isBefore(commitment.getStartDate())) {
            throw new BusinessRuleException("COMMITMENT_INVALID_PERIOD",
                    "A data final não pode ser anterior à data de início.");
        }
        Before before = Before.of(commitment, LocalDate.now(clock));
        commitment.setEndDate(endDate);
        keepThePast(commitment, before);
        Map<Long, Long> failedCounts = failedCountsByCommitment(commitment.getUserId());
        return toResponse(commitment, before.today(),
                failedCounts.getOrDefault(commitment.getId(), 0L));
    }

    /**
     * Hard delete is reserved for definitions without lifecycle history:
     * anything materialized, skipped, failed or reversed must be preserved —
     * pause or end the definition instead. Plain SCHEDULED rows go with it.
     */
    public void delete(Long id) {
        Commitment commitment = findForUpdate(id);
        boolean hasHistory = occurrences.existsByCommitmentIdAndStatusIn(commitment.getId(),
                List.of(OccurrenceStatus.MATERIALIZED, OccurrenceStatus.SKIPPED,
                        OccurrenceStatus.FAILED, OccurrenceStatus.REVERSED));
        if (hasHistory) {
            throw new BusinessRuleException("COMMITMENT_HAS_HISTORY",
                    "Este recorrente possui ocorrências no histórico e não pode ser excluído. "
                            + "Pause ou encerre o recorrente para preservar o histórico.");
        }
        occurrences.deleteAll(
                occurrences.findAllByCommitmentIdAndUserId(commitment.getId(), commitment.getUserId()));
        commitments.delete(commitment);
    }

    private CommitmentResponse setActive(Long id, boolean active) {
        Commitment commitment = findForUpdate(id);
        Before before = Before.of(commitment, LocalDate.now(clock));
        commitment.setActive(active);
        keepThePast(commitment, before);
        Map<Long, Long> failedCounts = failedCountsByCommitment(commitment.getUserId());
        return toResponse(commitment, before.today(),
                failedCounts.getOrDefault(commitment.getId(), 0L));
    }

    private void validate(CommitmentRequest request, Category category) {
        if (request.endDate() != null && request.endDate().isBefore(request.startDate())) {
            throw new BusinessRuleException("COMMITMENT_INVALID_PERIOD",
                    "A data final não pode ser anterior à data de início.");
        }
        if (request.cadence() == CommitmentCadence.MONTHLY && request.dueDay() == null) {
            throw new BusinessRuleException("COMMITMENT_DUE_DAY_REQUIRED",
                    "Informe o dia de vencimento para recorrentes mensais.");
        }
        RecurrenceTarget target = targetOf(request);
        ExecutionMode mode = modeOf(request);
        if (mode == ExecutionMode.AUTOMATIC && target == RecurrenceTarget.PROJECTION_ONLY) {
            throw new BusinessRuleException("COMMITMENT_AUTOMATIC_NEEDS_TARGET",
                    "A execução automática exige uma conta ou um cartão de destino.");
        }
        if (target == RecurrenceTarget.ACCOUNT_TRANSACTION) {
            if (request.accountId() == null) {
                throw new BusinessRuleException("COMMITMENT_ACCOUNT_REQUIRED",
                        "Escolha a conta que receberá os lançamentos deste recorrente.");
            }
            if (request.paymentMethod() == PaymentMethod.CREDIT) {
                throw new BusinessRuleException("USE_CREDIT_CARD_PURCHASE",
                        "Para lançamentos no crédito, use o destino de cartão de crédito.");
            }
        }
        if (target == RecurrenceTarget.CREDIT_CARD_PURCHASE) {
            if (request.creditCardId() == null) {
                throw new BusinessRuleException("COMMITMENT_CARD_REQUIRED",
                        "Escolha o cartão que receberá as compras deste recorrente.");
            }
            if (category.getType() != CategoryType.EXPENSE) {
                throw new BusinessRuleException("COMMITMENT_CARD_NEEDS_EXPENSE",
                        "Recorrentes no cartão exigem uma categoria de despesa.");
            }
        }
    }

    private void applyTargetFields(Long userId, Commitment commitment, CommitmentRequest request) {
        RecurrenceTarget target = targetOf(request);
        commitment.setTargetKind(target);
        commitment.setExecutionMode(modeOf(request));
        commitment.setPaymentMethod(request.paymentMethod());
        commitment.setInstallmentCount(request.installmentCount() != null
                ? request.installmentCount()
                : 1);
        if (target == RecurrenceTarget.ACCOUNT_TRANSACTION) {
            // Owner-scoped: another user's account id behaves as absent.
            Account account = accounts.findByIdAndUserId(request.accountId(), userId)
                    .orElseThrow(() -> new NotFoundException("Conta", request.accountId()));
            if (account.isArchived()) {
                throw new BusinessRuleException("ACCOUNT_ARCHIVED",
                        "Uma conta arquivada não pode receber lançamentos recorrentes.");
            }
            commitment.setAccount(account);
            commitment.setCreditCard(null);
        } else if (target == RecurrenceTarget.CREDIT_CARD_PURCHASE) {
            CreditCard card = cards.findByIdAndUserId(request.creditCardId(), userId)
                    .orElseThrow(() -> new NotFoundException("Cartão", request.creditCardId()));
            if (card.isArchived()) {
                throw new BusinessRuleException("CARD_ARCHIVED",
                        "Um cartão arquivado não pode receber compras recorrentes.");
            }
            commitment.setCreditCard(card);
            commitment.setAccount(null);
        } else {
            commitment.setAccount(null);
            commitment.setCreditCard(null);
        }
    }

    /**
     * The currency a commitment settles in.
     *
     * <p>For an account or card target the destination owns the currency: a
     * materialized occurrence becomes a real movement there, so any other
     * currency would be unpayable. A projection-only commitment has no
     * destination and may name any supported currency, defaulting to the
     * user's base currency.
     */
    private CurrencyCode deriveCurrency(Long userId, Commitment commitment, String requested) {
        CurrencyCode explicit = CurrencyCode.parseOrNull(requested);
        CurrencyCode destination = destinationCurrency(commitment);
        if (destination == null) {
            return explicit != null ? explicit : settings.baseCurrencyForWrite(userId);
        }
        if (explicit != null && explicit != destination) {
            throw new BusinessRuleException("COMMITMENT_CURRENCY_MISMATCH",
                    ("O destino deste recorrente é em %s e não aceita um compromisso "
                            + "em %s. Não há conversão de moeda.")
                            .formatted(destination.name(), explicit.name()));
        }
        return destination;
    }

    /** Rejects an edit that repoints a commitment at a differently denominated target. */
    private void assertTargetMatchesCurrency(Commitment commitment) {
        CurrencyCode destination = destinationCurrency(commitment);
        if (destination != null && destination != commitment.getCurrency()) {
            throw new BusinessRuleException("COMMITMENT_CURRENCY_MISMATCH",
                    ("Este recorrente é em %s e não pode ter um destino em %s.")
                            .formatted(commitment.getCurrency().name(), destination.name()));
        }
    }

    private static CurrencyCode destinationCurrency(Commitment commitment) {
        if (commitment.getAccount() != null) {
            return commitment.getAccount().getCurrency();
        }
        if (commitment.getCreditCard() != null) {
            return commitment.getCreditCard().getCurrency();
        }
        return null;
    }

    /**
     * A commitment's currency is immutable: its occurrence history and every
     * materialized movement are denominated in it.
     */
    private void assertCurrencyUnchanged(Commitment commitment, String requested) {
        CurrencyCode explicit = CurrencyCode.parseOrNull(requested);
        if (explicit != null && explicit != commitment.getCurrency()) {
            throw new BusinessRuleException("CURRENCY_IMMUTABLE",
                    ("A moeda de um recorrente não pode ser alterada (%s).")
                            .formatted(commitment.getCurrency().name()));
        }
    }

    /** What {@link #keepThePast} needs from a bill as it was before a change. */
    private record Before(LocalDate today, CommitmentCadence cadence, Integer dueDay,
                          LocalDate startDate, LocalDate endDate, boolean active,
                          ExecutionMode mode, boolean runsItself, LocalDate automationStart,
                          List<LocalDate> pastDates, Commitment calendar) {

        /** {@code today} is read once per change: midnight may pass while it is saved. */
        static Before of(Commitment commitment, LocalDate today) {
            return new Before(today, commitment.getCadence(), commitment.getDueDay(),
                    commitment.getStartDate(), commitment.getEndDate(), commitment.isActive(),
                    commitment.getExecutionMode(), CommitmentService.runsItself(commitment),
                    commitment.automationStart(), RecurrenceCalculator.occurrencesBetween(
                            commitment, commitment.automationStart(), today.minusDays(1)),
                    calendarOf(commitment));
        }

        /** Whether the automatic run could still post this scheduled date. */
        boolean reached(LocalDate scheduledDate) {
            return !scheduledDate.isBefore(automationStart)
                    && (endDate == null || !scheduledDate.isAfter(endDate));
        }
    }

    /** Same rule as {@link CommitmentRepository#findAllAutomaticForUser}. */
    private static boolean runsItself(Commitment commitment) {
        return commitment.isActive()
                && commitment.getExecutionMode() == ExecutionMode.AUTOMATIC
                && commitment.getTargetKind() != RecurrenceTarget.PROJECTION_ONLY;
    }

    /**
     * Applied to every change of a bill, in the same transaction. A new
     * schedule, a switch to automatic and a bill brought back move the
     * automation horizon forward, so the change never makes the run post the
     * past. What the run still had to post is left to the person, also when the
     * bill stops running by itself, and a period already dealt with is not owed
     * again on its new date.
     */
    private void keepThePast(Commitment commitment, Before before) {
        LocalDate today = before.today();
        boolean rescheduled = commitment.getCadence() != before.cadence()
                || !commitment.getStartDate().equals(before.startDate())
                || commitment.getCadence() == CommitmentCadence.MONTHLY
                && !Objects.equals(commitment.getDueDay(), before.dueDay());
        boolean madeAutomatic = before.mode() == ExecutionMode.MANUAL
                && commitment.getExecutionMode() == ExecutionMode.AUTOMATIC;
        boolean resumed = !before.active() && commitment.isActive();
        boolean reopened = before.endDate() != null && before.endDate().isBefore(today)
                && (commitment.getEndDate() == null
                || commitment.getEndDate().isAfter(before.endDate()));
        boolean movesHorizon = rescheduled || madeAutomatic || resumed || reopened;
        boolean stopped = before.runsItself() && !runsItself(commitment);
        if (!movesHorizon && !stopped) {
            return;
        }
        if (movesHorizon) {
            // What is due on the day a bill turns automatic was the person's to do.
            commitment.advanceAutomationFrom(madeAutomatic ? today.plusDays(1) : today);
        }
        Map<LocalDate, CommitmentOccurrence> rows = rowsByDate(commitment);
        if (before.runsItself()) {
            failUnposted(commitment, before, rows);
        }
        if (rescheduled) {
            settleForNewStart(commitment, before, rows);
            keepOnePerMonth(commitment, before, rows);
            skipDatesNotOwed(commitment, before, rows);
            skipBesideTheEnd(commitment, before, rows);
        }
    }

    /**
     * A start that goes back reaches pending dates again. One is skipped in a
     * period with a posted or reversed date, or with a date from the old start
     * on that stays owed: that period is not owed twice. The period is the month
     * when the bill becomes or stays monthly, else that of the cadence before
     * this change, and a date of the new calendar must share the period of the
     * new cadence too: one month does not settle a year, nor one year a week.
     */
    private void settleForNewStart(Commitment commitment, Before before,
                                   Map<LocalDate, CommitmentOccurrence> rows) {
        CommitmentCadence cadence = commitment.getCadence() == CommitmentCadence.MONTHLY
                ? CommitmentCadence.MONTHLY : before.cadence();
        Commitment calendar = calendarOf(commitment);
        List<LocalDate> settled = rows.values().stream()
                .filter(row -> row.getStatus() == OccurrenceStatus.MATERIALIZED
                        || row.getStatus() == OccurrenceStatus.REVERSED
                        || row.getStatus() != OccurrenceStatus.SKIPPED
                        && !row.getScheduledDate().isBefore(before.startDate())
                        && !commitment.endsBefore(row.getScheduledDate())
                        && (settledOrOwed(commitment, before, row)
                        || row.getScheduledDate().isBefore(before.today())
                        && onCalendar(calendar, row.getScheduledDate())))
                .map(CommitmentOccurrence::getScheduledDate)
                .toList();
        rows.values().stream()
                .filter(row -> row.getStatus() == OccurrenceStatus.SCHEDULED
                        || row.getStatus() == OccurrenceStatus.FAILED)
                .filter(row -> row.getScheduledDate().isBefore(before.startDate())
                        && !row.getScheduledDate().isBefore(commitment.getStartDate()))
                .forEach(row -> {
                    LocalDate date = row.getScheduledDate();
                    List<CommitmentCadence> shared = onCalendar(calendar, date)
                            ? List.of(cadence, commitment.getCadence()) : List.of(cadence);
                    if (settled.stream().anyMatch(other -> shared.stream().allMatch(
                            period -> periodStart(period, date).equals(periodStart(period, other))))) {
                        row.markSkipped();
                        occurrences.save(row);
                    }
                });
    }

    /**
     * A monthly bill owes a month once: of the dates owed in one, the earliest
     * stays and the others from today on are skipped. A date before today is
     * late and stays with the person.
     */
    private void keepOnePerMonth(Commitment commitment, Before before,
                                 Map<LocalDate, CommitmentOccurrence> rows) {
        if (commitment.getCadence() != CommitmentCadence.MONTHLY) {
            return;
        }
        rows.values().stream()
                .filter(row -> row.getStatus() == OccurrenceStatus.SCHEDULED
                        || row.getStatus() == OccurrenceStatus.FAILED)
                // One after the end too: a later end brings it back.
                .filter(row -> settledOrWaiting(commitment, before, row))
                .sorted(Comparator.comparing(CommitmentOccurrence::getScheduledDate))
                .collect(Collectors.groupingBy(row -> YearMonth.from(row.getScheduledDate())))
                .values()
                .forEach(month -> month.stream()
                        .skip(1)
                        .filter(row -> !row.getScheduledDate().isBefore(before.today()))
                        .forEach(row -> {
                            row.markSkipped();
                            occurrences.save(row);
                        }));
    }

    /**
     * Records as failed what was due and not posted yet, for the person to
     * settle. A date the bill no longer has inside its start and end is not owed.
     */
    private void failUnposted(Commitment commitment, Before before,
                              Map<LocalDate, CommitmentOccurrence> rows) {
        LocalDate today = before.today();
        Predicate<LocalDate> owed = date -> before.reached(date)
                && !date.isBefore(commitment.getStartDate())
                && !commitment.endsBefore(date);
        before.pastDates().stream().filter(owed).forEach(date -> rows.computeIfAbsent(date,
                key -> new CommitmentOccurrence(commitment.getUserId(), commitment, key)));
        for (CommitmentOccurrence row : rows.values()) {
            if (row.getStatus() == OccurrenceStatus.SCHEDULED
                    && row.getScheduledDate().isBefore(today)
                    && row.getEffectiveDate().isBefore(today)
                    && owed.test(row.getScheduledDate())) {
                row.markFailed("OCCURRENCE_OWED_BEFORE_CHANGE",
                        "Venceu antes da alteração e ainda não tinha sido lançada. "
                                + "Lance ou pule esta ocorrência.");
                occurrences.save(row);
            }
        }
    }

    /**
     * Skips dates of a new schedule that are not owed, from 30 days back (as far
     * as a pending date still counts as late). With the same cadence, those
     * whose week, month or year already has a settled, failed or moved
     * occurrence, also when that week or month is still to come (a year only up
     * to yesterday); a skip counts only on the calendar the bill had, and a
     * pending one before the start or after the end does not count (after the
     * end it still does for a date that is after the end too). With a new
     * cadence, every past one of a bill that has history and, when it becomes
     * monthly, those of a month already paid, owed or moved, or a date left off
     * the old calendar. An untouched row that this
     * change keeps on the calendar counts as no row from today on in a period
     * paid or owed elsewhere; before today it is late and stays with the person.
     */
    private void skipDatesNotOwed(Commitment commitment, Before before,
                                  Map<LocalDate, CommitmentOccurrence> rows) {
        LocalDate today = before.today();
        CommitmentCadence cadence = commitment.getCadence();
        boolean newCadence = cadence != before.cadence();
        Commitment schedule = calendarOf(commitment);
        // No history: untouched rows that the change drops or the end leaves out.
        if (newCadence && rows.values().stream().allMatch(row -> untouched(row)
                && onCalendar(before.calendar(), row.getScheduledDate())
                && (commitment.endsBefore(row.getScheduledDate())
                        || takenOff(before.calendar(), schedule, row)))) {
            return;
        }
        Set<LocalDate> paid = paidPeriods(commitment, before, rows);
        Set<LocalDate> waiting = rows.values().stream()
                .filter(row -> waitsBeyondEnd(commitment, before, row))
                .map(row -> periodStart(cadence, row.getScheduledDate()))
                .collect(Collectors.toSet());
        // A skipped week says nothing about a whole month, so it is left out then.
        // A skip after the end beside a waiting date is the app's, not the person's.
        Set<LocalDate> dealtWith = newCadence ? paid : rows.values().stream()
                .filter(row -> settledOrOwed(commitment, before, row))
                .filter(row -> row.getStatus() != OccurrenceStatus.SKIPPED
                        || onCalendar(before.calendar(), row.getScheduledDate())
                        && !(commitment.endsBefore(row.getScheduledDate())
                        && waiting.contains(periodStart(cadence, row.getScheduledDate()))))
                .map(row -> periodStart(cadence, row.getScheduledDate()))
                .collect(Collectors.toSet());
        // Else a later end would owe such a period on both dates.
        Predicate<LocalDate> bothBeyondEnd = date -> commitment.endsBefore(date)
                && waiting.contains(periodStart(cadence, date));
        Predicate<LocalDate> notOwed = date -> {
            boolean past = date.isBefore(today);
            boolean dealt = dealtWith.contains(periodStart(cadence, date))
                    || bothBeyondEnd.test(date);
            if (newCadence) {
                return past || cadence == CommitmentCadence.MONTHLY && dealt;
            }
            return dealt && (past || cadence != CommitmentCadence.YEARLY);
        };
        // No period is longer than a year, so this reaches the last one dealt with.
        LocalDate to = Stream.concat(dealtWith.stream(), waiting.stream())
                .reduce(today, (a, b) -> a.isAfter(b) ? a : b)
                .plusYears(1);
        for (LocalDate date : RecurrenceCalculator.occurrencesBetween(
                schedule, today.minusDays(30), to)) {
            CommitmentOccurrence row = rows.get(date);
            // A skip taken back and still ahead is no more owed in a paid period. A row
            // that was off the old calendar is itself the date owed.
            boolean open = row == null || !date.isBefore(today) && untouched(row)
                    && onCalendar(before.calendar(), date)
                    && (paid.contains(periodStart(cadence, date)) || bothBeyondEnd.test(date));
            if (open && notOwed.test(date)) {
                if (row == null) {
                    row = new CommitmentOccurrence(commitment.getUserId(), commitment, date);
                }
                row.markSkipped();
                occurrences.save(row);
                // skipBesideTheEnd must not read this date as one still to pay.
                rows.put(date, row);
            }
        }
    }

    /**
     * A pending date after the end is skipped when its period is now paid, or
     * owed on a date inside the end: a later end would owe it twice. A week or a
     * year of a new cadence does not settle it.
     */
    private void skipBesideTheEnd(Commitment commitment, Before before,
                                  Map<LocalDate, CommitmentOccurrence> rows) {
        CommitmentCadence cadence = commitment.getCadence();
        if (cadence != before.cadence() && cadence != CommitmentCadence.MONTHLY) {
            return;
        }
        Commitment ended = calendarOf(commitment);
        ended.setEndDate(commitment.getEndDate());
        Set<LocalDate> paid = paidPeriods(commitment, before, rows);
        rows.values().stream()
                .filter(row -> waitsBeyondEnd(commitment, before, row))
                .filter(row -> paid.contains(periodStart(cadence, row.getScheduledDate()))
                        || hasDateToPay(ended, rows, row.getScheduledDate()))
                .forEach(row -> {
                    row.markSkipped();
                    occurrences.save(row);
                });
    }

    private static LocalDate periodStart(CommitmentCadence cadence, LocalDate date) {
        return switch (cadence) {
            case WEEKLY -> date.with(DayOfWeek.MONDAY);
            case MONTHLY -> date.withDayOfMonth(1);
            case YEARLY -> date.withDayOfYear(1);
        };
    }

    /** Still as the schedule produced it: not settled, failed or moved. */
    private static boolean untouched(CommitmentOccurrence row) {
        return row.getStatus() == OccurrenceStatus.SCHEDULED
                && row.getScheduledDate().equals(row.getEffectiveDate());
    }

    /** The bill's calendar without its pause or end: both can be undone. */
    private static Commitment calendarOf(Commitment commitment) {
        return new Commitment(commitment.getUserId(), commitment.getDescription(),
                commitment.getAmount(), commitment.getCategory(), commitment.getCadence(),
                commitment.getDueDay(), commitment.getStartDate());
    }

    private static boolean onCalendar(Commitment calendar, LocalDate date) {
        return !RecurrenceCalculator.occurrencesBetween(calendar, date, date).isEmpty();
    }

    /** An untouched row on a date that a change takes off the calendar. */
    private static boolean takenOff(Commitment old, Commitment changed, CommitmentOccurrence row) {
        LocalDate date = row.getScheduledDate();
        return untouched(row) && onCalendar(old, date) && !onCalendar(changed, date);
    }

    /**
     * Settled, failed or moved, or untouched and already off the calendar before
     * this change: only the person leaves a row so. A pending one before the
     * start or after the end is not owed, so it settles nothing.
     */
    private static boolean settledOrOwed(Commitment commitment, Before before,
                                         CommitmentOccurrence row) {
        return settledOrWaiting(commitment, before, row)
                && !waitsBeyondEnd(commitment, before, row);
    }

    /** As {@link #settledOrOwed}, but a pending one after the end counts. */
    private static boolean settledOrWaiting(Commitment commitment, Before before,
                                            CommitmentOccurrence row) {
        LocalDate date = row.getScheduledDate();
        if (pending(row) && date.isBefore(commitment.getStartDate())) {
            return false;
        }
        return !untouched(row) || !onCalendar(before.calendar(), date);
    }

    /** Pending after the end: not owed now, owed again if the end allows. */
    private static boolean waitsBeyondEnd(Commitment commitment, Before before,
                                          CommitmentOccurrence row) {
        return pending(row) && commitment.endsBefore(row.getScheduledDate())
                && settledOrWaiting(commitment, before, row);
    }

    private static boolean pending(CommitmentOccurrence row) {
        return row.getStatus() == OccurrenceStatus.SCHEDULED
                || row.getStatus() == OccurrenceStatus.FAILED;
    }

    /** Periods with a date paid or owed; a skip alone is neither. */
    private static Set<LocalDate> paidPeriods(Commitment commitment, Before before,
                                              Map<LocalDate, CommitmentOccurrence> rows) {
        return rows.values().stream()
                .filter(row -> row.getStatus() != OccurrenceStatus.SKIPPED
                        && settledOrOwed(commitment, before, row))
                .map(row -> periodStart(commitment.getCadence(), row.getScheduledDate()))
                .collect(Collectors.toSet());
    }

    /**
     * Removes the untouched rows that this change takes off the calendar; one
     * that was off before is owed and stays. In the same cadence, so does one
     * from the start on whose period has nothing paid and no date left to pay on
     * the new calendar. Before the start it goes: the calendar gives it back.
     */
    private void pruneStaleScheduledOccurrences(Commitment commitment, Before before) {
        Commitment calendar = calendarOf(commitment);
        Map<LocalDate, CommitmentOccurrence> rows = rowsByDate(commitment);
        Set<LocalDate> paid = paidPeriods(commitment, before, rows);
        occurrences.deleteAll(rows.values().stream()
                .filter(row -> takenOff(before.calendar(), calendar, row))
                .filter(row -> commitment.getCadence() != before.cadence()
                        || row.getScheduledDate().isBefore(commitment.getStartDate())
                        || paid.contains(periodStart(before.cadence(), row.getScheduledDate()))
                        || hasDateToPay(calendar, rows, row.getScheduledDate()))
                .toList());
    }

    /** Whether the period of {@code date} still has a date of the calendar to pay. */
    private static boolean hasDateToPay(Commitment calendar,
                                        Map<LocalDate, CommitmentOccurrence> rows,
                                        LocalDate date) {
        LocalDate from = periodStart(calendar.getCadence(), date);
        LocalDate to = switch (calendar.getCadence()) {
            case WEEKLY -> from.plusWeeks(1).minusDays(1);
            case MONTHLY -> from.plusMonths(1).minusDays(1);
            case YEARLY -> from.plusYears(1).minusDays(1);
        };
        return RecurrenceCalculator.occurrencesBetween(calendar, from, to).stream()
                .map(rows::get)
                .anyMatch(row -> row == null || row.getStatus() == OccurrenceStatus.SCHEDULED
                        || row.getStatus() == OccurrenceStatus.FAILED);
    }

    private Map<Long, Long> failedCountsByCommitment(Long userId) {
        return occurrences.findAllOpenFailures(userId).stream()
                .collect(Collectors.groupingBy(o -> o.getCommitment().getId(), Collectors.counting()));
    }

    private static RecurrenceTarget targetOf(CommitmentRequest request) {
        return Objects.requireNonNullElse(request.targetKind(), RecurrenceTarget.PROJECTION_ONLY);
    }

    private static ExecutionMode modeOf(CommitmentRequest request) {
        return Objects.requireNonNullElse(request.executionMode(), ExecutionMode.MANUAL);
    }

    private Category resolveCategory(Long userId, Long categoryId) {
        // Owner-scoped: another user's category id behaves as absent.
        return categories.findByIdAndUserId(categoryId, userId)
                .orElseThrow(() -> new NotFoundException("Categoria", categoryId));
    }

    private Map<Long, Map<LocalDate, CommitmentOccurrence>> overlayByCommitment(
            Long userId, LocalDate from, LocalDate to) {
        return occurrences.findAllByUserTouchingWindow(userId, from, to).stream()
                .collect(Collectors.groupingBy(o -> o.getCommitment().getId(),
                        Collectors.toMap(CommitmentOccurrence::getScheduledDate,
                                Function.identity())));
    }

    /**
     * When the next pending occurrence falls due, from {@code today} on. It
     * reads the same overlay as the upcoming list, so a moved occurrence counts
     * on its new date and a settled one does not count.
     */
    private static LocalDate nextDueDate(Commitment commitment,
                                         Map<LocalDate, CommitmentOccurrence> rows,
                                         LocalDate today) {
        if (!commitment.isActive()) {
            return null;
        }
        // Two years past the last row there is a free date in every cadence.
        LocalDate last = Stream.concat(
                        Stream.of(today, commitment.getStartDate()), rows.keySet().stream())
                .max(Comparator.naturalOrder())
                .orElseThrow();
        return PendingOccurrences.between(commitment, rows, today, last.plusYears(2)).stream()
                .map(PendingOccurrences.Pending::effectiveDate)
                .filter(date -> !date.isBefore(today))
                .min(Comparator.naturalOrder())
                .orElse(null);
    }

    private Commitment find(Long id) {
        return commitments.findByIdAndUserId(id, currentUser.currentUserId())
                .orElseThrow(() -> new NotFoundException("Compromisso", id));
    }

    /** For writes: must be the first load of the bill in the transaction. */
    private Commitment findForUpdate(Long id) {
        return commitments.findByIdAndUserIdForUpdate(id, currentUser.currentUserId())
                .orElseThrow(() -> new NotFoundException("Compromisso", id));
    }

    private CommitmentResponse toResponse(Commitment commitment, LocalDate reference,
                                          long failedOccurrences) {
        return toResponse(commitment, reference, failedOccurrences, rowsByDate(commitment));
    }

    /** One definition's rows by scheduled date, in a map the caller may add to. */
    private Map<LocalDate, CommitmentOccurrence> rowsByDate(Commitment commitment) {
        return occurrences
                .findAllByCommitmentIdAndUserId(commitment.getId(), commitment.getUserId())
                .stream()
                .collect(Collectors.toMap(CommitmentOccurrence::getScheduledDate,
                        Function.identity(), (first, second) -> first, HashMap::new));
    }

    private CommitmentResponse toResponse(Commitment commitment, LocalDate reference,
                                          long failedOccurrences,
                                          Map<LocalDate, CommitmentOccurrence> rows) {
        boolean legacyProjectionOnly = commitment.getPaymentMethod() == PaymentMethod.CREDIT
                && commitment.getTargetKind() == RecurrenceTarget.PROJECTION_ONLY;
        return new CommitmentResponse(
                commitment.getId(),
                commitment.getDescription(),
                MoneyRules.normalize(commitment.getAmount(), commitment.getCurrency()),
                toCategory(commitment.getCategory()),
                commitment.getCadence(),
                commitment.getDueDay(),
                commitment.getStartDate(),
                commitment.getEndDate(),
                commitment.isActive(),
                commitment.getPaymentMethod(),
                nextDueDate(commitment, rows, reference),
                commitment.getExecutionMode(),
                commitment.getTargetKind(),
                Optional.ofNullable(commitment.getAccount()).map(Account::getId).orElse(null),
                Optional.ofNullable(commitment.getAccount()).map(Account::getName).orElse(null),
                Optional.ofNullable(commitment.getCreditCard()).map(CreditCard::getId).orElse(null),
                Optional.ofNullable(commitment.getCreditCard()).map(CreditCard::getName).orElse(null),
                commitment.getInstallmentCount(),
                legacyProjectionOnly,
                failedOccurrences,
                commitment.getCurrency().name());
    }

    private static CommitmentCategory toCategory(Category category) {
        return new CommitmentCategory(category.getId(), category.getName(), category.getType());
    }
}
