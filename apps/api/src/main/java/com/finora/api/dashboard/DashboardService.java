package com.finora.api.dashboard;

import com.finora.api.account.AccountService;
import com.finora.api.budget.BudgetDtos.BudgetSummaryResponse;
import com.finora.api.budget.BudgetService;
import com.finora.api.commitment.CommitmentService;
import com.finora.api.commitment.occurrence.CommitmentOccurrenceRepository;
import com.finora.api.common.money.ConvertedTotal;
import com.finora.api.common.money.CurrencyCode;
import com.finora.api.common.money.CurrencyTotals;
import com.finora.api.common.money.CurrencyTotals.Entry;
import com.finora.api.common.money.MoneyRules;
import com.finora.api.creditcard.CardLimitService;
import com.finora.api.creditcard.CreditCard;
import com.finora.api.creditcard.CreditCardRepository;
import com.finora.api.creditcard.adjustment.InvoiceAdjustmentRepository;
import com.finora.api.creditcard.installment.CardInstallmentRepository;
import com.finora.api.creditcard.invoice.InvoiceDtos.InvoiceSummaryResponse;
import com.finora.api.creditcard.invoice.InvoiceService;
import com.finora.api.creditcard.invoice.InvoiceStatus;
import com.finora.api.creditcard.purchase.CardPurchaseRepository;
import com.finora.api.creditcard.purchase.PurchaseStatus;
import com.finora.api.dashboard.DashboardDtos.BudgetOverview;
import com.finora.api.dashboard.DashboardDtos.CardInvoiceBrief;
import com.finora.api.dashboard.DashboardDtos.CardsOverview;
import com.finora.api.dashboard.DashboardDtos.CategoryShare;
import com.finora.api.dashboard.DashboardDtos.DashboardResponse;
import com.finora.api.dashboard.DashboardDtos.FutureCashEvent;
import com.finora.api.dashboard.DashboardDtos.FutureCashOverview;
import com.finora.api.dashboard.DashboardDtos.MonthTrendPoint;
import com.finora.api.dashboard.DashboardDtos.MonthTrendSeries;
import com.finora.api.dashboard.DashboardDtos.ProjectedBalance;
import com.finora.api.dashboard.DashboardDtos.RecentCardPurchase;
import com.finora.api.dashboard.MonthlyFlowsReader.MonthlyFlows;
import com.finora.api.exchangerate.RateBook;
import com.finora.api.forecast.ForecastDtos;
import com.finora.api.forecast.ForecastService;
import com.finora.api.goal.GoalService;
import com.finora.api.identity.CurrentUserProvider;
import com.finora.api.settings.SettingsService;
import com.finora.api.transaction.TransactionDtos.TransactionResponse;
import com.finora.api.transaction.TransactionRepository;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.LocalDate;
import java.time.YearMonth;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.EnumMap;
import java.util.EnumSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * The month at a glance, assembled without ever adding two currencies.
 *
 * <p>Every rollup here is grouped in the database by the currency the amount is
 * denominated in, and the grouping survives all the way into the response as a
 * {@link CurrencyTotals}. A base-currency-only user therefore sees exactly the
 * same single figures as before; a user with foreign money sees each currency on
 * its own, and the derived ratios that would have needed a conversion are
 * reported as unavailable rather than computed over a subset.
 */
@Service
public class DashboardService {

    static final int TREND_MONTHS = 6;
    static final int TOP_CATEGORIES = 5;

    private final TransactionRepository transactions;
    private final AccountService accountService;
    private final BudgetService budgets;
    private final CommitmentService commitments;
    private final GoalService goals;
    private final CreditCardRepository cards;
    private final CardInstallmentRepository installments;
    private final InvoiceAdjustmentRepository adjustments;
    private final CardPurchaseRepository purchases;
    private final CardLimitService limits;
    private final InvoiceService invoices;
    private final ForecastService forecast;
    private final CommitmentOccurrenceRepository occurrences;
    private final SettingsService settings;
    private final CurrentUserProvider currentUser;
    private final MonthlyFlowsReader flowsReader;
    private final TotalsConverter converter;

    public DashboardService(TransactionRepository transactions,
                            AccountService accountService,
                            BudgetService budgets,
                            CommitmentService commitments,
                            GoalService goals,
                            CreditCardRepository cards,
                            CardInstallmentRepository installments,
                            InvoiceAdjustmentRepository adjustments,
                            CardPurchaseRepository purchases,
                            CardLimitService limits,
                            InvoiceService invoices,
                            ForecastService forecast,
                            CommitmentOccurrenceRepository occurrences,
                            SettingsService settings,
                            CurrentUserProvider currentUser,
                            MonthlyFlowsReader flowsReader,
                            TotalsConverter converter) {
        this.transactions = transactions;
        this.accountService = accountService;
        this.budgets = budgets;
        this.commitments = commitments;
        this.goals = goals;
        this.cards = cards;
        this.installments = installments;
        this.adjustments = adjustments;
        this.purchases = purchases;
        this.limits = limits;
        this.invoices = invoices;
        this.forecast = forecast;
        this.occurrences = occurrences;
        this.settings = settings;
        this.currentUser = currentUser;
        this.flowsReader = flowsReader;
        this.converter = converter;
    }

    /** Every section below aggregates exclusively the authenticated user's data. */
    @Transactional(readOnly = true)
    public DashboardResponse build(YearMonth month, LocalDate today) {
        Long userId = currentUser.currentUserId();
        CurrencyCode base = settings.forUser(userId).getBaseCurrency();

        // One pass over the trend window answers this month, the previous month
        // and every point of the chart, so nothing is scanned repeatedly.
        YearMonth previousMonth = month.minusMonths(1);
        MonthlyFlows flows = flowsReader.read(
                userId, month.minusMonths(TREND_MONTHS), month, today);

        CurrencyTotals income = flows.income(month, base);
        CurrencyTotals expense = flows.expense(month, base);
        CurrencyTotals previousExpense = flows.expense(previousMonth, base);
        CurrencyTotals monthResult = CurrencyTotals.of(
                flows.signedResultEntries(month), base);

        // Flows convert on the day of each transaction; card expense on the last
        // day of its invoice month, capped at today. One rate book answers the
        // two months involved. For a month further ahead than the next one the
        // card groups still convert at today, which lies before the previous
        // month's first day, so the window opens no later than today.
        LocalDate windowStart = previousMonth.atDay(1).isBefore(today)
                ? previousMonth.atDay(1)
                : today;
        RateBook flowBook = converter.bookForPeriod(userId, base,
                currenciesOf(flows, month, previousMonth),
                windowStart, month.atEndOfMonth());
        ConvertedTotal convertedIncome = converter.ofDated(
                flowBook, base, flows.incomeGroups(month));
        ConvertedTotal convertedExpense = converter.ofDated(
                flowBook, base, flows.expenseGroups(month));
        ConvertedTotal convertedPrevious = converter.ofDated(
                flowBook, base, flows.expenseGroups(previousMonth));
        ConvertedTotal convertedCardExpense = converter.ofDated(
                flowBook, base, flows.cardExpenseGroups(month));
        ConvertedTotal convertedResult = converter.difference(
                base, convertedIncome, convertedExpense);

        // A ratio is only meaningful when both operands are complete in the base
        // currency. Computed over a subset it would read as a statement about the
        // whole month, so it stays null until the converted totals are complete.
        BigDecimal savingsRate = null;
        if (convertedIncome.amount() != null && convertedExpense.amount() != null
                && convertedIncome.amount().signum() > 0) {
            savingsRate = convertedIncome.amount().subtract(convertedExpense.amount())
                    .multiply(BigDecimal.valueOf(100))
                    .divide(convertedIncome.amount(), 1, RoundingMode.HALF_UP);
        }

        BigDecimal variation = null;
        if (convertedExpense.amount() != null && convertedPrevious.amount() != null
                && convertedPrevious.amount().signum() > 0) {
            variation = convertedExpense.amount().subtract(convertedPrevious.amount())
                    .multiply(BigDecimal.valueOf(100))
                    .divide(convertedPrevious.amount(), 1, RoundingMode.HALF_UP);
        }

        BudgetSummaryResponse budgetSummary = budgets.summary(month);
        var upcoming = commitments.upcomingForUser(userId, today, 1);
        // Already converted at today's quotation by the account service.
        CurrencyTotals accountBalances = accountService.overview().totals();
        List<CreditCard> userCards = cards.findAllByUserIdOrderByArchivedAscNameAsc(userId);

        CardsOverview cardsOverview = cardsOverview(userId, userCards, today, base,
                flows.cardExpense(month, base).withConverted(convertedCardExpense));

        // Snapshots (commitments, card debt and limits) convert at today's rate.
        RateBook snapshotBook = converter.bookAsOf(userId, base,
                snapshotCurrencies(upcoming.expenseTotals(), upcoming.incomeTotals(),
                        cardsOverview), today);
        CurrencyTotals upcomingExpense = converted(snapshotBook, upcoming.expenseTotals(), today);
        CurrencyTotals upcomingIncome = converted(snapshotBook, upcoming.incomeTotals(), today);
        if (cardsOverview != null) {
            cardsOverview = new CardsOverview(
                    cardsOverview.cardCount(),
                    converted(snapshotBook, cardsOverview.outstanding(), today),
                    converted(snapshotBook, cardsOverview.availableLimit(), today),
                    cardsOverview.monthCardExpense(),
                    cardsOverview.overdueCount(),
                    cardsOverview.nextDueInvoice(),
                    cardsOverview.recentPurchases());
        }

        return new DashboardResponse(
                month,
                base.name(),
                accountBalances,
                income.withConverted(convertedIncome),
                expense.withConverted(convertedExpense),
                monthResult.withConverted(convertedResult),
                savingsRate,
                previousExpense.withConverted(convertedPrevious),
                variation,
                new BudgetOverview(
                        budgetSummary.totalLimit(),
                        budgetSummary.totalConsumed(),
                        budgetSummary.percentUsed(),
                        budgetSummary.budgets().size(),
                        budgetSummary.warningCount(),
                        budgetSummary.exceededCount(),
                        budgetSummary.incompleteCount(),
                        budgetSummary.staleCount()),
                topCategories(userId, month, flows.expenseByCurrency(month)),
                trend(flows, month, base),

                upcoming.items(),
                upcomingExpense,
                upcomingIncome,
                goals.listForUser(userId).stream()
                        .filter(goal -> goal.status() != com.finora.api.goal.GoalDtos.GoalStatus.ARCHIVED)
                        .toList(),
                transactions.findTop10ByUserIdOrderByOccurredOnDescIdDesc(userId).stream()
                        .map(TransactionResponse::from)
                        .toList(),
                cardsOverview,
                futureCash(userId, base));
    }

    /** Every currency that moved in the two months a conversion covers. */
    private static Set<CurrencyCode> currenciesOf(MonthlyFlows flows, YearMonth... months) {
        Set<CurrencyCode> currencies = EnumSet.noneOf(CurrencyCode.class);
        for (YearMonth month : months) {
            flows.incomeGroups(month).forEach(group -> currencies.add(group.currency()));
            flows.expenseGroups(month).forEach(group -> currencies.add(group.currency()));
        }
        return currencies;
    }

    /** The currencies of every snapshot total the dashboard converts itself. */
    private static Set<CurrencyCode> snapshotCurrencies(CurrencyTotals upcomingExpense,
            CurrencyTotals upcomingIncome, CardsOverview cards) {
        Set<CurrencyCode> currencies = EnumSet.noneOf(CurrencyCode.class);
        List<CurrencyTotals> totals = new ArrayList<>();
        totals.add(upcomingExpense);
        totals.add(upcomingIncome);
        if (cards != null) {
            totals.add(cards.outstanding());
            totals.add(cards.availableLimit());
        }
        for (CurrencyTotals total : totals) {
            total.byCurrency().forEach(
                    amount -> currencies.add(CurrencyCode.valueOf(amount.currency())));
        }
        return currencies;
    }

    private CurrencyTotals converted(RateBook book, CurrencyTotals totals, LocalDate today) {
        return totals.withConverted(converter.ofSnapshot(book, totals, today));
    }

    // ── Sections ────────────────────────────────────────────────────────────

    /**
     * Compact 30-day future-cash view; the forecast service is the single source.
     *
     * <p>A projected balance is one running number. It exists only if everything
     * feeding it settles in one currency — otherwise it is withheld, because a
     * balance that had quietly added dollars to reais would be the single most
     * actionable wrong figure on the page.
     */
    /**
     * Compact 30-day future-cash view; the forecast service is the single source.
     *
     * <p>The forecast now runs one independent balance per currency, so the
     * dashboard consumes those summaries directly instead of the previous
     * conservative mitigation, which hid the whole section as soon as anything
     * foreign existed. A projected balance still only exists per currency —
     * there is no consolidated one — so a mixed user sees one row per currency
     * and no total.
     */
    private FutureCashOverview futureCash(Long userId, CurrencyCode base) {
        var result = forecast.forecastForUser(userId, 30, null);
        long failed = occurrences.findAllOpenFailures(userId).size();

        List<ProjectedBalance> projections = result.byCurrency().stream()
                .map(summary -> new ProjectedBalance(
                        summary.currency(),
                        summary.closingBalance(),
                        summary.firstNegativeDate()))
                .toList();

        FutureCashEvent nextRecurring = firstEvent(result,
                ForecastDtos.ForecastSource.RECURRING_ACCOUNT_OCCURRENCE,
                ForecastDtos.ForecastSource.PROJECTED_RECURRING_CARD_PURCHASE);
        FutureCashEvent nextInvoice = firstEvent(result,
                ForecastDtos.ForecastSource.CARD_INVOICE);

        return new FutureCashOverview(
                base.name(),
                projections,
                nextRecurring,
                nextInvoice,
                failed);
    }

    private static FutureCashEvent firstEvent(ForecastDtos.ForecastResponse result,
            ForecastDtos.ForecastSource... sources) {
        List<ForecastDtos.ForecastSource> wanted = List.of(sources);
        return result.events().stream()
                .filter(event -> wanted.contains(event.source()))
                .findFirst()
                .map(event -> new FutureCashEvent(
                        event.date(), event.description(), event.amount(), event.currency()))
                .orElse(null);
    }

    private CardsOverview cardsOverview(Long userId, List<CreditCard> userCards, LocalDate today,
            CurrencyCode base, CurrencyTotals monthCardExpense) {
        if (userCards.isEmpty()) {
            return null;
        }
        List<Entry> available = new ArrayList<>();
        List<Entry> outstanding = new ArrayList<>();
        int overdueCount = 0;
        CardInvoiceBrief nextDue = null;
        for (CreditCard card : userCards) {
            CurrencyCode cardCurrency = card.getCurrency();
            if (!card.isArchived()) {
                available.add(new Entry(limits.limitOf(card).availableLimit(), cardCurrency));
            }
            for (InvoiceSummaryResponse invoice : invoices.listForCard(card.getId(), today)) {
                if (invoice.outstandingAmount().signum() <= 0) {
                    continue;
                }
                outstanding.add(new Entry(invoice.outstandingAmount(), cardCurrency));
                if (invoice.status() == InvoiceStatus.OVERDUE) {
                    overdueCount++;
                }
                if (nextDue == null || invoice.dueDate().isBefore(nextDue.dueDate())) {
                    nextDue = new CardInvoiceBrief(
                            card.getId(), card.getName(), invoice.id(),
                            invoice.referenceMonth(), invoice.dueDate(),
                            invoice.status(), invoice.outstandingAmount(),
                            cardCurrency.name());
                }
            }
        }
        List<RecentCardPurchase> recent = purchases
                .findTop5ByUserIdAndStatusOrderByPurchaseDateDescIdDesc(userId, PurchaseStatus.ACTIVE)
                .stream()
                .map(p -> new RecentCardPurchase(
                        p.getId(),
                        p.getCard().getId(),
                        p.getCard().getName(),
                        p.getDescription(),
                        p.getPurchaseDate(),
                        MoneyRules.normalize(p.getTotalAmount(), p.getCard().getCurrency()),
                        p.getCard().getCurrency().name(),
                        p.getInstallmentCount()))
                .toList();
        return new CardsOverview(
                userCards.size(),
                // A limit is a snapshot: a card with nothing outstanding has
                // genuinely nothing to convert.
                CurrencyTotals.ofSnapshots(outstanding, base),
                CurrencyTotals.ofSnapshots(available, base),
                // Recognized card expense comes from the same pass as the trend:
                // active installments plus net adjustments of the invoice month.
                // The invoice payment that settles them is cash movement, not a
                // second expense.
                monthCardExpense,
                overdueCount,
                nextDue,
                recent);
    }

    /**
     * Top expense categories of the month, per currency.
     *
     * <p>Regular expenses, card installments and categorized card adjustments
     * are merged — each amount counted exactly once, in its recognition month —
     * but only within the same currency. The share is measured against that
     * currency's own monthly expenses, which is a ratio between two comparable
     * operands rather than a slice of a mixed denominator.
     */
    private List<CategoryShare> topCategories(Long userId, YearMonth month,
            Map<CurrencyCode, BigDecimal> expenseByCurrency) {
        record Key(Long categoryId, CurrencyCode currency) {
        }
        record CategoryTotal(Long id, String name, CurrencyCode currency, BigDecimal amount) {
        }
        Map<Key, CategoryTotal> byKey = new LinkedHashMap<>();
        List<List<Object[]>> sources = List.of(
                transactions.sumExpensesGroupedByCategoryAndCurrency(
                        userId, month.atDay(1), month.atEndOfMonth()),
                installments.sumActiveGroupedByCategoryAndCurrency(userId, month.atDay(1)),
                adjustments.sumActiveNetGroupedByCategoryAndCurrency(userId, month.atDay(1)));
        for (List<Object[]> source : sources) {
            for (Object[] row : source) {
                Long id = (Long) row[0];
                if (id == null) {
                    continue;
                }
                CurrencyCode currency = (CurrencyCode) row[2];
                BigDecimal amount = (BigDecimal) row[3];
                byKey.merge(
                        new Key(id, currency),
                        new CategoryTotal(id, (String) row[1], currency, amount),
                        (a, b) -> new CategoryTotal(id, a.name(), currency,
                                a.amount().add(b.amount())));
            }
        }

        // Bounded output: at most TOP_CATEGORIES per currency, and the catalogue
        // is closed, so this cannot grow with the ledger.
        Map<CurrencyCode, List<CategoryTotal>> perCurrency = new EnumMap<>(CurrencyCode.class);
        for (CategoryTotal total : byKey.values()) {
            if (total.amount().signum() > 0) {
                perCurrency.computeIfAbsent(total.currency(), key -> new ArrayList<>()).add(total);
            }
        }
        List<CategoryShare> shares = new ArrayList<>();
        for (var entry : perCurrency.entrySet()) {
            CurrencyCode currency = entry.getKey();
            BigDecimal denominator = expenseByCurrency.getOrDefault(currency, BigDecimal.ZERO);
            entry.getValue().stream()
                    .sorted(Comparator.comparing(CategoryTotal::amount).reversed())
                    .limit(TOP_CATEGORIES)
                    .forEach(total -> shares.add(new CategoryShare(
                            total.id(),
                            total.name(),
                            MoneyRules.normalize(total.amount(), currency),
                            currency.name(),
                            denominator.signum() > 0
                                    ? total.amount().multiply(BigDecimal.valueOf(100))
                                            .divide(denominator, 1, RoundingMode.HALF_UP)
                                    : null)));
        }
        return List.copyOf(shares);
    }

    /**
     * One homogeneous series per currency that moved in the window.
     *
     * <p>Every series covers the same six months, gaps filled with that
     * currency's own zero, so two series stay comparable point by point without
     * their values ever being added. A user with no movement at all still gets
     * one base-currency series, so the chart has a denomination to label itself
     * with instead of an unlabelled axis.
     */
    private List<MonthTrendSeries> trend(MonthlyFlows flows, YearMonth month, CurrencyCode base) {
        var currencies = new java.util.ArrayList<>(flows.currenciesInWindow());
        if (currencies.isEmpty()) {
            currencies.add(base);
        }
        List<MonthTrendSeries> series = new ArrayList<>();
        for (CurrencyCode currency : currencies) {
            List<MonthTrendPoint> points = new ArrayList<>();
            for (int i = TREND_MONTHS - 1; i >= 0; i--) {
                YearMonth m = month.minusMonths(i);
                Map<CurrencyCode, BigDecimal> income = flows.income().getOrDefault(m, Map.of());
                Map<CurrencyCode, BigDecimal> expense = flows.expenseByCurrency(m);
                points.add(new MonthTrendPoint(
                        m,
                        MoneyRules.normalize(
                                income.getOrDefault(currency, BigDecimal.ZERO), currency),
                        MoneyRules.normalize(
                                expense.getOrDefault(currency, BigDecimal.ZERO), currency)));
            }
            series.add(new MonthTrendSeries(currency.name(), List.copyOf(points)));
        }
        return List.copyOf(series);
    }
}
