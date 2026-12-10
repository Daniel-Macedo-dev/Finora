package com.finora.api.budget;

import com.finora.api.budget.BudgetDtos.BudgetCategory;
import com.finora.api.budget.BudgetDtos.BudgetRequest;
import com.finora.api.budget.BudgetDtos.BudgetResponse;
import com.finora.api.budget.BudgetDtos.BudgetStatus;
import com.finora.api.budget.BudgetDtos.BudgetSummaryResponse;
import com.finora.api.category.Category;
import com.finora.api.category.CategoryRepository;
import com.finora.api.category.CategoryType;
import com.finora.api.common.error.BusinessRuleException;
import com.finora.api.common.error.NotFoundException;
import com.finora.api.common.money.AppliedRate;
import com.finora.api.common.money.ConvertedTotal;
import com.finora.api.common.money.CurrencyCode;
import com.finora.api.common.money.CurrencyTotals;
import com.finora.api.common.money.MissingRate;
import com.finora.api.common.money.MoneyRules;
import com.finora.api.creditcard.adjustment.InvoiceAdjustmentRepository;
import com.finora.api.creditcard.installment.CardInstallmentRepository;
import com.finora.api.exchangerate.AppliedRates;
import com.finora.api.exchangerate.ConversionResult.Converted;
import com.finora.api.exchangerate.ConversionResult.RateMissing;
import com.finora.api.exchangerate.ConvertedAmounts;
import com.finora.api.exchangerate.CurrencyConverter;
import com.finora.api.exchangerate.RateBook;
import com.finora.api.exchangerate.RateBookLoader;
import com.finora.api.identity.CurrentUserProvider;
import com.finora.api.settings.SettingsService;
import com.finora.api.transaction.TransactionRepository;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.Clock;
import java.time.LocalDate;
import java.time.YearMonth;
import java.util.ArrayList;
import java.util.Collection;
import java.util.EnumMap;
import java.util.EnumSet;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Monthly budgets per expense category, always scoped to the authenticated
 * owner. Consumption is derived from the owner's transactions at read time —
 * never stored — so budget figures cannot drift from the transaction history.
 * A budget is WARNING at the owner's configurable threshold and EXCEEDED at
 * 100%; percentUsed may exceed 100.
 *
 * <p>A budget is denominated in the owner's base currency. Spending in the same
 * category can be denominated in another one, and it is brought in through the
 * owner's exchange-rate ledger (design 5.2): every group of
 * {@code (conversion date, category, currency)} is converted on its own,
 * rounded once, and the rounded groups are summed. Nothing converted is stored.
 * The conversion date of a transaction is its own day; card installments and
 * card adjustments have no day, so they use
 * {@code min(end of the reference month, today)}.
 *
 * <p>Two honest outcomes replace a made-up number:
 * <ul>
 *   <li>a group with no applicable rate makes the budget INCOMPLETE — the
 *       remaining amount and percentage are withheld instead of understated,
 *       and the base-currency part is reported as a floor;
 *   <li>a group converted with a rate older than
 *       {@code RatePolicy.STALE_WITHHOLD_DAYS} makes the budget RATE_STALE — the
 *       values stay visible, but no verdict (healthy, warning, exceeded) is
 *       given. A missing rate wins over a stale one.
 * </ul>
 */
@Service
@Transactional
public class BudgetService {

    /** One day's spending in one currency, in one category. */
    private record Flow(LocalDate date, CurrencyCode currency, BigDecimal amount) {
    }

    /** The key of a conversion group inside a category. */
    private record Group(LocalDate date, CurrencyCode currency) {
    }

    /**
     * The outcome of converting some flows into the base currency.
     *
     * @param sum every resolved group (base and converted); only a total when
     *     {@code missing} is empty
     * @param baseOnly the part that was already in the base currency
     * @param applied the distinct rates the converted groups used
     * @param missing one entry per currency that lacked a rate on some date
     * @param foreign whether any group needed a conversion at all
     */
    private record Conversion(BigDecimal sum, BigDecimal baseOnly, List<AppliedRate> applied,
                              List<MissingRate> missing, boolean foreign) {

        static final Conversion NONE =
                new Conversion(BigDecimal.ZERO, BigDecimal.ZERO, List.of(), List.of(), false);

        boolean complete() {
            return missing.isEmpty();
        }

        /** Some rate used is old enough that a verdict built on it is withheld. */
        boolean blocked() {
            return applied.stream().anyMatch(AppliedRate::actionableBlocked);
        }

        /** The consumption a budget reports: the total, or the known floor. */
        BigDecimal consumed() {
            return complete() ? sum : baseOnly;
        }

        /** Null when nothing foreign was involved: there was nothing to convert. */
        ConvertedTotal total(CurrencyCode base) {
            if (!foreign) {
                return null;
            }
            // The groups were already rounded to the base's own places by the
            // converter; normalizing again would widen a yen to "2833.00".
            return ConvertedTotal.of(base, ConvertedAmounts.round(sum, base), applied, missing);
        }
    }

    private final BudgetRepository budgets;
    private final CategoryRepository categories;
    private final TransactionRepository transactions;
    private final CardInstallmentRepository installments;
    private final InvoiceAdjustmentRepository adjustments;
    private final SettingsService settings;
    private final CurrentUserProvider currentUser;
    private final Clock clock;
    private final RateBookLoader rateBooks;
    private final CurrencyConverter converter;

    public BudgetService(BudgetRepository budgets,
                         CategoryRepository categories,
                         TransactionRepository transactions,
                         CardInstallmentRepository installments,
                         InvoiceAdjustmentRepository adjustments,
                         SettingsService settings,
                         CurrentUserProvider currentUser,
                         Clock clock,
                         RateBookLoader rateBooks,
                         CurrencyConverter converter) {
        this.budgets = budgets;
        this.categories = categories;
        this.transactions = transactions;
        this.installments = installments;
        this.adjustments = adjustments;
        this.settings = settings;
        this.currentUser = currentUser;
        this.clock = clock;
        this.rateBooks = rateBooks;
        this.converter = converter;
    }

    /**
     * The month's budgets, consumption included.
     *
     * <p>Consumption for every budget comes from three grouped queries covering
     * the whole month, and the rates from one windowed query: a summary of
     * twenty budgets costs the same round trips as a summary of one.
     */
    @Transactional(readOnly = true)
    public BudgetSummaryResponse summary(YearMonth month) {
        Long userId = currentUser.currentUserId();
        var userSettings = settings.forUser(userId);
        CurrencyCode base = userSettings.getBaseCurrency();
        BigDecimal threshold = userSettings.getBudgetWarningThreshold();

        Map<Long, List<Flow>> consumption = consumptionByCategory(userId, month);
        RateBook book = rateBook(userId, base, month, consumption.values());
        Map<Long, Conversion> conversions = new HashMap<>();
        consumption.forEach((categoryId, flows) ->
                conversions.put(categoryId, convert(flows, base, book)));

        List<BudgetResponse> items = budgets
                .findAllByUserIdAndMonthRefOrderByIdAsc(userId, month.atDay(1)).stream()
                .map(budget -> toResponse(
                        budget,
                        consumption.getOrDefault(budget.getCategory().getId(), List.of()),
                        conversions.getOrDefault(budget.getCategory().getId(), Conversion.NONE),
                        base,
                        threshold))
                .toList();

        BigDecimal totalLimit = items.stream()
                .map(BudgetResponse::limitAmount)
                .reduce(BigDecimal.ZERO, BigDecimal::add);
        BigDecimal totalConsumed = items.stream()
                .map(BudgetResponse::consumedAmount)
                .reduce(BigDecimal.ZERO, BigDecimal::add);

        // Grouping across budgets is safe: each entry keeps its own currency.
        List<CurrencyTotals.Entry> everything = new ArrayList<>();
        for (List<Flow> flows : consumption.values()) {
            everything.addAll(entries(flows));
        }
        CurrencyTotals consumedTotals = forResponse(CurrencyTotals.of(everything, base))
                .withConverted(combine(conversions.values()).total(base));

        int incompleteCount = count(items, BudgetStatus.INCOMPLETE);
        int staleCount = count(items, BudgetStatus.RATE_STALE);
        // A stale budget has every figure, but no verdict: the roll-up cannot
        // call itself complete (or healthy) on top of it.
        boolean complete = incompleteCount == 0 && staleCount == 0;

        return new BudgetSummaryResponse(
                month,
                base.name(),
                ConvertedAmounts.round(totalLimit, base),
                ConvertedAmounts.round(totalConsumed, base),
                consumedTotals,
                complete ? ConvertedAmounts.round(totalLimit.subtract(totalConsumed), base) : null,
                complete ? percent(totalConsumed, totalLimit) : null,
                count(items, BudgetStatus.EXCEEDED),
                count(items, BudgetStatus.WARNING),
                incompleteCount,
                staleCount,
                items);
    }

    /**
     * The totals as the response states them: {@code CurrencyTotals.of} aligns
     * every amount to the storage scale (2), so each one is rescaled here to the
     * fraction digits of its own currency. Nothing else changes, and the
     * {@code converted} total is carried over untouched.
     */
    private static CurrencyTotals forResponse(CurrencyTotals totals) {
        List<CurrencyTotals.CurrencyAmount> byCurrency = totals.byCurrency().stream()
                .map(entry -> new CurrencyTotals.CurrencyAmount(
                        ConvertedAmounts.round(entry.amount(),
                                CurrencyCode.valueOf(entry.currency())),
                        entry.currency()))
                .toList();
        BigDecimal nativeTotal = totals.nativeTotal() == null ? null
                : ConvertedAmounts.round(totals.nativeTotal(),
                        CurrencyCode.valueOf(totals.homogeneousCurrency()));
        BigDecimal baseTotal = totals.baseTotal() == null ? null
                : ConvertedAmounts.round(totals.baseTotal(),
                        CurrencyCode.valueOf(totals.baseCurrency()));
        return new CurrencyTotals(totals.baseCurrency(), byCurrency, totals.homogeneous(),
                totals.homogeneousCurrency(), nativeTotal, totals.baseComplete(), baseTotal,
                totals.unconvertedCurrencies(), totals.converted());
    }

    private static int count(List<BudgetResponse> items, BudgetStatus status) {
        return (int) items.stream().filter(b -> b.status() == status).count();
    }

    @Transactional(readOnly = true)
    public BudgetResponse get(Long id) {
        return read(find(id));
    }

    public BudgetResponse create(BudgetRequest request) {
        return create(request, null);
    }

    /**
     * Same rules as {@link #create(BudgetRequest)}, with the stable identity a
     * budget created offline already carries. The identity has to be attached
     * before the insert — the column is insert-only.
     *
     * @param clientResourceId null for anything created online
     */
    public BudgetResponse create(BudgetRequest request, java.util.UUID clientResourceId) {
        Long userId = currentUser.currentUserId();
        Category category = categories.findByIdAndUserId(request.categoryId(), userId)
                .orElseThrow(() -> new NotFoundException("Categoria", request.categoryId()));
        if (category.getType() != CategoryType.EXPENSE) {
            throw new BusinessRuleException("BUDGET_CATEGORY_NOT_EXPENSE",
                    "Orçamentos só podem ser definidos para categorias de despesa.");
        }
        budgets.findByUserIdAndMonthRefAndCategoryId(userId, request.month().atDay(1), request.categoryId())
                .ifPresent(existing -> {
                    throw new BusinessRuleException("BUDGET_ALREADY_EXISTS",
                            "Já existe um orçamento para essa categoria nesse mês.");
                });
        CurrencyCode base = settings.baseCurrencyForWrite(userId);
        MoneyRules.validateScale(request.limitAmount(), base);
        Budget budget = new Budget(userId, request.month(), category,
                MoneyRules.normalize(request.limitAmount(), base));
        budget.setClientResourceId(clientResourceId);
        return reread(budgets.save(budget));
    }

    public BudgetResponse update(Long id, BudgetRequest request) {
        Budget budget = find(id);
        if (!budget.getMonth().equals(request.month())
                || !budget.getCategory().getId().equals(request.categoryId())) {
            throw new BusinessRuleException("BUDGET_KEY_IMMUTABLE",
                    "O mês e a categoria de um orçamento não podem ser alterados. Exclua e crie um novo.");
        }
        CurrencyCode base = settings.baseCurrencyForWrite(budget.getUserId());
        MoneyRules.validateScale(request.limitAmount(), base);
        budget.setLimitAmount(MoneyRules.normalize(request.limitAmount(), base));
        return reread(budget);
    }

    public void delete(Long id) {
        budgets.delete(find(id));
    }

    private Budget find(Long id) {
        return budgets.findByIdAndUserId(id, currentUser.currentUserId())
                .orElseThrow(() -> new NotFoundException("Orçamento", id));
    }

    private BudgetResponse reread(Budget budget) {
        return read(budget);
    }

    /** One budget's figures, with the same conversion as the summary. */
    private BudgetResponse read(Budget budget) {
        Long userId = budget.getUserId();
        var userSettings = settings.forUser(userId);
        CurrencyCode base = userSettings.getBaseCurrency();
        List<Flow> flows = consumptionByCategory(userId, budget.getMonth())
                .getOrDefault(budget.getCategory().getId(), List.of());
        RateBook book = rateBook(userId, base, budget.getMonth(), List.of(flows));
        return toResponse(budget, flows, convert(flows, base, book), base,
                userSettings.getBudgetWarningThreshold());
    }

    /**
     * Everything spent in every budgeted category this month, tagged with the
     * day it is converted on and the currency it was spent in.
     *
     * <p>Consumption = regular expenses in the month + active card installments
     * whose invoice falls in the month + net card debit adjustments
     * (fees/interest minus categorized credits). Invoice payments never appear
     * here — the installments already did. Transactions carry their own
     * currency and day; card rows inherit the billing card's currency and are
     * dated {@code min(end of the reference month, today)}, so a future month
     * never asks for a rate that cannot exist yet.
     */
    private Map<Long, List<Flow>> consumptionByCategory(Long userId, YearMonth month) {
        Map<Long, List<Flow>> byCategory = new LinkedHashMap<>();
        for (Object[] row : transactions.sumExpensesGroupedByDateCategoryAndCurrency(
                userId, month.atDay(1), month.atEndOfMonth())) {
            byCategory.computeIfAbsent((Long) row[1], key -> new ArrayList<>())
                    .add(new Flow((LocalDate) row[0], (CurrencyCode) row[2], (BigDecimal) row[3]));
        }
        LocalDate cardDate = cardConversionDate(month);
        collectCard(byCategory, cardDate, installments.sumActiveGroupedByCategoryAndCurrency(
                userId, month.atDay(1)));
        collectCard(byCategory, cardDate, adjustments.sumActiveNetGroupedByCategoryAndCurrency(
                userId, month.atDay(1)));
        return byCategory;
    }

    private LocalDate cardConversionDate(YearMonth month) {
        LocalDate today = LocalDate.now(clock);
        LocalDate endOfMonth = month.atEndOfMonth();
        return endOfMonth.isBefore(today) ? endOfMonth : today;
    }

    /** Rows are {@code [categoryId, categoryName, currency, total]}. */
    private static void collectCard(Map<Long, List<Flow>> target, LocalDate date,
                                    List<Object[]> rows) {
        for (Object[] row : rows) {
            Long categoryId = (Long) row[0];
            if (categoryId == null) {
                continue;
            }
            target.computeIfAbsent(categoryId, key -> new ArrayList<>())
                    .add(new Flow(date, (CurrencyCode) row[2], (BigDecimal) row[3]));
        }
    }

    private static List<CurrencyTotals.Entry> entries(List<Flow> flows) {
        return flows.stream()
                .map(flow -> new CurrencyTotals.Entry(flow.amount(), flow.currency()))
                .toList();
    }

    /**
     * The rates the month's foreign spending needs, in one query; null when
     * nothing is foreign, so a base-only month never touches the ledger.
     */
    private RateBook rateBook(Long userId, CurrencyCode base, YearMonth month,
                              Collection<List<Flow>> allFlows) {
        Set<CurrencyCode> foreign = EnumSet.noneOf(CurrencyCode.class);
        for (List<Flow> flows : allFlows) {
            for (Flow flow : flows) {
                if (flow.currency() != base) {
                    foreign.add(flow.currency());
                }
            }
        }
        if (foreign.isEmpty()) {
            return null;
        }
        // The window starts no later than the card date, which is capped at today.
        LocalDate from = month.atDay(1).isBefore(LocalDate.now(clock))
                ? month.atDay(1)
                : LocalDate.now(clock);
        return rateBooks.loadWindow(userId, base, foreign, from, month.atEndOfMonth());
    }

    /**
     * Converts each {@code (date, currency)} group of one category on its own
     * date, rounding per group (the converter rounds once), then sums.
     */
    private Conversion convert(List<Flow> flows, CurrencyCode base, RateBook book) {
        if (flows.isEmpty()) {
            return Conversion.NONE;
        }
        Map<Group, BigDecimal> groups = new LinkedHashMap<>();
        for (Flow flow : flows) {
            groups.merge(new Group(flow.date(), flow.currency()), flow.amount(), BigDecimal::add);
        }

        BigDecimal sum = BigDecimal.ZERO;
        BigDecimal baseOnly = BigDecimal.ZERO;
        boolean foreign = false;
        Map<AppliedRates.RateKey, AppliedRate> applied = new LinkedHashMap<>();
        Map<CurrencyCode, MissingRate> missing = new EnumMap<>(CurrencyCode.class);

        for (Map.Entry<Group, BigDecimal> group : groups.entrySet()) {
            CurrencyCode currency = group.getKey().currency();
            LocalDate date = group.getKey().date();
            BigDecimal amount = group.getValue();
            if (currency == base) {
                sum = sum.add(amount);
                baseOnly = baseOnly.add(amount);
                continue;
            }
            foreign = true;
            switch (converter.convert(book, amount, currency, base, date)) {
                case Converted converted -> {
                    sum = sum.add(converted.amount());
                    AppliedRates.keepOldest(applied, converted.rate());
                }
                case RateMissing gap -> missing.merge(currency,
                        MissingRate.on(currency, base, date), BudgetService::widen);
            }
        }
        return new Conversion(sum, baseOnly, List.copyOf(applied.values()),
                List.copyOf(missing.values()), foreign);
    }

    /** Several categories' conversions as one, for the month's roll-up. */
    private static Conversion combine(Collection<Conversion> all) {
        BigDecimal sum = BigDecimal.ZERO;
        BigDecimal baseOnly = BigDecimal.ZERO;
        boolean foreign = false;
        Map<AppliedRates.RateKey, AppliedRate> applied = new LinkedHashMap<>();
        Map<CurrencyCode, MissingRate> missing = new EnumMap<>(CurrencyCode.class);
        for (Conversion conversion : all) {
            sum = sum.add(conversion.sum());
            baseOnly = baseOnly.add(conversion.baseOnly());
            foreign |= conversion.foreign();
            conversion.applied().forEach(rate -> AppliedRates.keepOldest(applied, rate));
            conversion.missing().forEach(gap -> missing.merge(gap.from(), gap, BudgetService::widen));
        }
        return new Conversion(sum, baseOnly, List.copyOf(applied.values()),
                List.copyOf(missing.values()), foreign);
    }

    /** The same pair's gaps as one span from the first to the last date lacking a rate. */
    private static MissingRate widen(MissingRate a, MissingRate b) {
        return new MissingRate(a.from(), a.to(),
                a.fromDate().isBefore(b.fromDate()) ? a.fromDate() : b.fromDate(),
                a.toDate().isAfter(b.toDate()) ? a.toDate() : b.toDate());
    }

    private BudgetResponse toResponse(Budget budget,
                                      List<Flow> flows,
                                      Conversion conversion,
                                      CurrencyCode base,
                                      BigDecimal warningThreshold) {
        CurrencyTotals consumedTotals = forResponse(CurrencyTotals.of(entries(flows), base))
                .withConverted(conversion.total(base));
        // When a rate is missing, the base-currency portion is still known, and
        // reporting it is what keeps INCOMPLETE from reading as "no data".
        // The response scale is the currency's fraction digits (a yen is "2833"),
        // while storage keeps its own scale: only what is returned is aligned here.
        BigDecimal consumed = ConvertedAmounts.round(conversion.consumed(), base);
        BigDecimal limit = ConvertedAmounts.round(budget.getLimitAmount(), base);
        boolean complete = conversion.complete();

        BudgetStatus status;
        if (!complete) {
            status = BudgetStatus.INCOMPLETE;
        } else if (conversion.blocked()) {
            status = BudgetStatus.RATE_STALE;
        } else {
            status = status(consumed, limit, warningThreshold);
        }

        return new BudgetResponse(
                budget.getId(),
                budget.getMonth(),
                new BudgetCategory(
                        budget.getCategory().getId(),
                        budget.getCategory().getName(),
                        budget.getCategory().getType()),
                limit,
                base.name(),
                consumed,
                consumedTotals,
                complete ? ConvertedAmounts.round(limit.subtract(consumed), base) : null,
                complete ? percent(consumed, limit) : null,
                status,
                budget.getVersion());
    }

    private static BudgetStatus status(BigDecimal consumed, BigDecimal limit,
            BigDecimal warningThreshold) {
        if (limit.signum() <= 0) {
            return BudgetStatus.HEALTHY;
        }
        BigDecimal ratio = consumed.divide(limit, MoneyRules.RATE_SCALE, RoundingMode.HALF_UP);
        if (ratio.compareTo(BigDecimal.ONE) >= 0) {
            return BudgetStatus.EXCEEDED;
        }
        if (ratio.compareTo(warningThreshold) >= 0) {
            return BudgetStatus.WARNING;
        }
        return BudgetStatus.HEALTHY;
    }

    /** Percentage used (0-100+), 1 decimal place; 0 when the limit is zero. */
    private static BigDecimal percent(BigDecimal consumed, BigDecimal limit) {
        if (limit.signum() <= 0) {
            return BigDecimal.ZERO.setScale(1);
        }
        return consumed
                .multiply(BigDecimal.valueOf(100))
                .divide(limit, 1, RoundingMode.HALF_UP);
    }
}
