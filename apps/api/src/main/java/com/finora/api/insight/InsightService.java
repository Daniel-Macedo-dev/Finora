package com.finora.api.insight;

import com.finora.api.budget.BudgetDtos.BudgetResponse;
import com.finora.api.budget.BudgetDtos.BudgetStatus;
import com.finora.api.budget.BudgetService;
import com.finora.api.common.money.AppliedRate;
import com.finora.api.common.money.ConvertedTotal;
import com.finora.api.common.money.CurrencyCode;
import com.finora.api.common.money.CurrencyTotals;
import com.finora.api.common.money.MoneyRules;
import com.finora.api.creditcard.CardLimitService;
import com.finora.api.creditcard.CreditCard;
import com.finora.api.creditcard.CreditCardRepository;
import com.finora.api.creditcard.invoice.InvoiceDtos.InvoiceSummaryResponse;
import com.finora.api.creditcard.invoice.InvoiceService;
import com.finora.api.creditcard.invoice.InvoiceStatus;
import com.finora.api.dashboard.DatedAmount;
import com.finora.api.dashboard.TotalsConverter;
import com.finora.api.exchangerate.AppliedRates;
import com.finora.api.exchangerate.ConvertedAmounts;
import com.finora.api.exchangerate.RateBook;
import com.finora.api.goal.GoalDtos.GoalResponse;
import com.finora.api.goal.GoalDtos.GoalStatus;
import com.finora.api.goal.GoalService;
import com.finora.api.identity.CurrentUserProvider;
import com.finora.api.insight.InsightDtos.AggregateCoverage;
import com.finora.api.insight.InsightDtos.Insight;
import com.finora.api.insight.InsightDtos.InsightRule;
import com.finora.api.insight.InsightDtos.InsightSeverity;
import com.finora.api.insight.InsightDtos.InsightsResponse;
import com.finora.api.financialcontext.FinancialContext;
import com.finora.api.financialcontext.FinancialContext.HistoricalAverage;
import com.finora.api.financialcontext.FinancialContextService;
import com.finora.api.settings.AppSettings;
import com.finora.api.settings.SettingsService;
import com.finora.api.transaction.TransactionRepository;
import com.finora.api.transaction.TransactionType;
import com.finora.api.wishlist.PurchaseOption;
import com.finora.api.wishlist.PurchaseOptionKind;
import com.finora.api.wishlist.WishlistItem;
import com.finora.api.wishlist.WishlistItemRepository;
import com.finora.api.wishlist.WishlistStatus;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.LocalDate;
import java.time.YearMonth;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.EnumSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.stream.Collectors;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Deterministic insight rules over real data.
 *
 * <p>Every rule only fires when the data needed to justify it exists — no
 * insight is fabricated from missing data, and none is fabricated from
 * incomparable data either. Two kinds of rule live here and they fail
 * differently:
 *
 * <ul>
 *   <li><strong>Resource-native</strong> — an overdue invoice, a card running
 *       out of limit. Every operand belongs to one card and shares its currency,
 *       so the conclusion is true regardless of what else the ledger holds. These
 *       are never withheld, and they are stated in the card's own currency.</li>
 *   <li><strong>Base-currency aggregate</strong> — expense growth, category
 *       dominance, commitment share, installment burden, goal pace, wishlist
 *       affordability. Each compares or divides amounts drawn from across the
 *       ledger, so it runs on operands that are all in the base currency: either
 *       already there, or converted through the owner's own exchange rates
 *       ({@link Operand}).</li>
 * </ul>
 *
 * <p>An operand that cannot be read in the base currency withholds its rule, and
 * the rule is never approximated. There are two reasons, kept apart in
 * {@link AggregateCoverage}: a quotation is <em>missing</em> (the currency is
 * named, and registering a rate releases the rule), or every quotation exists but
 * one is older than
 * {@link com.finora.api.exchangerate.RatePolicy#STALE_WITHHOLD_DAYS} days (RF-18:
 * {@code actionableBlocked}; the rule is listed under {@code staleRules}, no
 * currency is blamed, and a fresh quotation releases it). A quotation that is only
 * {@code stale} still produces the insight, and the text cites the rate and its
 * date.
 *
 * <p>The note is deliberately narrow: it reports a rule only when the rule had
 * relevant input and a rate problem stopped it. A user with no previous month, no
 * history or no goals is not having a currency problem, and saying otherwise would
 * make an ordinary empty account look broken.
 *
 * <p>Nothing converted is stored: every figure is read, converted for this
 * response and discarded.
 */
@Service
public class InsightService {

    /** Expense growth vs previous month that triggers a warning (20%). */
    static final BigDecimal EXPENSE_INCREASE_THRESHOLD = new BigDecimal("1.20");
    /** Share of total expenses that makes a single category dominant (40%). */
    static final BigDecimal DOMINANT_CATEGORY_SHARE = new BigDecimal("0.40");
    /** Share of average income taken by recurring commitments that deserves attention (30%). */
    static final BigDecimal COMMITMENT_SHARE_THRESHOLD = new BigDecimal("0.30");
    /** Card utilization that deserves attention (80%). */
    static final BigDecimal CARD_UTILIZATION_THRESHOLD = new BigDecimal("80.0");
    /** Days ahead in which an unpaid invoice counts as "due soon". */
    static final int INVOICE_DUE_SOON_DAYS = 7;
    /** Share of average income taken by next month's card installments (30%). */
    static final BigDecimal CARD_BURDEN_THRESHOLD = new BigDecimal("0.30");

    private final TransactionRepository transactions;
    private final BudgetService budgets;
    private final GoalService goals;
    private final WishlistItemRepository wishlist;
    private final FinancialContextService contextService;
    private final SettingsService settings;
    private final CreditCardRepository cards;
    private final CardLimitService cardLimits;
    private final InvoiceService invoices;
    private final CurrentUserProvider currentUser;
    private final TotalsConverter totals;

    public InsightService(TransactionRepository transactions,
                          BudgetService budgets,
                          GoalService goals,
                          WishlistItemRepository wishlist,
                          FinancialContextService contextService,
                          SettingsService settings,
                          CreditCardRepository cards,
                          CardLimitService cardLimits,
                          InvoiceService invoices,
                          CurrentUserProvider currentUser,
                          TotalsConverter totals) {
        this.transactions = transactions;
        this.budgets = budgets;
        this.goals = goals;
        this.wishlist = wishlist;
        this.contextService = contextService;
        this.settings = settings;
        this.cards = cards;
        this.cardLimits = cardLimits;
        this.invoices = invoices;
        this.currentUser = currentUser;
        this.totals = totals;
    }

    /**
     * Accumulates what an exchange rate would have unlocked.
     *
     * <p>A currency is recorded only alongside the rule it actually blocked, so
     * a user who merely owns a dollar card — while every aggregate rule ran
     * fine on reais — is told nothing was withheld, because nothing was.
     *
     * <p>A rule held back only for the age of a rate is remembered separately
     * ({@code staleRules}); one that was also held back for a missing rate is
     * not, because a fresh quotation alone would not release it.
     */
    private static final class Coverage {
        private final EnumSet<CurrencyCode> missing = EnumSet.noneOf(CurrencyCode.class);
        private final EnumSet<InsightRule> unavailable = EnumSet.noneOf(InsightRule.class);
        private final EnumSet<InsightRule> heldForMissingRate = EnumSet.noneOf(InsightRule.class);
        private final EnumSet<InsightRule> heldForAge = EnumSet.noneOf(InsightRule.class);

        void withhold(InsightRule rule, List<String> blockingCurrencies) {
            unavailable.add(rule);
            heldForMissingRate.add(rule);
            blockingCurrencies.forEach(code -> missing.add(CurrencyCode.parse(code)));
        }

        /** Every quotation exists; one is too old to base a verdict on. */
        void withholdStale(InsightRule rule) {
            unavailable.add(rule);
            heldForAge.add(rule);
        }

        /** Lists follow catalogue and declaration order, so runs match. */
        AggregateCoverage toResponse() {
            if (unavailable.isEmpty()) {
                return AggregateCoverage.nothingWithheld();
            }
            List<String> currencies = new ArrayList<>(missing.size());
            missing.forEach(currency -> currencies.add(currency.name()));
            List<String> rules = new ArrayList<>(unavailable.size());
            List<String> stale = new ArrayList<>();
            unavailable.forEach(rule -> {
                rules.add(rule.name());
                if (heldForAge.contains(rule) && !heldForMissingRate.contains(rule)) {
                    stale.add(rule.name());
                }
            });
            return new AggregateCoverage(false, List.copyOf(currencies), List.copyOf(rules),
                    List.copyOf(stale));
        }
    }

    /** Every rule below reads exclusively the authenticated user's data. */
    @Transactional(readOnly = true)
    public InsightsResponse generate(YearMonth month, LocalDate today) {
        Long userId = currentUser.currentUserId();
        List<Insight> insights = new ArrayList<>();
        Coverage coverage = new Coverage();
        AppSettings config = settings.forUser(userId);
        // Converted on today: there is no quotation in the future, and the
        // history is converted day by day inside the context.
        FinancialContext context = contextService.buildConverted(userId, today);
        CurrencyCode base = CurrencyCode.parse(context.baseCurrency());

        // One grouped query spans both months and both rules; the totals and the
        // categories are split out of its rows rather than fetched separately.
        MonthlyExpenses expenses = monthlyExpenses(userId, month, base);

        List<GoalResponse> goalCandidates = goals.listForUser(userId).stream()
                .filter(goal -> goal.status() == GoalStatus.IN_PROGRESS)
                .filter(goal -> goal.suggestedMonthlyContribution() != null)
                .toList();
        List<WishlistItem> itemCandidates = wishlist.findAllByUserIdAndStatusIn(
                userId,
                List.of(WishlistStatus.PLANNING, WishlistStatus.MONITORING,
                        WishlistStatus.READY_TO_BUY))
                .stream()
                .filter(item -> item.getOptions().stream()
                        .anyMatch(option -> option.getKind() == PurchaseOptionKind.CASH))
                .toList();
        TodayRates todayRates = new TodayRates(userId, base, today,
                foreignCurrencies(goalCandidates, itemCandidates, base));

        expenseIncrease(insights, coverage, expenses, base);
        dominantCategory(insights, coverage, expenses, base);
        budgetAlerts(insights, coverage, month, base);
        commitmentShare(insights, coverage, context, base);
        cardInvoiceAlerts(insights, userId, today);
        cardUtilization(insights, userId);
        cardInstallmentBurden(insights, coverage, context, base);
        goalPace(insights, coverage, goalCandidates, context, base, today, todayRates);
        affordableWishlist(insights, coverage, itemCandidates, context, config, base, today,
                todayRates);

        return new InsightsResponse(month, base.name(), List.copyOf(insights),
                coverage.toResponse());
    }

    // ── Operands ─────────────────────────────────────────────────────────────

    /** Whether an operand could be read in the base currency, and if not, why. */
    private enum Verdict {
        USABLE,
        /** A quotation is absent: the blocking currencies say which. */
        RATE_MISSING,
        /** Every quotation exists, one is older than the withholding limit. */
        RATE_STALE
    }

    /**
     * One figure an aggregate rule reasons about, read in the base currency or
     * withheld.
     *
     * <p>A figure already in the base currency is used as it is. A foreign one is
     * used only through a {@code COMPLETE} converted total none of whose rates is
     * {@code actionableBlocked}: a partial total never stands in for the whole,
     * and a verdict is never built on a rate past the limit. The value of a stale
     * one stays readable elsewhere; here it only decides the verdict.
     *
     * @param amount the figure in the base currency; null when withheld, or when
     *     there is genuinely none (a zero-sum history)
     * @param blocking the currencies without a quotation, for
     *     {@link Verdict#RATE_MISSING}
     * @param rates the quotations behind a converted figure, oldest use kept
     * @param converted whether the figure went through the exchange-rate ledger
     */
    private record Operand(BigDecimal amount, Verdict verdict, List<String> blocking,
            List<AppliedRate> rates, boolean converted) {

        static Operand inBase(BigDecimal amount) {
            return new Operand(amount, Verdict.USABLE, List.of(), List.of(), false);
        }

        static Operand missing(List<String> blocking) {
            return new Operand(null, Verdict.RATE_MISSING, List.copyOf(blocking), List.of(),
                    false);
        }

        static Operand stale() {
            return new Operand(null, Verdict.RATE_STALE, List.of(), List.of(), true);
        }

        /**
         * @param fallback the currencies to blame when no conversion was
         *     attempted at all (a payload from before conversion existed)
         */
        static Operand of(ConvertedTotal converted, List<String> fallback) {
            if (converted == null) {
                return missing(fallback);
            }
            if (converted.status() != ConvertedTotal.Status.COMPLETE) {
                return missing(converted.missing().stream()
                        .map(gap -> gap.from().name()).distinct().toList());
            }
            if (converted.appliedRates().stream().anyMatch(AppliedRate::actionableBlocked)) {
                return stale();
            }
            return new Operand(converted.amount(), Verdict.USABLE, List.of(),
                    converted.appliedRates(), true);
        }
    }

    /** A native total: the base figure when everything is in base, else the conversion. */
    private static Operand resolve(CurrencyTotals figures) {
        if (figures.baseComplete()) {
            return Operand.inBase(figures.baseTotal());
        }
        return Operand.of(figures.converted(), figures.unconvertedCurrencies());
    }

    /** A historical average: the base average when everything is in base, else the conversion. */
    private static Operand resolve(HistoricalAverage average) {
        if (average.baseComplete()) {
            return Operand.inBase(average.baseAverage());
        }
        return Operand.of(average.converted(), average.unconvertedCurrencies());
    }

    /**
     * Withholds {@code rule} when any operand is unusable.
     *
     * <p>A missing rate wins over an old one: the rule is then listed with the
     * currencies that lack a quotation and is not a stale rule, because a fresh
     * rate on the old pair would not release it.
     *
     * @return whether the rule was withheld
     */
    private static boolean withheld(Coverage coverage, InsightRule rule, Operand... operands) {
        boolean missing = false;
        boolean stale = false;
        List<String> blocking = new ArrayList<>();
        for (Operand operand : operands) {
            switch (operand.verdict()) {
                case RATE_MISSING -> {
                    missing = true;
                    blocking.addAll(operand.blocking());
                }
                case RATE_STALE -> stale = true;
                case USABLE -> {
                }
            }
        }
        if (missing) {
            coverage.withhold(rule, blocking);
        } else if (stale) {
            coverage.withholdStale(rule);
        }
        return missing || stale;
    }

    /** The figure as the insight states it: a converted one keeps the base's own places. */
    private static BigDecimal amountOf(BigDecimal value, CurrencyCode base, boolean converted) {
        return converted ? ConvertedAmounts.round(value, base) : MoneyRules.normalize(value, base);
    }

    // ── Rates in the text ────────────────────────────────────────────────────

    /** A rate as a person reads it, with at least two decimals ("5,20"). */
    private static String rateText(AppliedRate rate) {
        BigDecimal plain = rate.rate().stripTrailingZeros();
        if (plain.scale() < 2) {
            plain = plain.setScale(2);
        }
        return plain.toPlainString().replace('.', ',');
    }

    private static String citation(AppliedRate rate) {
        return "taxa %s de %s".formatted(rateText(rate), formatDate(rate.rateDate()));
    }

    /**
     * The sentence that owns up to an old quotation, or nothing.
     *
     * <p>Only a {@code stale} rate is cited: a fresh one is the normal case and
     * adds nothing a reader acts on. A rate past the limit never reaches a text,
     * because it withholds the rule instead.
     */
    private static String staleNote(Operand... operands) {
        List<AppliedRate> stale = AppliedRates.merge(
                        Arrays.stream(operands).map(Operand::rates).toList())
                .stream().filter(AppliedRate::stale).toList();
        if (stale.isEmpty()) {
            return "";
        }
        return " Cotação defasada usada na conversão: %s.".formatted(stale.stream()
                .map(rate -> "%s para %s, %s".formatted(rate.from(), rate.to(), citation(rate)))
                .collect(Collectors.joining("; ")));
    }

    /** "à taxa 5,20 de 08/12/2026", the way a directly converted figure says where it came from. */
    private static String conversionNote(List<AppliedRate> rates) {
        return rates.stream()
                .map(rate -> "à " + citation(rate)
                        + (rate.stale() ? ", cotação defasada de %d dias".formatted(rate.ageDays()) : ""))
                .collect(Collectors.joining("; "));
    }

    /**
     * The quotations of today, loaded once and only when a goal or an item is
     * priced in another currency.
     */
    private final class TodayRates {
        private final Long userId;
        private final CurrencyCode base;
        private final LocalDate today;
        private final Set<CurrencyCode> currencies;
        private RateBook book;

        TodayRates(Long userId, CurrencyCode base, LocalDate today, Set<CurrencyCode> currencies) {
            this.userId = userId;
            this.base = base;
            this.today = today;
            this.currencies = currencies;
        }

        RateBook book() {
            if (book == null) {
                book = totals.bookAsOf(userId, base, currencies, today);
            }
            return book;
        }
    }

    private static Set<CurrencyCode> foreignCurrencies(List<GoalResponse> goalCandidates,
            List<WishlistItem> itemCandidates, CurrencyCode base) {
        EnumSet<CurrencyCode> currencies = EnumSet.noneOf(CurrencyCode.class);
        goalCandidates.forEach(goal -> currencies.add(CurrencyCode.parse(goal.currency())));
        itemCandidates.forEach(item -> currencies.add(item.getCurrency()));
        currencies.remove(base);
        return currencies;
    }

    // ── Monthly expenses, grouped ────────────────────────────────────────────

    /** One day's expense of one category in one currency, as the grouped query returns it. */
    private record ExpenseGroup(LocalDate date, Long categoryId, String categoryName,
            CurrencyCode currency, BigDecimal amount) {

        DatedAmount dated() {
            return new DatedAmount(date, currency, amount);
        }
    }

    /**
     * One month's expenses: the native totals per currency (the "is everything
     * already in base" question) and the dated groups a conversion needs.
     *
     * <p>{@code of} rather than {@code ofSnapshots}: these are flows, and a
     * currency whose month happens to net to zero still had events a rate would
     * convert at different moments.
     */
    private record MonthExpenses(CurrencyTotals nativeTotals, List<ExpenseGroup> groups) {

        /** Whether the period had any expense at all, in any currency. */
        boolean any() {
            return nativeTotals.byCurrency().stream().anyMatch(entry -> entry.amount().signum() > 0);
        }

        List<DatedAmount> dated() {
            return groups.stream().map(ExpenseGroup::dated).toList();
        }
    }

    /** Both months and the quotations their conversion needs. */
    private record MonthlyExpenses(MonthExpenses current, MonthExpenses previous, RateBook book) {
    }

    private MonthlyExpenses monthlyExpenses(Long userId, YearMonth month, CurrencyCode base) {
        YearMonth previous = month.minusMonths(1);
        List<ExpenseGroup> currentGroups = new ArrayList<>();
        List<ExpenseGroup> previousGroups = new ArrayList<>();
        // [date, type, categoryId, categoryName, currency, total]
        for (Object[] row : transactions.sumGroupedByDateTypeCategoryAndCurrency(
                userId, previous.atDay(1), month.atEndOfMonth())) {
            if (row[1] != TransactionType.EXPENSE || row[4] == null || row[5] == null) {
                continue;
            }
            LocalDate date = (LocalDate) row[0];
            ExpenseGroup group = new ExpenseGroup(date, (Long) row[2], (String) row[3],
                    (CurrencyCode) row[4], (BigDecimal) row[5]);
            YearMonth rowMonth = YearMonth.from(date);
            if (rowMonth.equals(month)) {
                currentGroups.add(group);
            } else if (rowMonth.equals(previous)) {
                previousGroups.add(group);
            }
        }
        MonthExpenses current = monthExpenses(currentGroups, base);
        MonthExpenses earlier = monthExpenses(previousGroups, base);

        // One book for both months, and none at all when everything is in base.
        EnumSet<CurrencyCode> foreign = EnumSet.noneOf(CurrencyCode.class);
        for (MonthExpenses expenses : List.of(current, earlier)) {
            expenses.groups().forEach(group -> foreign.add(group.currency()));
        }
        foreign.remove(base);
        RateBook book = totals.bookForPeriod(userId, base, foreign, previous.atDay(1),
                month.atEndOfMonth());
        return new MonthlyExpenses(current, earlier, book);
    }

    private static MonthExpenses monthExpenses(List<ExpenseGroup> groups, CurrencyCode base) {
        List<CurrencyTotals.Entry> entries = groups.stream()
                .map(group -> new CurrencyTotals.Entry(group.amount(), group.currency()))
                .toList();
        return new MonthExpenses(CurrencyTotals.of(entries, base), List.copyOf(groups));
    }

    /**
     * A month's expense in the base currency: its native base total when
     * everything is already there, otherwise each {@code (date, currency)} group
     * converted on its own day and rounded once.
     */
    private Operand expenseTotal(MonthExpenses month, RateBook book, CurrencyCode base) {
        if (month.nativeTotals().baseComplete()) {
            return Operand.inBase(month.nativeTotals().baseTotal());
        }
        return Operand.of(totals.ofDated(book, base, month.dated()),
                month.nativeTotals().unconvertedCurrencies());
    }

    // ── Aggregate rules ──────────────────────────────────────────────────────

    /**
     * Growth is a ratio, so both months must be denominated the same way.
     *
     * <p>A month of reais over a month of dollars is not an approximate
     * percentage — it is a number with no meaning. Each month is therefore
     * converted to the base currency day by day, or the rule is withheld.
     */
    private void expenseIncrease(List<Insight> insights, Coverage coverage,
                                 MonthlyExpenses expenses, CurrencyCode base) {
        if (!expenses.current().any() || !expenses.previous().any()) {
            // Nothing to compare. An ordinary absence, not a rate problem.
            return;
        }
        Operand currentTotal = expenseTotal(expenses.current(), expenses.book(), base);
        Operand earlierTotal = expenseTotal(expenses.previous(), expenses.book(), base);
        if (withheld(coverage, InsightRule.EXPENSE_INCREASE, currentTotal, earlierTotal)) {
            return;
        }
        BigDecimal current = currentTotal.amount();
        BigDecimal earlier = earlierTotal.amount();
        if (earlier.signum() <= 0 || current.signum() <= 0) {
            return;
        }
        BigDecimal ratio = current.divide(earlier, MoneyRules.RATE_SCALE, RoundingMode.HALF_UP);
        if (ratio.compareTo(EXPENSE_INCREASE_THRESHOLD) >= 0) {
            BigDecimal percent = ratio.subtract(BigDecimal.ONE)
                    .multiply(BigDecimal.valueOf(100)).setScale(0, RoundingMode.HALF_UP);
            insights.add(new Insight(
                    "EXPENSE_INCREASE",
                    InsightSeverity.WARNING,
                    "Gastos subiram em relação ao mês anterior",
                    "As despesas do mês estão %s%% acima do mês anterior.".formatted(percent)
                            + staleNote(currentTotal, earlierTotal),
                    amountOf(current.subtract(earlier), base,
                            currentTotal.converted() || earlierTotal.converted()),
                    base.name()));
        }
    }

    /**
     * "This category is 40% of your spending" is a claim about the whole month.
     *
     * <p>The denominator is the whole month in the base currency, so a base-only
     * denominator can never inflate a category's share: with foreign expenses
     * present, every {@code (day, category, currency)} group is converted on its
     * own day and summed per category in the base currency.
     */
    private void dominantCategory(List<Insight> insights, Coverage coverage,
                                  MonthlyExpenses expenses, CurrencyCode base) {
        MonthExpenses month = expenses.current();
        if (!month.any()) {
            return;
        }
        Operand monthTotal = expenseTotal(month, expenses.book(), base);
        if (withheld(coverage, InsightRule.CATEGORY_DOMINANT, monthTotal)) {
            return;
        }
        BigDecimal total = monthTotal.amount();
        if (total.signum() <= 0) {
            return;
        }
        Map<Long, List<ExpenseGroup>> byCategory = new TreeMap<>();
        for (ExpenseGroup group : month.groups()) {
            if (group.categoryId() != null) {
                byCategory.computeIfAbsent(group.categoryId(), id -> new ArrayList<>()).add(group);
            }
        }
        String topName = null;
        BigDecimal topAmount = null;
        for (List<ExpenseGroup> groups : byCategory.values()) {
            BigDecimal amount = categoryTotal(groups, month, expenses.book(), base);
            if (amount != null && (topAmount == null || amount.compareTo(topAmount) > 0)) {
                topAmount = amount;
                topName = groups.get(0).categoryName();
            }
        }
        if (topAmount == null) {
            return;
        }
        BigDecimal share = topAmount.divide(total, MoneyRules.RATE_SCALE, RoundingMode.HALF_UP);
        if (share.compareTo(DOMINANT_CATEGORY_SHARE) >= 0) {
            insights.add(new Insight(
                    "CATEGORY_DOMINANT",
                    InsightSeverity.INFO,
                    "Uma categoria concentra os gastos",
                    "%s representa %s%% das despesas do mês.".formatted(
                            topName,
                            share.multiply(BigDecimal.valueOf(100)).setScale(0, RoundingMode.HALF_UP))
                            + staleNote(monthTotal),
                    amountOf(topAmount, base, monthTotal.converted()),
                    base.name()));
        }
    }

    /** One category's month in the base currency; null when it cannot be read. */
    private BigDecimal categoryTotal(List<ExpenseGroup> groups, MonthExpenses month,
            RateBook book, CurrencyCode base) {
        if (month.nativeTotals().baseComplete()) {
            return groups.stream().map(ExpenseGroup::amount).reduce(BigDecimal.ZERO, BigDecimal::add);
        }
        ConvertedTotal converted = totals.ofDated(book, base,
                groups.stream().map(ExpenseGroup::dated).toList());
        return converted.status() == ConvertedTotal.Status.COMPLETE ? converted.amount() : null;
    }

    /**
     * Budget alerts are per budget and already base-denominated.
     *
     * <p>{@code INCOMPLETE} is its own status precisely so a budget with foreign
     * spending in its category can never be called exceeded or healthy from the
     * part that happens to be in reais. Those budgets are reported through
     * coverage instead of through a conclusion.
     */
    private void budgetAlerts(List<Insight> insights, Coverage coverage, YearMonth month,
                              CurrencyCode base) {
        List<BudgetResponse> monthBudgets = budgets.summary(month).budgets();
        monthBudgets.stream()
                .filter(budget -> budget.status() == BudgetStatus.EXCEEDED)
                .forEach(budget -> insights.add(new Insight(
                        "BUDGET_EXCEEDED",
                        InsightSeverity.CRITICAL,
                        "Orçamento estourado: " + budget.category().name(),
                        "O orçamento de %s foi ultrapassado: %s gastos de um limite de %s.".formatted(
                                budget.category().name(),
                                money(budget.consumedAmount(), base),
                                money(budget.limitAmount(), base)),
                        MoneyRules.normalize(
                                budget.consumedAmount().subtract(budget.limitAmount()), base),
                        base.name())));
        monthBudgets.stream()
                .filter(budget -> budget.status() == BudgetStatus.WARNING)
                .forEach(budget -> insights.add(new Insight(
                        "BUDGET_NEAR_LIMIT",
                        InsightSeverity.WARNING,
                        "Orçamento perto do limite: " + budget.category().name(),
                        "%s já consumiu %s%% do limite mensal.".formatted(
                                budget.category().name(),
                                budget.percentUsed().setScale(0, RoundingMode.HALF_UP)),
                        MoneyRules.normalize(budget.remainingAmount(), base),
                        base.name())));
        // RATE_STALE is withheld exactly like INCOMPLETE: every figure is known,
        // but a verdict on a rate older than 30 days is not given, and no alert
        // is emitted for it. It blocks no currency: the rate exists, it is old.
        monthBudgets.stream()
                .filter(budget -> budget.status() == BudgetStatus.INCOMPLETE
                        || budget.status() == BudgetStatus.RATE_STALE)
                .forEach(budget -> coverage.withhold(InsightRule.BUDGET_STATUS,
                        budget.status() == BudgetStatus.INCOMPLETE
                                ? missingCurrencies(budget)
                                : List.of()));
    }

    /**
     * The currencies an INCOMPLETE budget actually lacks a rate for.
     *
     * <p>Read from the converted total's gaps, never from the native totals:
     * {@code unconvertedCurrencies} names every non-base currency present, so it
     * would also blame a currency that converted fine. It is the fallback only
     * when there is no converted total to read.
     */
    private static List<String> missingCurrencies(BudgetResponse budget) {
        ConvertedTotal converted = budget.consumedTotals().converted();
        if (converted == null) {
            return budget.consumedTotals().unconvertedCurrencies();
        }
        return converted.missing().stream().map(gap -> gap.from().name()).distinct().toList();
    }

    /** Commitments over income: a ratio, so both sides must be in the base currency. */
    private void commitmentShare(List<Insight> insights, Coverage coverage,
                                 FinancialContext context, CurrencyCode base) {
        if (!context.averageIncome().anyHistory() || !hasValue(context.monthlyCommitments())) {
            return;
        }
        Operand incomeOperand = resolve(context.averageIncome());
        Operand commitmentsOperand = resolve(context.monthlyCommitments());
        if (withheld(coverage, InsightRule.COMMITMENT_SHARE_HIGH,
                incomeOperand, commitmentsOperand)) {
            return;
        }
        BigDecimal income = incomeOperand.amount();
        BigDecimal commitments = commitmentsOperand.amount();
        if (income == null || income.signum() <= 0 || commitments.signum() <= 0) {
            return;
        }
        BigDecimal share = commitments.divide(income, MoneyRules.RATE_SCALE, RoundingMode.HALF_UP);
        if (share.compareTo(COMMITMENT_SHARE_THRESHOLD) >= 0) {
            insights.add(new Insight(
                    "COMMITMENT_SHARE_HIGH",
                    InsightSeverity.WARNING,
                    "Compromissos recorrentes pesam na renda",
                    "Os compromissos recorrentes do próximo mês somam %s, cerca de %s%% da renda média observada."
                            .formatted(
                                    money(commitments, base),
                                    share.multiply(BigDecimal.valueOf(100)).setScale(0, RoundingMode.HALF_UP))
                            + staleNote(incomeOperand, commitmentsOperand),
                    amountOf(commitments, base, commitmentsOperand.converted()),
                    base.name()));
        }
    }

    /** Next month's card installments already claiming a big slice of the income. */
    private void cardInstallmentBurden(List<Insight> insights, Coverage coverage,
                                       FinancialContext context, CurrencyCode base) {
        if (!context.averageIncome().anyHistory()
                || !hasValue(context.nextMonthCardInstallments())) {
            return;
        }
        Operand incomeOperand = resolve(context.averageIncome());
        Operand installmentsOperand = resolve(context.nextMonthCardInstallments());
        if (withheld(coverage, InsightRule.CARD_INSTALLMENT_BURDEN_HIGH,
                incomeOperand, installmentsOperand)) {
            return;
        }
        BigDecimal income = incomeOperand.amount();
        BigDecimal installments = installmentsOperand.amount();
        if (income == null || income.signum() <= 0 || installments.signum() <= 0) {
            return;
        }
        BigDecimal share = installments.divide(income, MoneyRules.RATE_SCALE, RoundingMode.HALF_UP);
        if (share.compareTo(CARD_BURDEN_THRESHOLD) >= 0) {
            insights.add(new Insight(
                    "CARD_INSTALLMENT_BURDEN_HIGH",
                    InsightSeverity.WARNING,
                    "Parcelas de cartão pesam no próximo mês",
                    ("As parcelas de cartão já programadas para o próximo mês somam %s, cerca de %s%% "
                            + "da renda média observada.").formatted(
                            money(installments, base),
                            share.multiply(BigDecimal.valueOf(100)).setScale(0, RoundingMode.HALF_UP))
                            + staleNote(incomeOperand, installmentsOperand),
                    amountOf(installments, base, installmentsOperand.converted()),
                    base.name()));
        }
    }

    /**
     * A goal's pace is measured against the surplus that would fund it.
     *
     * <p>Both sides therefore have to be the same money. A goal in another
     * currency has its suggested monthly contribution converted into the base
     * currency on today's date, with one rounding, and is then compared with the
     * (resolved) average surplus. Without a quotation the goal is withheld and
     * its currency listed; with a quotation past the limit it is withheld for age.
     */
    private void goalPace(List<Insight> insights, Coverage coverage,
                          List<GoalResponse> candidates, FinancialContext context,
                          CurrencyCode base, LocalDate today, TodayRates rates) {
        if (candidates.isEmpty() || !context.averageSurplus().anyHistory()) {
            // No goal, or no history at all: an ordinary absence, not a rate problem.
            return;
        }
        Operand surplusOperand = resolve(context.averageSurplus());
        if (surplusOperand.verdict() != Verdict.USABLE) {
            // The surplus cannot be read, but the rule is withheld once for every
            // reason: a goal whose currency has no quotation is listed too, so a
            // rate for the surplus alone is not promised to release the rule.
            List<Operand> operands = new ArrayList<>();
            operands.add(surplusOperand);
            for (GoalResponse goal : candidates) {
                if (CurrencyCode.parse(goal.currency()) != base
                        && goal.suggestedMonthlyContribution().signum() > 0) {
                    operands.add(neededInBase(goal, base, today, rates));
                }
            }
            withheld(coverage, InsightRule.GOAL_OFF_PACE, operands.toArray(Operand[]::new));
            return;
        }
        // A usable operand without an amount is a history that nets to exactly
        // zero: a surplus of zero, which funds nothing, not an absence.
        BigDecimal surplus = surplusOperand.amount() == null
                ? MoneyRules.normalize(BigDecimal.ZERO, base)
                : surplusOperand.amount();
        for (GoalResponse goal : candidates) {
            CurrencyCode goalCurrency = CurrencyCode.parse(goal.currency());
            BigDecimal contribution = goal.suggestedMonthlyContribution();
            if (goalCurrency == base) {
                if (contribution.compareTo(surplus) > 0) {
                    insights.add(new Insight(
                            "GOAL_OFF_PACE",
                            InsightSeverity.WARNING,
                            "Meta fora do ritmo: " + goal.name(),
                            ("Para alcançar %s na data desejada seriam necessários %s por mês, acima da sobra média "
                                    + "mensal de %s.").formatted(
                                    goal.name(),
                                    money(contribution, base),
                                    money(surplus, base))
                                    + staleNote(surplusOperand),
                            MoneyRules.normalize(contribution, base),
                            base.name()));
                }
                continue;
            }
            if (contribution.signum() <= 0) {
                // A goal that asks for nothing is not behind pace, and wants no quotation.
                continue;
            }
            Operand needed = neededInBase(goal, base, today, rates);
            if (withheld(coverage, InsightRule.GOAL_OFF_PACE, needed)) {
                continue;
            }
            if (needed.amount().signum() <= 0) {
                // Rounded to nothing in the base currency: there is no amount to state.
                continue;
            }
            if (needed.amount().compareTo(surplus) > 0) {
                insights.add(new Insight(
                        "GOAL_OFF_PACE",
                        InsightSeverity.WARNING,
                        "Meta fora do ritmo: " + goal.name(),
                        ("Para alcançar %s na data desejada seriam necessários %s por mês "
                                + "(%s, %s), acima da sobra média mensal de %s.").formatted(
                                goal.name(),
                                money(contribution, goalCurrency),
                                money(needed.amount(), base),
                                conversionNote(needed.rates()),
                                money(surplus, base))
                                + staleNote(surplusOperand),
                        amountOf(needed.amount(), base, true),
                        base.name()));
            }
        }
    }

    /** A foreign goal's suggested monthly contribution read in the base currency on today's rates. */
    private Operand neededInBase(GoalResponse goal, CurrencyCode base, LocalDate today,
                                 TodayRates rates) {
        CurrencyCode goalCurrency = CurrencyCode.parse(goal.currency());
        ConvertedTotal converted = totals.ofDated(rates.book(), base,
                List.of(new DatedAmount(today, goalCurrency, goal.suggestedMonthlyContribution())));
        return Operand.of(converted, List.of(goalCurrency.name()));
    }

    /** The cheapest cash option of an item, in the item's own currency. */
    private static BigDecimal cheapestCash(WishlistItem item) {
        return item.getOptions().stream()
                .filter(option -> option.getKind() == PurchaseOptionKind.CASH)
                .map(PurchaseOption::nominalCost)
                .min(Comparator.naturalOrder())
                .orElseThrow();
    }

    /** A foreign item's cheapest cash cost read in the base currency on today's rates. */
    private Operand costInBase(WishlistItem item, BigDecimal cheapest, CurrencyCode base,
                               LocalDate today, TodayRates rates) {
        CurrencyCode itemCurrency = item.getCurrency();
        ConvertedTotal converted = totals.ofDated(rates.book(), base,
                List.of(new DatedAmount(today, itemCurrency, cheapest)));
        return Operand.of(converted, List.of(itemCurrency.name()));
    }

    /**
     * "You can afford this" is the most actionable thing the dashboard says.
     *
     * <p>So the buffer is subtracted only once the cash it is subtracted from is
     * proven to be in the base currency, and an item priced in another currency
     * is measured against it only through a conversion on today's date, with one
     * rounding. No quotation, or one past the limit, means no positive verdict:
     * the item is withheld and listed.
     */
    private void affordableWishlist(List<Insight> insights, Coverage coverage,
                                    List<WishlistItem> candidates, FinancialContext context,
                                    AppSettings config, CurrencyCode base, LocalDate today,
                                    TodayRates rates) {
        if (candidates.isEmpty()) {
            return;
        }
        Operand cash = resolve(context.availableCash());
        if (cash.verdict() != Verdict.USABLE) {
            // The cash cannot be read, but the rule is withheld once for every
            // reason: an item whose currency has no quotation is listed too.
            List<Operand> operands = new ArrayList<>();
            operands.add(cash);
            for (WishlistItem item : candidates) {
                if (item.getCurrency() != base) {
                    operands.add(costInBase(item, cheapestCash(item), base, today, rates));
                }
            }
            withheld(coverage, InsightRule.WISHLIST_AFFORDABLE, operands.toArray(Operand[]::new));
            return;
        }
        BigDecimal spendable = MoneyRules.normalize(
                cash.amount().subtract(config.getMinimumCashBuffer()), base);
        for (WishlistItem item : candidates) {
            BigDecimal cheapest = cheapestCash(item);
            CurrencyCode itemCurrency = item.getCurrency();
            Operand cost;
            String stated;
            if (itemCurrency == base) {
                cost = Operand.inBase(cheapest);
                stated = money(cheapest, base);
            } else {
                cost = costInBase(item, cheapest, base, today, rates);
                if (withheld(coverage, InsightRule.WISHLIST_AFFORDABLE, cost)) {
                    continue;
                }
                stated = "%s (%s, %s)".formatted(money(cheapest, itemCurrency),
                        money(cost.amount(), base), conversionNote(cost.rates()));
            }
            if (spendable.signum() <= 0 || cost.amount().compareTo(spendable) > 0) {
                continue;
            }
            insights.add(new Insight(
                    "WISHLIST_AFFORDABLE",
                    InsightSeverity.POSITIVE,
                    "Compra viável: " + item.getName(),
                    ("%s pode ser comprado à vista por %s mantendo a reserva mínima de caixa. "
                            + "Veja a análise completa na lista de desejos.").formatted(
                            item.getName(), stated)
                            + staleNote(cash),
                    amountOf(cost.amount(), base, cost.converted()),
                    base.name()));
        }
    }

    // ── Resource-native rules ────────────────────────────────────────────────

    /**
     * Overdue invoices are critical; invoices due within the next days warn.
     *
     * <p>Native to one card: the outstanding amount, the invoice and the card
     * share a denomination, so this stays true and stays visible however many
     * currencies the rest of the ledger holds.
     */
    private void cardInvoiceAlerts(List<Insight> insights, Long userId, LocalDate today) {
        for (CreditCard card : cards.findAllByUserIdOrderByArchivedAscNameAsc(userId)) {
            CurrencyCode currency = card.getCurrency();
            for (InvoiceSummaryResponse invoice : invoices.listForCard(card.getId(), today)) {
                if (invoice.outstandingAmount().signum() <= 0) {
                    continue;
                }
                if (invoice.status() == InvoiceStatus.OVERDUE) {
                    insights.add(new Insight(
                            "INVOICE_OVERDUE",
                            InsightSeverity.CRITICAL,
                            "Fatura vencida: " + card.getName(),
                            "A fatura de %s venceu em %s com %s em aberto.".formatted(
                                    card.getName(),
                                    formatDate(invoice.dueDate()),
                                    money(invoice.outstandingAmount(), currency)),
                            MoneyRules.normalize(invoice.outstandingAmount(), currency),
                            currency.name()));
                } else if (!invoice.dueDate().isBefore(today)
                        && !invoice.dueDate().isAfter(today.plusDays(INVOICE_DUE_SOON_DAYS))) {
                    boolean partial = invoice.amountPaid().signum() > 0;
                    insights.add(new Insight(
                            "INVOICE_DUE_SOON",
                            InsightSeverity.WARNING,
                            "Fatura vence em breve: " + card.getName(),
                            (partial
                                    ? "A fatura de %s vence em %s e ainda tem %s em aberto após pagamento parcial."
                                    : "A fatura de %s vence em %s com %s em aberto.").formatted(
                                    card.getName(),
                                    formatDate(invoice.dueDate()),
                                    money(invoice.outstandingAmount(), currency)),
                            MoneyRules.normalize(invoice.outstandingAmount(), currency),
                            currency.name()));
                }
            }
        }
    }

    /**
     * High utilization means little limit left for the month's remaining
     * spending. Limit, used and available all belong to the same card, and the
     * percentage between two of them is dimensionless — so this is native too.
     */
    private void cardUtilization(List<Insight> insights, Long userId) {
        for (CreditCard card : cards.findAllByUserIdOrderByArchivedAscNameAsc(userId)) {
            if (card.isArchived()) {
                continue;
            }
            CurrencyCode currency = card.getCurrency();
            var limit = cardLimits.limitOf(card);
            if (limit.utilizationPercent().compareTo(CARD_UTILIZATION_THRESHOLD) >= 0) {
                insights.add(new Insight(
                        "CARD_UTILIZATION_HIGH",
                        InsightSeverity.WARNING,
                        "Limite quase comprometido: " + card.getName(),
                        "O cartão %s está com %s%% do limite em uso; restam %s disponíveis.".formatted(
                                card.getName(),
                                limit.utilizationPercent().setScale(0, RoundingMode.HALF_UP),
                                money(limit.availableLimit(), currency)),
                        MoneyRules.normalize(limit.availableLimit(), currency),
                        currency.name()));
            }
        }
    }

    // ── Helpers ──────────────────────────────────────────────────────────────

    /** Whether the grouping holds anything positive, in any currency. */
    private static boolean hasValue(CurrencyTotals totals) {
        return totals.byCurrency().stream().anyMatch(entry -> entry.amount().signum() > 0);
    }

    private static String formatDate(LocalDate date) {
        return date.format(java.time.format.DateTimeFormatter.ofPattern("dd/MM/yyyy"));
    }

    /** Formats in the currency the amount is actually denominated in. */
    private static String money(BigDecimal value, CurrencyCode currency) {
        return MoneyRules.format(value, currency);
    }
}
