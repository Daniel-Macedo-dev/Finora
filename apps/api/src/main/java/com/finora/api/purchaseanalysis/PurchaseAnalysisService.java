package com.finora.api.purchaseanalysis;

import com.finora.api.common.error.NotFoundException;
import com.finora.api.common.money.AppliedRate;
import com.finora.api.common.money.ConvertedTotal;
import com.finora.api.common.money.CurrencyCode;
import com.finora.api.common.money.CurrencyTotals;
import com.finora.api.common.money.MoneyRules;
import com.finora.api.creditcard.CardLimitService;
import com.finora.api.creditcard.CardLimitService.CardLimit;
import com.finora.api.creditcard.CreditCard;
import com.finora.api.creditcard.InvoiceCycleCalculator;
import com.finora.api.exchangerate.AppliedRates;
import com.finora.api.exchangerate.ConversionResult.Converted;
import com.finora.api.exchangerate.ConversionResult.RateMissing;
import com.finora.api.exchangerate.ConvertedAmounts;
import com.finora.api.exchangerate.CurrencyConverter;
import com.finora.api.exchangerate.RateBook;
import com.finora.api.exchangerate.RateBookLoader;
import com.finora.api.exchangerate.RatePolicy;
import com.finora.api.financialcontext.FinancialContext;
import com.finora.api.financialcontext.FinancialContext.HistoricalAverage;
import com.finora.api.financialcontext.FinancialContextService;
import com.finora.api.financialcontext.UpcomingCash;
import com.finora.api.forecast.UncountedOutflows;
import com.finora.api.identity.CurrentUserProvider;
import com.finora.api.purchaseanalysis.PurchaseAnalysisDtos.AnalysisAssumptions;
import com.finora.api.purchaseanalysis.PurchaseAnalysisDtos.AnalysisResponse;
import com.finora.api.purchaseanalysis.PurchaseAnalysisDtos.CardAnalysis;
import com.finora.api.purchaseanalysis.PurchaseAnalysisDtos.OptionAnalysis;
import com.finora.api.purchaseanalysis.PurchaseAnalysisDtos.OptionIssue;
import com.finora.api.purchaseanalysis.PurchaseAnalysisDtos.Recommendation;
import com.finora.api.purchaseanalysis.PurchaseAnalysisDtos.RecommendationType;
import com.finora.api.purchaseanalysis.PurchaseAnalysisDtos.UnavailableReason;
import com.finora.api.settings.AppSettings;
import com.finora.api.settings.SettingsService;
import com.finora.api.wishlist.PurchaseOption;
import com.finora.api.wishlist.PurchaseOptionKind;
import com.finora.api.wishlist.WishlistItem;
import com.finora.api.wishlist.WishlistItemRepository;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.EnumSet;
import java.util.List;
import java.util.Set;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Deterministic comparison of the purchase options of a wishlist item.
 *
 * <p>Every rule is arithmetic over Finora data plus the configured settings —
 * there is no scoring model and no external service. The full method is
 * documented in docs/purchase-analysis.md; in short:
 *
 * <ul>
 *   <li>an option's present value discounts each installment by the monthly
 *       opportunity rate (rate 0 degrades to the nominal comparison);</li>
 *   <li>a CASH option is unsafe when paying it would leave available cash
 *       below the configured minimum buffer;</li>
 *   <li>any option is also unsafe when its upfront cost, taken from the lowest
 *       point the recorded entries of the coming days bring the cash to, would
 *       leave less than that buffer;</li>
 *   <li>an INSTALLMENT option is unsafe when its monthly installment exceeds
 *       the average monthly surplus, or when installment + recurring
 *       commitments exceed the configured share of average income;</li>
 *   <li>among safe options the lowest present value wins (ties: lowest nominal
 *       cost, then CASH before INSTALLMENT);</li>
 *   <li>with no safe option the engine recommends waiting and, when surplus
 *       history exists, estimates how many months of average surplus close
 *       the gap.</li>
 * </ul>
 *
 * <p>Money is never mixed. The item's own figures stay in the item's currency;
 * everything that is compared with the owner's cash, history or settings is the
 * base-currency reading of it, converted through the owner's quotations (one
 * division, one rounding). Without a quotation the analysis is
 * {@code EXCHANGE_RATE_REQUIRED}, exactly as before conversion existed; with a
 * quotation older than {@link RatePolicy#STALE_WITHHOLD_DAYS} days it is
 * {@code RATE_STALE}: the figures stay, the verdict is withheld. Nothing
 * converted is ever stored.
 */
@Service
public class PurchaseAnalysisService {

    private static final DateTimeFormatter BR_DATE = DateTimeFormatter.ofPattern("dd/MM/yyyy");

    private final WishlistItemRepository items;
    private final SettingsService settings;
    private final FinancialContextService contextService;
    private final CardLimitService cardLimits;
    private final CurrentUserProvider currentUser;
    private final CurrencyConverter converter;
    private final RateBookLoader rateBooks;
    private final UncountedOutflows uncounted;

    public PurchaseAnalysisService(WishlistItemRepository items,
                                   SettingsService settings,
                                   FinancialContextService contextService,
                                   CardLimitService cardLimits,
                                   CurrentUserProvider currentUser,
                                   CurrencyConverter converter,
                                   RateBookLoader rateBooks,
                                   UncountedOutflows uncounted) {
        this.items = items;
        this.settings = settings;
        this.contextService = contextService;
        this.cardLimits = cardLimits;
        this.currentUser = currentUser;
        this.converter = converter;
        this.rateBooks = rateBooks;
        this.uncounted = uncounted;
    }

    /**
     * Analyzes one of the authenticated user's wishlist items using only that
     * user's settings and financial context. A foreign item id resolves to 404.
     *
     * @param referenceDate "today" for every conversion: the caller passes the
     *     business clock's date, and no quotation after it is ever used
     */
    @Transactional(readOnly = true)
    public AnalysisResponse analyze(Long itemId, LocalDate referenceDate) {
        Long userId = currentUser.currentUserId();
        // Owner scope is settled before any currency is even looked at, so
        // another user's item stays indistinguishable from a missing one.
        WishlistItem item = items.findByIdAndUserId(itemId, userId)
                .orElseThrow(() -> new NotFoundException("Item da lista de desejos", itemId));
        AppSettings config = settings.forUser(userId);
        FinancialContext context = contextService.buildConverted(userId, referenceDate);
        CurrencyCode base = CurrencyCode.parse(context.baseCurrency());
        CurrencyCode itemCurrency = item.getCurrency();
        ItemToBase toBase = ItemToBase.of(converter, rateBooks, userId, itemCurrency, base,
                referenceDate);
        UpcomingCash upcoming = contextService.upcomingCash(userId, base, referenceDate);

        // Eligibility is decided before a single subtraction, ratio or
        // present-value comparison runs. Computing mixed figures and hiding
        // them afterwards would leave the wrong numbers one refactor away from
        // being shown.
        Eligibility eligibility = eligibility(item, itemCurrency, base, context, upcoming,
                toBase);
        if (!eligibility.reasons().isEmpty()) {
            return AnalysisResponse.exchangeRateRequired(
                    item.getId(), item.getName(), base.name(), itemCurrency.name(),
                    orderedNames(eligibility.missing()), eligibility.reasons());
        }

        // Past this point every operand has a base-currency reading, so the
        // arithmetic below is homogeneous: it compares base with base.
        BaseAmounts money = eligibility.amounts();
        List<AppliedRate> applied = eligibility.appliedRates();
        List<OptionAnalysis> analyses = item.getOptions().stream()
                .map(option -> analyzeOption(option, config, money, toBase, referenceDate))
                .toList();
        // Every amount here is in the base currency, so it carries that currency's
        // own fraction digits: a yen is "2833", not "2833.00".
        AnalysisAssumptions assumptions = new AnalysisAssumptions(
                inBase(money.availableCash(), base),
                inBase(config.getMinimumCashBuffer(), base),
                config.getMonthlyOpportunityRate(),
                config.getMaxInstallmentCommitmentRatio(),
                inBase(money.avgMonthlyIncome(), base),
                inBase(money.avgMonthlyExpense(), base),
                inBase(money.avgMonthlySurplus(), base),
                inBase(money.monthlyCommitments(), base),
                inBase(money.cardOutstandingTotal(), base),
                inBase(money.nextMonthCardInstallments(), base),
                money.historyMonthsUsed());

        AppliedRate withheld = applied.stream()
                .filter(AppliedRate::actionableBlocked)
                .max(Comparator.comparingInt(AppliedRate::ageDays))
                .orElse(null);
        if (withheld != null) {
            return AnalysisResponse.rateStale(item.getId(), item.getName(), base.name(),
                    itemCurrency.name(), staleReason(withheld), assumptions, analyses, applied);
        }
        return AnalysisResponse.available(item.getId(), item.getName(), base.name(),
                itemCurrency.name(), assumptions, analyses,
                recommend(userId, analyses, config, money, toBase, applied), applied);
    }

    /** A base-currency amount at the currency's own fraction digits; null stays null. */
    private static BigDecimal inBase(BigDecimal amount, CurrencyCode base) {
        return amount == null ? null : ConvertedAmounts.round(amount, base);
    }

    /** The one reason a stale rate gives: which rate, how old, and what to do. */
    private static UnavailableReason staleReason(AppliedRate rate) {
        return new UnavailableReason(AnalysisResponse.RATE_STALE_CODE,
                ("A cotação %s→%s de %s tem %d dias, acima do limite de %d dias. Os valores "
                        + "convertidos continuam visíveis, mas a recomendação fica retida.")
                        .formatted(rate.from().name(), rate.to().name(),
                                rate.rateDate().format(BR_DATE), rate.ageDays(),
                                RatePolicy.STALE_WITHHOLD_DAYS));
    }

    // ── The item's own currency → the base currency ──────────────────────────

    /**
     * Converts the item's amounts into the base currency on the reference date.
     *
     * <p>Built once per analysis. A same-currency item needs no rate and carries
     * none; a foreign one is probed with a single unit up front, so whether a
     * quotation exists is known before any option is analysed. Every later
     * conversion is one division and one rounding of the actual amount, with the
     * very same quotation.
     */
    private static final class ItemToBase {

        private final CurrencyConverter converter;
        private final RateBook book;
        private final CurrencyCode item;
        private final CurrencyCode base;
        private final LocalDate date;
        private final AppliedRate rate;
        private final boolean missing;

        private ItemToBase(CurrencyConverter converter, RateBook book, CurrencyCode item,
                CurrencyCode base, LocalDate date, AppliedRate rate, boolean missing) {
            this.converter = converter;
            this.book = book;
            this.item = item;
            this.base = base;
            this.date = date;
            this.rate = rate;
            this.missing = missing;
        }

        static ItemToBase of(CurrencyConverter converter, RateBookLoader rateBooks, Long userId,
                CurrencyCode item, CurrencyCode base, LocalDate date) {
            if (item == base) {
                return new ItemToBase(converter, RateBook.empty(base), item, base, date, null, false);
            }
            RateBook book = rateBooks.loadAsOf(userId, base, EnumSet.of(item), date);
            return switch (converter.convert(book, BigDecimal.ONE, item, base, date)) {
                case Converted converted ->
                        new ItemToBase(converter, book, item, base, date, converted.rate(), false);
                case RateMissing gap ->
                        new ItemToBase(converter, book, item, base, date, null, true);
            };
        }

        boolean sameCurrency() {
            return item == base;
        }

        boolean missing() {
            return missing;
        }

        /** The quotation this item uses; null when the currencies are the same. */
        AppliedRate rate() {
            return rate;
        }

        CurrencyCode item() {
            return item;
        }

        /** One division, one rounding, to the base currency's own fraction digits. */
        BigDecimal toBase(BigDecimal amount) {
            if (item == base) {
                return ConvertedAmounts.round(amount, base);
            }
            return switch (converter.convert(book, amount, item, base, date)) {
                case Converted converted -> ConvertedAmounts.round(converted.amount(), base);
                case RateMissing gap -> throw new IllegalStateException(
                        "The quotation probed at the start of the analysis disappeared");
            };
        }
    }

    // ── Eligibility ──────────────────────────────────────────────────────────

    /** What the context allows: the reasons it does not, or the base figures and rates it used. */
    private record Eligibility(List<UnavailableReason> reasons, Set<CurrencyCode> missing,
            BaseAmounts amounts, List<AppliedRate> appliedRates) {
    }

    /**
     * Every reason a complete recommendation cannot be produced, not just the
     * first: a user whose item is foreign <em>and</em> whose cash is mixed
     * deserves to see both.
     *
     * <p>A foreign dimension is usable when its converted total is COMPLETE;
     * with no quotation the reason is the one it always was. Card outstanding
     * is deliberately never a reason. It is reported in the assumptions but no
     * recommendation rule divides or subtracts with it, so an incomplete
     * card-obligation total cannot distort a conclusion and must not suppress an
     * otherwise valid analysis.
     */
    private static Eligibility eligibility(WishlistItem item, CurrencyCode itemCurrency,
            CurrencyCode base, FinancialContext context, UpcomingCash upcoming,
            ItemToBase toBase) {
        List<UnavailableReason> reasons = new ArrayList<>();
        Set<CurrencyCode> missing = EnumSet.noneOf(CurrencyCode.class);
        List<List<AppliedRate>> applied = new ArrayList<>();

        if (itemCurrency != base) {
            if (toBase.missing()) {
                reasons.add(new UnavailableReason("ITEM_CURRENCY_DIFFERS_FROM_BASE",
                        ("%s está em %s e sua análise financeira é feita em %s. Sem cotação não há "
                                + "como comparar os dois sem distorcer o resultado.")
                                .formatted(item.getName(), itemCurrency.name(), base.name())));
                missing.add(itemCurrency);
            } else {
                applied.add(List.of(toBase.rate()));
            }
        }

        BigDecimal cash = usable(context.availableCash(), applied);
        if (cash == null) {
            reasons.add(new UnavailableReason("AVAILABLE_CASH_INCOMPLETE",
                    "Parte do seu saldo disponível está em %s."
                            .formatted(join(gaps(context.availableCash(), missing)))));
        }

        // The recorded entries of the coming days follow the cash's rules.
        if (upcoming.missingCurrencies().isEmpty()) {
            applied.add(upcoming.appliedRates());
        } else {
            reasons.add(new UnavailableReason("UPCOMING_CASH_INCOMPLETE",
                    "Parte dos seus lançamentos dos próximos dias está em %s."
                            .formatted(join(upcoming.missingCurrencies()))));
            upcoming.missingCurrencies()
                    .forEach(name -> missing.add(CurrencyCode.parse(name)));
        }

        // No history at all is fine: the engine already falls back to a
        // cash-only analysis with explicit warnings. History that exists in
        // another currency is not the same thing and must not pass as absence.
        HistoricalAverage income = context.averageIncome();
        HistoricalAverage expenses = context.averageExpenses();
        HistoricalAverage surplus = context.averageSurplus();
        boolean foreignHistory = income.anyHistory() && !income.baseComplete();
        HistoryFigures history = null;
        if (foreignHistory) {
            history = historyFigures(income, expenses, surplus, applied);
            if (history == null) {
                List<String> currencies = historyGaps(income, expenses, missing);
                reasons.add(new UnavailableReason("INCOME_HISTORY_INCOMPLETE",
                        "Parte da sua renda dos últimos meses está em %s."
                                .formatted(join(currencies))));
                reasons.add(new UnavailableReason("EXPENSE_HISTORY_INCOMPLETE",
                        "Parte das suas despesas dos últimos meses está em %s."
                                .formatted(join(currencies))));
            }
        }

        BigDecimal commitments = usable(context.monthlyCommitments(), applied);
        if (commitments == null) {
            reasons.add(new UnavailableReason("COMMITMENTS_INCOMPLETE",
                    "Parte dos seus compromissos recorrentes está em %s."
                            .formatted(join(gaps(context.monthlyCommitments(), missing)))));
        }
        BigDecimal nextInstallments = usable(context.nextMonthCardInstallments(), applied);
        if (nextInstallments == null) {
            reasons.add(new UnavailableReason("CARD_INSTALLMENTS_INCOMPLETE",
                    "Parte das parcelas de cartão do próximo mês está em %s."
                            .formatted(join(gaps(context.nextMonthCardInstallments(), missing)))));
        }
        // Informational: absent when it cannot be converted, and then its
        // missing currencies are still reported, as they always were. A reading
        // that is shown cites its quotations like any other.
        List<List<AppliedRate>> informational = new ArrayList<>();
        BigDecimal cardOutstanding = usable(context.cardOutstanding(), informational);
        if (cardOutstanding == null) {
            gaps(context.cardOutstanding(), missing);
        } else {
            applied.addAll(informational);
        }

        // An option billed by a card in another currency cannot be compared with
        // the item's price either.
        boolean incompatibleCard = item.getOptions().stream()
                .map(PurchaseOption::getCreditCard)
                .filter(java.util.Objects::nonNull)
                .anyMatch(card -> card.getCurrency() != itemCurrency);
        if (incompatibleCard) {
            reasons.add(new UnavailableReason("CARD_CONTEXT_INCOMPATIBLE",
                    "Uma das opções está ligada a um cartão que fatura em outra moeda."));
        }
        if (!reasons.isEmpty()) {
            return new Eligibility(List.copyOf(reasons), missing, null, List.of());
        }

        UpcomingCash.LowestPoint lowest = upcoming.lowestFrom(cash);
        BaseAmounts amounts = foreignHistory
                ? new BaseAmounts(base, cash, lowest, history.income(), history.expense(),
                        history.surplus(), commitments, cardOutstanding, nextInstallments,
                        history.months())
                : new BaseAmounts(base, cash, lowest, income.baseAverage(),
                        expenses.baseAverage(), surplus.baseAverage(), commitments,
                        cardOutstanding, nextInstallments, income.baseMonthsUsed());
        List<AppliedRate> merged = AppliedRates.merge(applied).stream()
                .sorted(Comparator.comparing((AppliedRate rate) -> rate.from())
                        .thenComparing(AppliedRate::rateDate)
                        .thenComparing(rate -> rate.to()))
                .toList();
        return new Eligibility(List.of(), missing, amounts, merged);
    }

    /**
     * The base-currency reading of a snapshot dimension, or null when it has
     * none: the plain total when everything was already in the base currency,
     * the converted one when every foreign group had a quotation. The quotations
     * a converted reading used are appended to {@code applied}.
     */
    private static BigDecimal usable(CurrencyTotals totals, List<List<AppliedRate>> applied) {
        if (totals.baseComplete()) {
            return totals.baseTotal();
        }
        ConvertedTotal converted = totals.converted();
        if (converted != null && converted.status() == ConvertedTotal.Status.COMPLETE) {
            applied.add(converted.appliedRates());
            return converted.amount();
        }
        return null;
    }

    /**
     * The currencies that still need a quotation for this dimension, also added
     * to {@code missing}. Falls back to the plain "not in base" list when no
     * conversion was attempted.
     */
    private static List<String> gaps(CurrencyTotals totals, Set<CurrencyCode> missing) {
        ConvertedTotal converted = totals.converted();
        List<String> names;
        if (converted != null && converted.status() != ConvertedTotal.Status.COMPLETE) {
            Set<CurrencyCode> from = EnumSet.noneOf(CurrencyCode.class);
            converted.missing().forEach(gap -> from.add(gap.from()));
            names = orderedNames(from);
        } else if (converted == null) {
            names = totals.unconvertedCurrencies();
        } else {
            names = List.of();
        }
        names.forEach(name -> missing.add(CurrencyCode.parse(name)));
        return names;
    }

    private record HistoryFigures(BigDecimal income, BigDecimal expense, BigDecimal surplus,
            int months) {
    }

    /**
     * The converted history when both flows are COMPLETE, with its single
     * divisor; null otherwise.
     */
    private static HistoryFigures historyFigures(HistoricalAverage income,
            HistoricalAverage expenses, HistoricalAverage surplus,
            List<List<AppliedRate>> applied) {
        ConvertedTotal in = income.converted();
        ConvertedTotal out = expenses.converted();
        ConvertedTotal net = surplus.converted();
        if (in == null || out == null || net == null
                || in.status() != ConvertedTotal.Status.COMPLETE
                || out.status() != ConvertedTotal.Status.COMPLETE
                || net.status() != ConvertedTotal.Status.COMPLETE) {
            return null;
        }
        applied.add(in.appliedRates());
        applied.add(out.appliedRates());
        return new HistoryFigures(in.amount(), out.amount(), net.amount(),
                income.convertedMonthsUsed());
    }

    private static List<String> historyGaps(HistoricalAverage income, HistoricalAverage expenses,
            Set<CurrencyCode> missing) {
        Set<CurrencyCode> from = EnumSet.noneOf(CurrencyCode.class);
        for (HistoricalAverage average : List.of(income, expenses)) {
            ConvertedTotal converted = average.converted();
            if (converted != null) {
                converted.missing().forEach(gap -> from.add(gap.from()));
            }
        }
        List<String> names = from.isEmpty()
                ? income.unconvertedCurrencies()
                : orderedNames(from);
        names.forEach(name -> missing.add(CurrencyCode.parse(name)));
        return names;
    }

    /** Catalogue order, which is how an {@link EnumSet} iterates. */
    private static List<String> orderedNames(Set<CurrencyCode> currencies) {
        List<String> names = new ArrayList<>(currencies.size());
        for (CurrencyCode currency : CurrencyCode.values()) {
            if (currencies.contains(currency)) {
                names.add(currency.name());
            }
        }
        return List.copyOf(names);
    }

    private static String join(List<String> currencies) {
        return String.join(", ", currencies);
    }

    /**
     * The base-denominated projection of a context already proven complete.
     *
     * <p>It exists so the recommendation arithmetic keeps operating on plain
     * scalars exactly as it always has — but it can only be built after every
     * dimension has been shown to have a base-currency reading, so those scalars
     * can no longer be a mix of two currencies.
     */
    private record BaseAmounts(
            /** The single currency every amount below is denominated in. */
            CurrencyCode currency,
            BigDecimal availableCash,
            /** Where the recorded entries of the coming days take that cash at worst. */
            UpcomingCash.LowestPoint lowestCash,
            BigDecimal avgMonthlyIncome,
            BigDecimal avgMonthlyExpense,
            BigDecimal avgMonthlySurplus,
            BigDecimal monthlyCommitments,
            BigDecimal cardOutstandingTotal,
            BigDecimal nextMonthCardInstallments,
            int historyMonthsUsed) {
    }

    // ── One option ───────────────────────────────────────────────────────────

    private OptionAnalysis analyzeOption(PurchaseOption option, AppSettings config,
                                         BaseAmounts context, ItemToBase toBase,
                                         LocalDate referenceDate) {
        CurrencyCode itemCurrency = toBase.item();
        BigDecimal nominal = ConvertedAmounts.round(option.nominalCost(), itemCurrency);
        BigDecimal presentValue = presentValue(option, config.getMonthlyOpportunityRate());
        List<OptionIssue> issues = new ArrayList<>();

        BigDecimal upfront;
        BigDecimal monthlyBurden = null;
        CardAnalysis card = null;
        if (option.getKind() == PurchaseOptionKind.CASH) {
            upfront = nominal;
        } else {
            upfront = ConvertedAmounts.round(option.getShipping().add(option.getFees()),
                    itemCurrency);
            monthlyBurden = ConvertedAmounts.round(option.getInstallmentAmount(), itemCurrency);
            checkInstallmentPressure(option, config, context, toBase, issues);
            card = analyzeCard(option, nominal, referenceDate, issues);
        }

        BigDecimal nominalBase = toBase.toBase(nominal);
        BigDecimal upfrontBase = toBase.toBase(upfront);
        BigDecimal cashAfter = ConvertedAmounts.round(
                context.availableCash().subtract(upfrontBase), context.currency());
        if (cashAfter.compareTo(config.getMinimumCashBuffer()) < 0) {
            issues.add(new OptionIssue(
                    "BUFFER_VIOLATION",
                    "Pagar %s deixaria o caixa em %s, abaixo da reserva mínima de %s."
                            .formatted(both(upfront, upfrontBase, toBase, context.currency()),
                                    money(cashAfter, context.currency()),
                                    money(config.getMinimumCashBuffer(), context.currency())),
                    true));
        } else {
            checkUpcomingExpenses(upfront, upfrontBase, config, context, toBase, issues);
        }

        boolean safe = issues.stream().noneMatch(OptionIssue::blocking);
        return new OptionAnalysis(
                option.getId(),
                option.getMerchant(),
                option.getKind(),
                itemCurrency.name(),
                nominal,
                presentValue,
                upfront,
                monthlyBurden,
                option.getInstallmentCount(),
                nominalBase,
                upfrontBase,
                cashAfter,
                card,
                safe,
                issues);
    }

    /**
     * Today's cash covers the upfront cost, but the entries already recorded for
     * the coming days may not leave it there. Only safety reads that lowest
     * point: {@code availableCash} and {@code cashAfterPurchase} stay today's.
     */
    private void checkUpcomingExpenses(BigDecimal upfront, BigDecimal upfrontBase,
                                       AppSettings config, BaseAmounts context, ItemToBase toBase,
                                       List<OptionIssue> issues) {
        UpcomingCash.LowestPoint lowest = context.lowestCash();
        BigDecimal left = ConvertedAmounts.round(
                lowest.amount().subtract(upfrontBase), context.currency());
        if (lowest.date() == null || left.compareTo(config.getMinimumCashBuffer()) >= 0) {
            return;
        }
        issues.add(new OptionIssue(
                "UPCOMING_EXPENSES",
                ("Com o que você já lançou até %s, pagar %s deixaria o caixa em %s, abaixo da "
                        + "reserva mínima de %s.")
                        .formatted(lowest.date().format(BR_DATE),
                                both(upfront, upfrontBase, toBase, context.currency()),
                                money(left, context.currency()),
                                money(config.getMinimumCashBuffer(), context.currency())),
                true));
    }

    /**
     * Projects an INSTALLMENT option onto its linked card: the whole nominal
     * value consumes limit at purchase time, so insufficient available limit
     * blocks the option. Card limit is capacity, never income or cash — it
     * cannot make an option safe, only unavailable.
     *
     * <p>The comparison is in the card's own currency, which eligibility already
     * proved is the item's: the nominal cost and the limit are both amounts of
     * that currency, and so is every message here.
     */
    private CardAnalysis analyzeCard(PurchaseOption option, BigDecimal nominal,
                                     LocalDate referenceDate, List<OptionIssue> issues) {
        CreditCard card = option.getCreditCard();
        if (card == null) {
            return null;
        }
        CurrencyCode currency = card.getCurrency();
        if (card.isArchived()) {
            issues.add(new OptionIssue(
                    "CARD_ARCHIVED",
                    "O cartão %s está arquivado e não pode receber novas compras.".formatted(card.getName()),
                    true));
        }
        CardLimit limit = cardLimits.limitOf(card);
        boolean sufficient = nominal.compareTo(limit.availableLimit()) <= 0;
        if (!sufficient) {
            issues.add(new OptionIssue(
                    "CARD_LIMIT_INSUFFICIENT",
                    "A compra de %s excede o limite disponível de %s no cartão %s."
                            .formatted(money(nominal, currency),
                                    money(limit.availableLimit(), currency), card.getName()),
                    true));
        }
        BigDecimal usedAfter = limit.usedLimit().add(nominal);
        BigDecimal utilizationAfter = limit.creditLimit().signum() > 0
                ? usedAfter.multiply(BigDecimal.valueOf(100))
                        .divide(limit.creditLimit(), 1, RoundingMode.HALF_UP)
                : BigDecimal.ZERO.setScale(1);
        return new CardAnalysis(
                card.getId(),
                card.getName(),
                ConvertedAmounts.round(limit.availableLimit(), currency),
                ConvertedAmounts.round(limit.availableLimit().subtract(nominal), currency),
                utilizationAfter,
                InvoiceCycleCalculator.cycleForPurchase(
                        card.getClosingDay(), card.getDueDay(), referenceDate).referenceMonth(),
                sufficient);
    }

    /**
     * The installment is an item-currency amount, but surplus, income and
     * commitments are base-currency ones: it is converted once and compared with
     * them in the base currency.
     */
    private void checkInstallmentPressure(PurchaseOption option, AppSettings config,
                                          BaseAmounts context, ItemToBase toBase,
                                          List<OptionIssue> issues) {
        BigDecimal installment = option.getInstallmentAmount();
        BigDecimal installmentBase = toBase.toBase(installment);

        if (context.avgMonthlySurplus() != null) {
            if (installmentBase.compareTo(context.avgMonthlySurplus()) > 0) {
                issues.add(new OptionIssue(
                        "INSTALLMENT_EXCEEDS_SURPLUS",
                        ("A parcela de %s é maior que a sobra média mensal de %s — os próximos %d meses "
                                + "tendem a fechar no vermelho.")
                                .formatted(both(installment, installmentBase, toBase, context.currency()),
                                        money(context.avgMonthlySurplus(), context.currency()),
                                        option.getInstallmentCount()),
                        true));
            }
        } else {
            issues.add(new OptionIssue(
                    "INSUFFICIENT_SURPLUS_HISTORY",
                    "Sem histórico de meses anteriores não é possível verificar se a parcela cabe na sobra mensal.",
                    false));
        }

        if (context.avgMonthlyIncome() != null && context.avgMonthlyIncome().signum() > 0) {
            // Existing card installments already claim part of the income; the
            // new installment competes with them, not just with commitments.
            BigDecimal committed = installmentBase
                    .add(context.monthlyCommitments())
                    .add(context.nextMonthCardInstallments());
            BigDecimal ratio = committed.divide(context.avgMonthlyIncome(),
                    MoneyRules.RATE_SCALE, RoundingMode.HALF_UP);
            if (ratio.compareTo(config.getMaxInstallmentCommitmentRatio()) > 0) {
                issues.add(new OptionIssue(
                        "INSTALLMENT_PRESSURE_HIGH",
                        ("Parcela + compromissos recorrentes + parcelas de cartão já assumidas (%s) "
                                + "comprometeriam %s%% da renda média, acima do limite configurado de %s%%.")
                                .formatted(money(committed, context.currency()),
                                        toPercent(ratio),
                                        toPercent(config.getMaxInstallmentCommitmentRatio())),
                        true));
            }
        } else {
            issues.add(new OptionIssue(
                    "INSUFFICIENT_INCOME_HISTORY",
                    "Sem histórico de renda não é possível verificar o comprometimento da renda mensal.",
                    false));
        }
    }

    /**
     * Present value of the option at the monthly opportunity rate: upfront
     * extras stay at face value, each installment k (1-based) is divided by
     * (1 + rate)^k. A zero rate degrades to the nominal comparison. The result
     * is in the option's own (the item's) currency, rounded to its digits.
     */
    static BigDecimal presentValue(PurchaseOption option, BigDecimal monthlyRate) {
        CurrencyCode currency = option.getItem().getCurrency();
        if (option.getKind() == PurchaseOptionKind.CASH || monthlyRate.signum() == 0) {
            return ConvertedAmounts.round(option.nominalCost(), currency);
        }
        BigDecimal factor = BigDecimal.ONE;
        BigDecimal onePlusRate = BigDecimal.ONE.add(monthlyRate);
        BigDecimal discounted = BigDecimal.ZERO;
        for (int k = 1; k <= option.getInstallmentCount(); k++) {
            factor = factor.divide(onePlusRate, MoneyRules.RATE_SCALE, RoundingMode.HALF_UP);
            discounted = discounted.add(option.getInstallmentAmount().multiply(factor));
        }
        return ConvertedAmounts.round(discounted.add(option.getShipping()).add(option.getFees()),
                currency);
    }

    // ── The verdict ──────────────────────────────────────────────────────────

    private Recommendation recommend(Long userId, List<OptionAnalysis> analyses,
                                     AppSettings config, BaseAmounts context, ItemToBase toBase,
                                     List<AppliedRate> applied) {
        if (analyses.isEmpty()) {
            return new Recommendation(RecommendationType.NO_OPTIONS, null, List.of(),
                    "Cadastre opções de compra para gerar a análise.", List.of(), null, null);
        }

        List<String> warnings = new ArrayList<>();
        // A rate between 8 and 30 days old still gives a verdict, but says so.
        for (AppliedRate rate : applied) {
            if (rate.stale()) {
                warnings.add("A cotação %s→%s é de %s, %d dias antes: confira se ainda vale."
                        .formatted(rate.from().name(), rate.to().name(),
                                rate.rateDate().format(BR_DATE), rate.ageDays()));
            }
        }
        if (context.historyMonthsUsed() == 0) {
            warnings.add("A análise usa apenas o caixa atual: ainda não há meses anteriores com "
                    + "transações para estimar renda e sobra mensal.");
        }

        List<OptionAnalysis> safeOptions = analyses.stream().filter(OptionAnalysis::safe).toList();
        Recommendation verdict;
        if (safeOptions.isEmpty()) {
            verdict = buildWaitRecommendation(analyses, config, context, applied, warnings);
        } else {
            OptionAnalysis best = safeOptions.stream()
                    .min(Comparator.comparing(OptionAnalysis::presentValue)
                            .thenComparing(OptionAnalysis::nominalCost)
                            .thenComparing(a -> a.kind() == PurchaseOptionKind.CASH ? 0 : 1)
                            .thenComparing(OptionAnalysis::optionId))
                    .orElseThrow();
            verdict = buildBuyRecommendation(best, analyses, config, toBase, context.currency(),
                    applied, warnings);
        }
        // Last, after whatever the verdict itself warned about. It holds this same list.
        uncounted.describe(userId)
                .ifPresent(leftOut -> warnings.add("O caixa desta análise não conta " + leftOut));
        return verdict;
    }

    private Recommendation buildBuyRecommendation(OptionAnalysis best, List<OptionAnalysis> all,
                                                  AppSettings config, ItemToBase toBase,
                                                  CurrencyCode base, List<AppliedRate> applied,
                                                  List<String> warnings) {
        List<String> reasons = new ArrayList<>();
        reasons.add("LOWEST_PRESENT_VALUE");
        if (config.getMonthlyOpportunityRate().signum() == 0) {
            reasons.add("NOMINAL_COMPARISON");
        }
        boolean isCash = best.kind() == PurchaseOptionKind.CASH;
        if (isCash && all.stream().anyMatch(o -> o.kind() == PurchaseOptionKind.INSTALLMENT
                && o.presentValue().compareTo(best.presentValue()) > 0)) {
            reasons.add("CASH_DISCOUNT_WORTH_IT");
        }
        if (!isCash && all.stream().anyMatch(o -> o.kind() == PurchaseOptionKind.CASH && !o.safe())) {
            reasons.add("PRESERVES_LIQUIDITY");
        }
        if (!isCash && all.stream().anyMatch(o -> o.kind() == PurchaseOptionKind.CASH && o.safe()
                && o.presentValue().compareTo(best.presentValue()) > 0)) {
            reasons.add("INSTALLMENTS_BEAT_CASH_AT_RATE");
        }

        best.issues().stream().filter(issue -> !issue.blocking())
                .forEach(issue -> warnings.add(issue.message()));

        CurrencyCode itemCurrency = toBase.item();
        String explanation = isCash
                ? ("Comprar à vista em %s custa %s, o menor valor presente entre as opções, e mantém o caixa "
                        + "acima da reserva mínima (%s após a compra).")
                        .formatted(best.merchant(),
                                both(best.presentValue(), best.nominalCostBase(), toBase, base),
                                money(best.cashAfterPurchase(), base))
                : ("Parcelar em %s (%d× de %s) tem o menor valor presente (%s) considerando a taxa de "
                        + "oportunidade configurada, e a parcela cabe nas margens definidas.")
                        .formatted(best.merchant(), best.installmentCount(),
                                money(best.monthlyBurden(), itemCurrency),
                                money(best.presentValue(), itemCurrency));

        return new Recommendation(
                isCash ? RecommendationType.BUY_CASH : RecommendationType.BUY_INSTALLMENT,
                best.optionId(), reasons, explanation + rateNote(applied), warnings, null, null);
    }

    private Recommendation buildWaitRecommendation(List<OptionAnalysis> analyses, AppSettings config,
                                                   BaseAmounts context, List<AppliedRate> applied,
                                                   List<String> warnings) {
        // The gap to close: smallest shortfall between required cash (upfront +
        // buffer) and the cash at its lowest point across the options, all in the
        // base currency. With nothing recorded ahead that point is today's cash.
        BigDecimal requiredAdditionalCash = analyses.stream()
                .map(option -> option.upfrontCostBase()
                        .add(config.getMinimumCashBuffer())
                        .subtract(context.lowestCash().amount()))
                .filter(gap -> gap.signum() > 0)
                .min(Comparator.naturalOrder())
                .map(gap -> ConvertedAmounts.round(gap, context.currency()))
                .orElse(null);

        Integer months = null;
        if (requiredAdditionalCash != null
                && context.avgMonthlySurplus() != null
                && context.avgMonthlySurplus().signum() > 0) {
            months = requiredAdditionalCash
                    .divide(context.avgMonthlySurplus(), 0, RoundingMode.CEILING)
                    .intValueExact();
        } else if (requiredAdditionalCash != null) {
            warnings.add("Não há sobra mensal média positiva para estimar em quantos meses a compra ficaria segura.");
        }

        String explanation = months != null
                ? ("Nenhuma opção é segura agora. Guardando a sobra média mensal, a projeção é de que faltem "
                        + "cerca de %d mês(es) para acumular os %s que separam o caixa atual de uma compra segura.")
                        .formatted(months, money(requiredAdditionalCash, context.currency()))
                : "Nenhuma opção é segura agora: os valores violariam a reserva mínima de caixa ou as margens "
                        + "mensais configuradas.";

        return new Recommendation(RecommendationType.WAIT, null, List.of("NO_SAFE_OPTION"),
                explanation + rateNote(applied), warnings, requiredAdditionalCash, months);
    }

    /**
     * The sentence that makes a converted verdict checkable: which quotation, of
     * which day, at which rate. Empty when nothing was converted.
     */
    private static String rateNote(List<AppliedRate> applied) {
        if (applied.isEmpty()) {
            return "";
        }
        List<String> cited = applied.stream()
                .map(rate -> "%s→%s de %s (%s)".formatted(rate.from().name(), rate.to().name(),
                        rate.rateDate().format(BR_DATE), displayRate(rate.rate())))
                .toList();
        return cited.size() == 1
                ? " Conversão feita com a cotação " + cited.get(0) + "."
                : " Conversões feitas com as cotações " + String.join("; ", cited) + ".";
    }

    /** "5,4321": trailing zeros dropped, never fewer than two decimals, pt-BR comma. */
    private static String displayRate(BigDecimal rate) {
        BigDecimal shown = rate.stripTrailingZeros();
        if (shown.scale() < 2) {
            shown = shown.setScale(2);
        }
        return shown.toPlainString().replace('.', ',');
    }

    /**
     * Formats an amount in the currency it is actually denominated in.
     *
     * <p>The base currency is configurable, and an item may be in yet another
     * one, so no figure is ever printed with an assumed symbol: printing dollars
     * with a reais symbol would misstate the amount rather than merely look
     * wrong. Yen, with no cents, gets no invented decimals.
     */
    private static String money(BigDecimal value, CurrencyCode currency) {
        return MoneyRules.format(value, currency);
    }

    /** An item-currency amount with its base-currency reading beside it, when they differ. */
    private static String both(BigDecimal itemAmount, BigDecimal baseAmount, ItemToBase toBase,
            CurrencyCode base) {
        return toBase.sameCurrency()
                ? money(baseAmount, base)
                : "%s (%s)".formatted(money(itemAmount, toBase.item()), money(baseAmount, base));
    }

    private static String toPercent(BigDecimal ratio) {
        return ratio.multiply(BigDecimal.valueOf(100))
                .setScale(1, RoundingMode.HALF_UP)
                .toPlainString()
                .replace('.', ',');
    }
}
