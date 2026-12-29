package com.finora.api.forecast;

import com.finora.api.account.Account;
import com.finora.api.account.AccountRepository;
import com.finora.api.category.CategoryType;
import com.finora.api.commitment.Commitment;
import com.finora.api.commitment.CommitmentRepository;
import com.finora.api.commitment.PendingOccurrences;
import com.finora.api.commitment.PendingOccurrences.Pending;
import com.finora.api.commitment.RecurrenceTarget;
import com.finora.api.commitment.occurrence.CommitmentOccurrence;
import com.finora.api.commitment.occurrence.CommitmentOccurrenceConfirmation;
import com.finora.api.commitment.occurrence.CommitmentOccurrenceRepository;
import com.finora.api.common.error.BusinessRuleException;
import com.finora.api.common.error.NotFoundException;
import com.finora.api.common.format.PtBrFormat;
import com.finora.api.common.money.CurrencyCode;
import com.finora.api.common.money.MoneyRules;
import com.finora.api.settings.SettingsService;
import com.finora.api.creditcard.CreditCard;
import com.finora.api.creditcard.InvoiceCycleCalculator;
import com.finora.api.creditcard.InvoiceCycleCalculator.InvoiceCycle;
import com.finora.api.creditcard.adjustment.InvoiceAdjustmentRepository;
import com.finora.api.creditcard.installment.CardInstallmentRepository;
import com.finora.api.creditcard.installment.InstallmentAllocator;
import com.finora.api.creditcard.invoice.CardInvoice;
import com.finora.api.creditcard.invoice.CardInvoiceRepository;
import com.finora.api.creditcard.payment.InvoicePayment;
import com.finora.api.creditcard.payment.InvoicePaymentRepository;
import com.finora.api.identity.CurrentUserProvider;
import com.finora.api.transaction.OwnTransfers;
import com.finora.api.transaction.PaymentMethod;
import com.finora.api.transaction.Transaction;
import com.finora.api.transaction.TransactionRepository;
import com.finora.api.transaction.TransactionType;
import java.math.BigDecimal;
import java.time.Clock;
import java.time.LocalDate;
import java.time.YearMonth;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.EnumMap;
import java.util.IdentityHashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Predicate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Deterministic future cash-flow forecast.
 *
 * <p>The forecast models <em>cash movement</em>, not expense recognition:
 * account income/expenses move cash on their transaction dates, while card
 * spending moves cash only when its invoice falls due. The inputs are
 * combined without double counting:
 *
 * <ol>
 *   <li>opening balances derived as of the current date;</li>
 *   <li>already-recorded future-dated transactions (actuals);</li>
 *   <li>unmaterialized recurring account occurrences (projections — a
 *       materialized occurrence appears through its artifact instead; skipped
 *       and reversed occurrences are excluded; one due today or overdue within
 *       {@link DueEventService#OVERDUE_LOOKBACK_DAYS} moves cash today);</li>
 *   <li>outstanding card invoices at their due dates (net of completed
 *       payments; reversals restore the projection);</li>
 *   <li>completed invoice payments dated after today, on their payment
 *       date;</li>
 *   <li>projected recurring card purchases, split with the real installment
 *       allocator and placed on the real invoice cycle's due dates.</li>
 * </ol>
 *
 * <p>Wishlist options, budgets and goals are intentions, not scheduled cash
 * events — they are never included. Flows that no account can settle (no
 * default payment account, projection-only definitions, account-less
 * transactions) are disclosed as unassigned and never change a balance.
 */
@Service
@Transactional(readOnly = true)
public class ForecastService {

    public static final int DEFAULT_HORIZON_DAYS = 90;
    public static final int MAX_HORIZON_DAYS = 730;
    /** Open upper bound that the database can still compare a date against. */
    private static final LocalDate LATEST_DATE = LocalDate.of(9999, 12, 31);

    private final AccountRepository accounts;
    private final TransactionRepository transactions;
    private final CommitmentRepository commitments;
    private final CommitmentOccurrenceRepository occurrences;
    private final CardInvoiceRepository invoices;
    private final CardInstallmentRepository installments;
    private final InvoiceAdjustmentRepository adjustments;
    private final InvoicePaymentRepository payments;
    private final SettingsService settings;
    private final CurrentUserProvider currentUser;
    private final CommitmentOccurrenceConfirmation confirmation;
    private final Clock clock;

    public ForecastService(AccountRepository accounts,
                           TransactionRepository transactions,
                           CommitmentRepository commitments,
                           CommitmentOccurrenceRepository occurrences,
                           CardInvoiceRepository invoices,
                           CardInstallmentRepository installments,
                           InvoiceAdjustmentRepository adjustments,
                           InvoicePaymentRepository payments,
                           SettingsService settings,
                           CurrentUserProvider currentUser,
                           CommitmentOccurrenceConfirmation confirmation,
                           Clock clock) {
        this.accounts = accounts;
        this.transactions = transactions;
        this.commitments = commitments;
        this.occurrences = occurrences;
        this.invoices = invoices;
        this.installments = installments;
        this.adjustments = adjustments;
        this.payments = payments;
        this.settings = settings;
        this.currentUser = currentUser;
        this.confirmation = confirmation;
        this.clock = clock;
    }

    public ForecastDtos.ForecastResponse forecast(Integer days, Long accountId) {
        return forecastForUser(currentUser.currentUserId(), days, accountId);
    }

    /** Owner-explicit variant for the dashboard and other internal callers. */
    public ForecastDtos.ForecastResponse forecastForUser(Long userId, Integer days, Long accountId) {
        int horizon = days != null ? days : DEFAULT_HORIZON_DAYS;
        if (horizon < 1 || horizon > MAX_HORIZON_DAYS) {
            throw new BusinessRuleException("FORECAST_HORIZON_INVALID",
                    "O horizonte da previsão deve estar entre 1 dia e 24 meses.");
        }
        LocalDate today = LocalDate.now(clock);
        LocalDate end = today.plusDays(horizon);

        List<Account> openAccounts = accounts.findAllByUserIdOrderByDisplayOrderAscNameAsc(userId)
                .stream()
                .filter(account -> !account.isArchived())
                .toList();
        if (accountId != null && openAccounts.stream().noneMatch(a -> a.getId().equals(accountId))) {
            throw new NotFoundException("Conta", accountId);
        }

        // Opening balances are per currency: an account can only contribute to
        // the running balance of the denomination it actually settles in.
        Map<CurrencyCode, BigDecimal> openings = new EnumMap<>(CurrencyCode.class);
        for (Account account : openAccounts) {
            if (accountId != null && !account.getId().equals(accountId)) {
                continue;
            }
            BigDecimal movement = accounts.netMovementThrough(account.getId(), userId, today);
            BigDecimal settled = payments.sumCompletedByAccount(account.getId(), userId, today);
            BigDecimal balance = account.getOpeningBalance()
                    .add(movement != null ? movement : BigDecimal.ZERO)
                    .subtract(settled);
            openings.merge(account.getCurrency(), balance, BigDecimal::add);
        }

        Movements movements = movements(userId, today, end, accountId);
        // Paired after the account filter: one account alone sees its money leave.
        return summarize(today, end, accountId,
                settings.forUser(userId).getBaseCurrency(), openings, movements.events(),
                ownTransferLegs(movements.events(), movements.methods()));
    }

    /**
     * What the next {@code days} days expect to move and the caller does not
     * count, without the two legs of each transfer between own accounts. Only
     * what is left is paired, so a counted side never silences the other one.
     * It only reads and works out no balance.
     */
    public ExternalMovements externalMovements(Long userId, int days,
            Predicate<ForecastDtos.ForecastEvent> counted) {
        LocalDate today = LocalDate.now(clock);
        LocalDate end = today.plusDays(days);
        Movements movements = movements(userId, today, end, null);
        List<ForecastDtos.ForecastEvent> left = movements.events().stream()
                .filter(counted.negate())
                .toList();
        Set<ForecastDtos.ForecastEvent> legs = ownTransferLegs(left, movements.methods());
        return new ExternalMovements(end, settings.forUser(userId).getBaseCurrency(),
                left.stream().filter(event -> !legs.contains(event)).toList());
    }

    /** The window's events in order, and how those that may be transfer legs are paid. */
    private Movements movements(Long userId, LocalDate today, LocalDate end, Long accountId) {
        // One bulk load feeds both recurring collectors: the active definitions
        // and every occurrence row that can matter, grouped by definition. It
        // has no upper bound because an occurrence scheduled beyond the horizon
        // may have been rescheduled to any earlier date.
        List<Commitment> activeCommitments = commitments.findAllByUserIdAndActiveTrue(userId);
        Map<Long, Map<LocalDate, CommitmentOccurrence>> overlay =
                occurrenceOverlay(userId, lookbackStart(today), LATEST_DATE);

        Map<Commitment, List<Pending>> pending = new LinkedHashMap<>();
        for (Commitment commitment : activeCommitments) {
            pending.put(commitment, expectedOccurrences(commitment, overlay, today, end));
        }
        // Asked once for every pending bill, never per definition.
        var question = confirmation.forOwner(userId, pending.values().stream()
                .flatMap(List::stream)
                .map(Pending::effectiveDate)
                .toList());

        // Every saved invoice, one query. No horizon bound: an installment must
        // see a saved due date past it to be left out.
        List<CardInvoice> savedInvoices = invoices
                .findAllByUserIdAndDueDateLessThanEqualOrderByDueDateAsc(userId, LATEST_DATE);

        List<ForecastDtos.ForecastEvent> events = new ArrayList<>();
        // How each event that may be a transfer leg is paid; never in the answer.
        Map<ForecastDtos.ForecastEvent, PaymentMethod> methods = new IdentityHashMap<>();
        collectFutureTransactions(userId, today, end, events, methods);
        collectRecurringAccountOccurrences(pending, question, today, events, methods);
        collectCardInvoices(userId, savedInvoices, today, end, events);
        collectFuturePayments(userId, today, end, events);
        collectProjectedRecurringCardPurchases(
                pending, question, savedInvoices, today, end, events);

        if (accountId != null) {
            Long filter = accountId;
            events = events.stream()
                    .filter(e -> filter.equals(e.accountId()))
                    .toList();
        }
        // Inside one day every outflow counts before every inflow, as in the
        // purchase analysis: the lowest balance never depends on a name. The
        // keys after the description only settle the order of namesakes.
        events = events.stream()
                .sorted(Comparator.comparing(ForecastDtos.ForecastEvent::date)
                        .thenComparing(event -> event.amount().signum() >= 0)
                        .thenComparing(ForecastDtos.ForecastEvent::description)
                        .thenComparing(ForecastDtos.ForecastEvent::transactionId,
                                Comparator.nullsLast(Comparator.naturalOrder()))
                        .thenComparing(ForecastDtos.ForecastEvent::commitmentId,
                                Comparator.nullsLast(Comparator.naturalOrder()))
                        .thenComparing(ForecastDtos.ForecastEvent::scheduledDate,
                                Comparator.nullsLast(Comparator.naturalOrder()))
                        .thenComparing(ForecastDtos.ForecastEvent::invoiceId,
                                Comparator.nullsLast(Comparator.naturalOrder()))
                        // Two payments of one invoice share every key above.
                        .thenComparing(ForecastDtos.ForecastEvent::amount)
                        .thenComparing(ForecastDtos.ForecastEvent::accountId,
                                Comparator.nullsLast(Comparator.naturalOrder())))
                .toList();

        return new Movements(events, methods);
    }

    /** The events that only move money between the person's own accounts. */
    private static Set<ForecastDtos.ForecastEvent> ownTransferLegs(
            List<ForecastDtos.ForecastEvent> events,
            Map<ForecastDtos.ForecastEvent, PaymentMethod> methods) {
        long[] paired = OwnTransfers.paired(events.stream()
                .map(event -> new OwnTransfers.Movement(
                        event.date(),
                        CurrencyCode.parse(event.currency()),
                        event.amount().signum() < 0
                                ? TransactionType.EXPENSE
                                : TransactionType.INCOME,
                        event.accountId(),
                        methods.get(event),
                        event.amount().abs(),
                        1))
                .toList());
        Set<ForecastDtos.ForecastEvent> legs = Collections.newSetFromMap(new IdentityHashMap<>());
        for (int i = 0; i < paired.length; i++) {
            if (paired[i] > 0) {
                legs.add(events.get(i));
            }
        }
        return legs;
    }

    // ── input collectors ─────────────────────────────────────────────────────

    /** Already-recorded transactions dated after today: actual future cash. */
    private void collectFutureTransactions(Long userId, LocalDate today, LocalDate end,
                                           List<ForecastDtos.ForecastEvent> events,
                                           Map<ForecastDtos.ForecastEvent, PaymentMethod> methods) {
        for (Transaction t : transactions.findActiveInForecastWindow(userId, today, end)) {
            BigDecimal amount = t.getType() == TransactionType.INCOME
                    ? t.getAmount()
                    : t.getAmount().negate();
            boolean unassigned = t.getAccount() == null;
            var event = new ForecastDtos.ForecastEvent(
                    t.getOccurredOn(),
                    t.getDescription(),
                    MoneyRules.normalize(amount, t.getCurrency()),
                    // The transaction's own currency. For an account-linked row
                    // a database FK already forces it to equal the account's.
                    t.getCurrency().name(),
                    ForecastDtos.ForecastSource.ACTUAL_TRANSACTION,
                    unassigned ? null : t.getAccount().getId(),
                    unassigned ? null : t.getAccount().getName(),
                    unassigned,
                    t.getCommitmentId(),
                    t.getId(),
                    null,
                    null,
                    null,
                    t.getOccurredOn(),
                    dueStatus(t.getOccurredOn(), today),
                    null,
                    false);
            events.add(event);
            methods.put(event, t.getPaymentMethod());
        }
    }

    /**
     * Unmaterialized recurring occurrences with an account (or no) target.
     * Card-target definitions are projected through their invoices instead.
     */
    private void collectRecurringAccountOccurrences(Map<Commitment, List<Pending>> pending,
                                                    CommitmentOccurrenceConfirmation.Question question,
                                                    LocalDate today,
                                                    List<ForecastDtos.ForecastEvent> events,
                                                    Map<ForecastDtos.ForecastEvent, PaymentMethod> methods) {
        pending.forEach((commitment, occurrencesDue) -> {
            if (commitment.getTargetKind() == RecurrenceTarget.CREDIT_CARD_PURCHASE) {
                return;
            }
            Account account = commitment.getAccount();
            // Still owed when its account is archived, but nothing settles it.
            boolean unassigned = account == null || account.isArchived();
            for (Pending occurrence : occurrencesDue) {
                LocalDate date = occurrence.effectiveDate();
                BigDecimal amount = commitment.getCategory().getType() == CategoryType.INCOME
                        ? commitment.getAmount()
                        : commitment.getAmount().negate();
                var event = new ForecastDtos.ForecastEvent(
                        cashDate(date, today),
                        commitment.getDescription(),
                        MoneyRules.normalize(amount, commitment.getCurrency()),
                        // The commitment settles in its own currency, which the
                        // domain already forces to match its destination account.
                        commitment.getCurrency().name(),
                        ForecastDtos.ForecastSource.RECURRING_ACCOUNT_OCCURRENCE,
                        unassigned ? null : account.getId(),
                        unassigned ? null : account.getName(),
                        unassigned,
                        commitment.getId(),
                        null,
                        null,
                        null,
                        null,
                        date,
                        dueStatus(date, today),
                        occurrence.scheduledDate(),
                        question.asks(commitment, occurrence.status(), date));
                events.add(event);
                methods.put(event, commitment.getPaymentMethod());
            }
        });
    }

    /** Outstanding invoice balances leave cash on their due dates. */
    private void collectCardInvoices(Long userId, List<CardInvoice> savedInvoices,
                                     LocalDate today, LocalDate end,
                                     List<ForecastDtos.ForecastEvent> events) {
        Map<Long, BigDecimal> charges = new HashMap<>();
        for (Object[] row : installments.sumActiveGroupedByInvoiceForUser(userId)) {
            charges.merge((Long) row[0], (BigDecimal) row[1], BigDecimal::add);
        }
        for (Object[] row : adjustments.sumActiveNetGroupedByInvoiceForUser(userId)) {
            charges.merge((Long) row[0], (BigDecimal) row[1], BigDecimal::add);
        }
        Map<Long, BigDecimal> paid = new HashMap<>();
        for (Object[] row : payments.sumCompletedGroupedByInvoiceForUser(userId)) {
            paid.put((Long) row[0], (BigDecimal) row[1]);
        }
        for (CardInvoice invoice : savedInvoices) {
            if (invoice.getDueDate().isAfter(end)) {
                continue;
            }
            BigDecimal outstanding = charges.getOrDefault(invoice.getId(), BigDecimal.ZERO)
                    .subtract(paid.getOrDefault(invoice.getId(), BigDecimal.ZERO));
            if (outstanding.signum() <= 0) {
                continue;
            }
            // Overdue outstanding is payable immediately: it hits cash now.
            LocalDate date = cashDate(invoice.getDueDate(), today);
            CreditCard card = invoice.getCard();
            Account payingAccount = card.getDefaultPaymentAccount();
            boolean unassigned = payingAccount == null || payingAccount.isArchived();
            events.add(new ForecastDtos.ForecastEvent(
                    date,
                    "Fatura %s · %s".formatted(card.getName(),
                            PtBrFormat.month(YearMonth.from(invoice.getReferenceMonth()))),
                    MoneyRules.normalize(outstanding.negate(), card.getCurrency()),
                    // The card is the authority for everything it bills, and its
                    // default payment account is constrained to the same currency.
                    card.getCurrency().name(),
                    ForecastDtos.ForecastSource.CARD_INVOICE,
                    unassigned ? null : payingAccount.getId(),
                    unassigned ? null : payingAccount.getName(),
                    unassigned,
                    null,
                    null,
                    invoice.getId(),
                    card.getId(),
                    null,
                    invoice.getDueDate(),
                    dueStatus(invoice.getDueDate(), today),
                    null,
                    false));
        }
    }

    /**
     * Invoice payments recorded for a later day: the invoice is already reduced
     * by them, and the cash leaves the paying account on that day.
     */
    private void collectFuturePayments(Long userId, LocalDate today, LocalDate end,
                                       List<ForecastDtos.ForecastEvent> events) {
        for (InvoicePayment payment : payments.findCompletedInWindow(userId, today, end)) {
            CardInvoice invoice = payment.getInvoice();
            CreditCard card = invoice.getCard();
            Account account = payment.getAccount();
            events.add(new ForecastDtos.ForecastEvent(
                    payment.getPaidOn(),
                    "Pagamento da fatura %s · %s".formatted(card.getName(),
                            PtBrFormat.month(YearMonth.from(invoice.getReferenceMonth()))),
                    MoneyRules.normalize(payment.getAmount().negate(), account.getCurrency()),
                    account.getCurrency().name(),
                    ForecastDtos.ForecastSource.CARD_INVOICE_PAYMENT,
                    account.getId(),
                    account.getName(),
                    false,
                    null,
                    null,
                    invoice.getId(),
                    card.getId(),
                    null,
                    payment.getPaidOn(),
                    dueStatus(payment.getPaidOn(), today),
                    null,
                    false));
        }
    }

    /**
     * Recurring card purchases not yet materialized: each projected purchase
     * is split by the real installment allocator and lands on the real cycle's
     * invoice due dates. Existing invoice rows only ever contain materialized
     * charges, so the two sources never overlap.
     *
     * <p>Posting reuses the invoice already saved for the card and reference
     * month, so its due date is the real one; the calculated cycle only stands
     * in where no invoice exists yet.
     */
    private void collectProjectedRecurringCardPurchases(Map<Commitment, List<Pending>> pending,
                                                        CommitmentOccurrenceConfirmation.Question question,
                                                        List<CardInvoice> savedInvoices,
                                                        LocalDate today, LocalDate end,
                                                        List<ForecastDtos.ForecastEvent> events) {
        Map<CardMonth, LocalDate> savedDueDates = new HashMap<>();
        for (CardInvoice invoice : savedInvoices) {
            savedDueDates.put(
                    new CardMonth(invoice.getCard().getId(), invoice.getReferenceMonth()),
                    invoice.getDueDate());
        }
        pending.forEach((commitment, purchasesDue) -> {
            if (commitment.getTargetKind() != RecurrenceTarget.CREDIT_CARD_PURCHASE
                    || commitment.getCreditCard() == null) {
                return;
            }
            CreditCard card = commitment.getCreditCard();
            Account payingAccount = card.getDefaultPaymentAccount();
            boolean unassigned = payingAccount == null || payingAccount.isArchived();
            for (Pending occurrence : purchasesDue) {
                LocalDate purchaseDate = occurrence.effectiveDate();
                boolean likelyRecorded = question.asks(
                        commitment, occurrence.status(), purchaseDate);
                List<BigDecimal> amounts;
                try {
                    amounts = InstallmentAllocator.allocate(
                            commitment.getAmount(), commitment.getInstallmentCount(),
                            card.getCurrency());
                } catch (IllegalArgumentException tooSmall) {
                    continue;
                }
                InvoiceCycle first = InvoiceCycleCalculator.cycleForPurchase(
                        card.getClosingDay(), card.getDueDay(), purchaseDate);
                for (int i = 0; i < amounts.size(); i++) {
                    InvoiceCycle cycle = i == 0
                            ? first
                            : InvoiceCycleCalculator.cycleFor(card.getClosingDay(),
                                    card.getDueDay(), first.referenceMonth().plusMonths(i));
                    // The invoice's due date: the horizon and the status follow it.
                    LocalDate dueDate = savedDueDates.getOrDefault(
                            new CardMonth(card.getId(), cycle.referenceMonth()), cycle.dueDate());
                    if (dueDate.isAfter(end)) {
                        continue;
                    }
                    // A saved due date can precede the purchase (the card's days
                    // changed since): money never leaves before the purchase.
                    LocalDate payable = purchaseDate.isAfter(dueDate) ? purchaseDate : dueDate;
                    events.add(new ForecastDtos.ForecastEvent(
                            cashDate(payable, today),
                            "%s (%d/%d) · %s".formatted(commitment.getDescription(),
                                    i + 1, amounts.size(), card.getName()),
                            MoneyRules.normalize(amounts.get(i).negate(), card.getCurrency()),
                            card.getCurrency().name(),
                            ForecastDtos.ForecastSource.PROJECTED_RECURRING_CARD_PURCHASE,
                            unassigned ? null : payingAccount.getId(),
                            unassigned ? null : payingAccount.getName(),
                            unassigned,
                            commitment.getId(),
                            null,
                            null,
                            card.getId(),
                            null,
                            dueDate,
                            dueStatus(dueDate, today),
                            occurrence.scheduledDate(),
                            likelyRecorded));
                }
            }
        });
    }

    /** Money already due leaves (or enters) today, never in the past. */
    private static LocalDate cashDate(LocalDate due, LocalDate today) {
        return due.isBefore(today) ? today : due;
    }

    private static ForecastDtos.DueStatus dueStatus(LocalDate due, LocalDate today) {
        if (due.isBefore(today)) {
            return ForecastDtos.DueStatus.LATE;
        }
        return due.isAfter(today)
                ? ForecastDtos.DueStatus.AHEAD
                : ForecastDtos.DueStatus.DUE_TODAY;
    }

    /** Oldest scheduled date an unposted occurrence may still be collected from. */
    private static LocalDate lookbackStart(LocalDate today) {
        return today.minusDays(DueEventService.OVERDUE_LOOKBACK_DAYS);
    }

    /** Occurrence rows touching the window, one query, grouped by definition. */
    private Map<Long, Map<LocalDate, CommitmentOccurrence>> occurrenceOverlay(
            Long userId, LocalDate from, LocalDate to) {
        Map<Long, Map<LocalDate, CommitmentOccurrence>> overlay = new HashMap<>();
        for (CommitmentOccurrence occurrence : occurrences
                .findAllByUserTouchingWindow(userId, from, to)) {
            overlay.computeIfAbsent(occurrence.getCommitment().getId(), key -> new HashMap<>())
                    .put(occurrence.getScheduledDate(), occurrence);
        }
        return overlay;
    }

    /**
     * One definition's occurrences that remain projections up to {@code end},
     * including those already due: materialized occurrences already count
     * through their artifacts, skipped/reversed ones are excluded, rescheduled
     * ones move to their effective date, and failed ones stay expected.
     */
    private List<Pending> expectedOccurrences(Commitment commitment,
                                              Map<Long, Map<LocalDate, CommitmentOccurrence>> overlay,
                                              LocalDate today, LocalDate end) {
        return PendingOccurrences.between(commitment,
                        overlay.getOrDefault(commitment.getId(), Map.of()),
                        lookbackStart(today), end)
                .stream()
                // Ending leaves the definition active: a moved row scheduled
                // after the end date was cancelled with it.
                .filter(pending -> commitment.getEndDate() == null
                        || !pending.scheduledDate().isAfter(commitment.getEndDate()))
                .filter(pending -> isExpected(commitment, pending.scheduledDate(),
                        pending.effectiveDate(), today, end))
                .toList();
    }

    /**
     * Whether a pending occurrence is still money to move within the horizon.
     * Once due, the look-back applies to its scheduled date (unlike the due
     * events, whose period follows the effective date); a past projection-only
     * occurrence has nothing to execute and is plain history.
     */
    private static boolean isExpected(Commitment commitment, LocalDate scheduled,
                                      LocalDate effective, LocalDate today, LocalDate end) {
        if (effective.isAfter(today)) {
            return !effective.isAfter(end);
        }
        if (effective.isBefore(today)
                && commitment.getTargetKind() == RecurrenceTarget.PROJECTION_ONLY) {
            return false;
        }
        return !scheduled.isBefore(lookbackStart(today));
    }

    // ── aggregation ──────────────────────────────────────────────────────────

    /**
     * Runs one independent forecast per currency, in a single ordered pass.
     *
     * <p>Every accumulator below is keyed by currency, so an event only ever
     * touches the running balance of the denomination it settles in. That is
     * the whole correction: the previous version kept one balance and added
     * dollars into reais, producing the most actionable wrong number the
     * product could show.
     *
     * <p>Nothing else about the algorithm changes. Events arrive already sorted
     * and are emitted in that same order; unassigned events are still disclosed
     * without moving any balance; invoice outflows are still separated from
     * ordinary account expenses; and card spending still reaches cash exactly
     * once, through its invoice. The two legs of a transfer between own
     * accounts count in every total but leave the running balance alone.
     */
    private ForecastDtos.ForecastResponse summarize(LocalDate today, LocalDate end, Long accountId,
                                                    CurrencyCode base,
                                                    Map<CurrencyCode, BigDecimal> openings,
                                                    List<ForecastDtos.ForecastEvent> events,
                                                    Set<ForecastDtos.ForecastEvent> transferLegs) {
        Map<CurrencyCode, Running> byCurrency = new EnumMap<>(CurrencyCode.class);
        // An account's balance seeds its own currency even with no events at
        // all; a zero balance does not, so a base-currency-only user keeps
        // exactly one series and the familiar scalar contract.
        openings.forEach((currency, opening) -> {
            if (opening.signum() != 0) {
                byCurrency.put(currency, new Running(opening, today));
            }
        });

        List<ForecastDtos.ForecastEvent> sealed = new ArrayList<>(events.size());
        for (ForecastDtos.ForecastEvent event : events) {
            CurrencyCode currency = CurrencyCode.parse(event.currency());
            Running state = byCurrency.computeIfAbsent(currency,
                    key -> new Running(openings.getOrDefault(key, BigDecimal.ZERO), today));

            // Before the unassigned exit: a late bill is owed with or without an account.
            if (event.dueStatus() == ForecastDtos.DueStatus.LATE && event.amount().signum() < 0) {
                state.late.add(new Bill(
                        event.commitmentId(), event.scheduledDate(), event.invoiceId()));
                state.lateTotal = state.lateTotal.add(event.amount());
            }

            if (event.unassigned()) {
                // Nothing settles this, so it is disclosed without ever moving a
                // balance — grouped under its own currency like everything else.
                if (event.amount().signum() >= 0) {
                    state.unassignedIn = state.unassignedIn.add(event.amount());
                } else {
                    state.unassignedOut = state.unassignedOut.add(event.amount().negate());
                }
                sealed.add(event);
                continue;
            }

            boolean invoiceLike = event.source() == ForecastDtos.ForecastSource.CARD_INVOICE
                    || event.source() == ForecastDtos.ForecastSource.CARD_INVOICE_PAYMENT
                    || event.source() == ForecastDtos.ForecastSource.PROJECTED_RECURRING_CARD_PURCHASE;
            if (event.amount().signum() >= 0) {
                state.income = state.income.add(event.amount());
            } else if (invoiceLike) {
                state.invoiceOutflows = state.invoiceOutflows.add(event.amount().negate());
            } else {
                state.accountExpenses = state.accountExpenses.add(event.amount().negate());
            }
            state.assignedEvents++;
            if (event.likelyRecorded()) {
                // Events arrive in date order: the first one seen is the earliest.
                if (state.provisionalFrom == null) {
                    state.provisionalFrom = event.date();
                }
                state.likelyRecorded.add(
                        new Bill(event.commitmentId(), event.scheduledDate(), null));
                state.likelyRecordedTotal = state.likelyRecordedTotal.add(event.amount());
            }

            if (!transferLegs.contains(event)) {
                state.balance = state.balance.add(event.amount());
            }
            if (state.balance.compareTo(state.lowest) < 0) {
                state.lowest = state.balance;
                state.lowestDate = event.date();
            }
            if (state.firstNegative == null && state.balance.signum() < 0) {
                state.firstNegative = event.date();
            }
            BigDecimal[] month = state.monthly.computeIfAbsent(
                    YearMonth.from(event.date()),
                    key -> new BigDecimal[] {BigDecimal.ZERO, BigDecimal.ZERO, BigDecimal.ZERO});
            if (event.amount().signum() >= 0) {
                month[0] = month[0].add(event.amount());
            } else {
                month[1] = month[1].add(event.amount().negate());
            }
            month[2] = state.balance;
            sealed.add(ForecastDtos.withBalance(
                    event, MoneyRules.normalize(state.balance, currency)));
        }

        // A user with nothing at all still gets one base-currency series, so an
        // empty forecast keeps its zeros instead of turning every scalar null.
        if (byCurrency.isEmpty()) {
            byCurrency.put(base, new Running(BigDecimal.ZERO, today));
        }

        List<ForecastDtos.ForecastCurrencySummary> summaries = new ArrayList<>();
        byCurrency.forEach((currency, state) -> summaries.add(
                new ForecastDtos.ForecastCurrencySummary(
                        currency.name(),
                        MoneyRules.normalize(state.opening, currency),
                        MoneyRules.normalize(state.income, currency),
                        MoneyRules.normalize(state.accountExpenses, currency),
                        MoneyRules.normalize(state.invoiceOutflows, currency),
                        MoneyRules.normalize(state.balance, currency),
                        MoneyRules.normalize(state.lowest, currency),
                        state.lowestDate,
                        state.firstNegative,
                        MoneyRules.normalize(state.unassignedIn, currency),
                        MoneyRules.normalize(state.unassignedOut, currency),
                        state.assignedEvents,
                        months(state.monthly, currency),
                        !state.likelyRecorded.isEmpty(),
                        state.likelyRecorded.size(),
                        MoneyRules.normalize(state.likelyRecordedTotal, currency),
                        state.provisionalFrom,
                        state.late.size(),
                        MoneyRules.normalize(state.lateTotal, currency))));

        // The scalar contract survives only where it still means something: one
        // currency. A mixed forecast leaves every scalar null rather than
        // sending a figure somebody would act on. An account-filtered forecast
        // is homogeneous by construction, so it always keeps them.
        ForecastDtos.ForecastCurrencySummary only =
                summaries.size() == 1 ? summaries.get(0) : null;

        return new ForecastDtos.ForecastResponse(
                today,
                end,
                accountId,
                base.name(),
                only == null ? null : only.currency(),
                only == null ? null : only.openingBalance(),
                only == null ? null : only.income(),
                only == null ? null : only.accountExpenses(),
                only == null ? null : only.invoiceOutflows(),
                only == null ? null : only.closingBalance(),
                only == null ? null : only.lowestBalance(),
                only == null ? null : only.lowestBalanceDate(),
                only == null ? null : only.firstNegativeDate(),
                only == null ? null : only.unassignedInflows(),
                only == null ? null : only.unassignedOutflows(),
                List.copyOf(summaries),
                sealed,
                only == null ? List.of() : only.months());
    }

    /** Events without balances, and the last day of the window they cover. */
    public record ExternalMovements(LocalDate through, CurrencyCode baseCurrency,
            List<ForecastDtos.ForecastEvent> events) {
    }

    /** {@code methods} is keyed by instances of {@code events}, compared by identity. */
    private record Movements(List<ForecastDtos.ForecastEvent> events,
            Map<ForecastDtos.ForecastEvent, PaymentMethod> methods) {
    }

    /** What identifies an invoice: one per card and reference month. */
    private record CardMonth(Long cardId, YearMonth month) {
    }

    /**
     * One pending bill, however many events it splits into: a recurring
     * occurrence, or a card invoice.
     */
    private record Bill(Long commitmentId, LocalDate scheduledDate, Long invoiceId) {
    }

    /** One currency's running state through the ordered pass. */
    private static final class Running {
        private BigDecimal income = BigDecimal.ZERO;
        private BigDecimal accountExpenses = BigDecimal.ZERO;
        private BigDecimal invoiceOutflows = BigDecimal.ZERO;
        private BigDecimal unassignedIn = BigDecimal.ZERO;
        private BigDecimal unassignedOut = BigDecimal.ZERO;
        private final BigDecimal opening;
        private BigDecimal balance;
        private BigDecimal lowest;
        private LocalDate lowestDate;
        private LocalDate firstNegative;
        private int assignedEvents;
        private final Set<Bill> likelyRecorded = new HashSet<>();
        private BigDecimal likelyRecordedTotal = BigDecimal.ZERO;
        private LocalDate provisionalFrom;
        private final Set<Bill> late = new HashSet<>();
        private BigDecimal lateTotal = BigDecimal.ZERO;
        private final Map<YearMonth, BigDecimal[]> monthly = new LinkedHashMap<>();

        private Running(BigDecimal opening, LocalDate today) {
            this.opening = opening;
            this.balance = opening;
            this.lowest = opening;
            this.lowestDate = today;
            this.firstNegative = opening.signum() < 0 ? today : null;
        }
    }

    private static List<ForecastDtos.ForecastMonth> months(
            Map<YearMonth, BigDecimal[]> monthly, CurrencyCode currency) {
        return monthly.entrySet().stream()
                .map(entry -> new ForecastDtos.ForecastMonth(
                        entry.getKey(),
                        MoneyRules.normalize(entry.getValue()[0], currency),
                        MoneyRules.normalize(entry.getValue()[1], currency),
                        MoneyRules.normalize(
                                entry.getValue()[0].subtract(entry.getValue()[1]), currency),
                        MoneyRules.normalize(entry.getValue()[2], currency)))
                .toList();
    }
}
