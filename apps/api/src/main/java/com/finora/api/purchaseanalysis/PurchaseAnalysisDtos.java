package com.finora.api.purchaseanalysis;

import com.finora.api.common.money.AppliedRate;
import com.finora.api.wishlist.PurchaseOptionKind;
import java.math.BigDecimal;
import java.time.YearMonth;
import java.util.List;

public final class PurchaseAnalysisDtos {

    private PurchaseAnalysisDtos() {
    }

    /**
     * Whether a financial recommendation could honestly be produced.
     *
     * <p>{@code EXCHANGE_RATE_REQUIRED} is not an error. The request succeeded,
     * the item is readable, and its options and price history are all still
     * available through their ordinary APIs. What is missing is a rate — and
     * without one, every conclusion the engine would draw (cash after purchase,
     * buffer violation, installment pressure, months to save) would compare
     * amounts that are not comparable.
     *
     * <p>The currency itself is perfectly supported, which is why this
     * deliberately does not reuse {@code CURRENCY_UNSUPPORTED}.
     *
     * <p>{@code RATE_STALE} is the third state: every conversion was possible,
     * but the oldest quotation used is older than the withhold threshold
     * ({@code RatePolicy.STALE_WITHHOLD_DAYS}). The converted figures stay
     * visible and the verdict (buy or wait) is withheld.
     */
    public enum AnalysisAvailability {
        AVAILABLE,
        EXCHANGE_RATE_REQUIRED,
        RATE_STALE
    }

    /**
     * Why a complete analysis could not run.
     *
     * <p>{@code code} is stable and machine-readable; {@code message} is the
     * human sentence. The set is bounded by the number of context dimensions,
     * so it cannot grow with the ledger.
     */
    public record UnavailableReason(String code, String message) {
    }

    public enum RecommendationType {
        BUY_CASH,
        BUY_INSTALLMENT,
        WAIT,
        NO_OPTIONS
    }

    /** Machine-readable finding about a single option. */
    public record OptionIssue(String code, String message, boolean blocking) {
    }

    /** Card projection for an INSTALLMENT option linked to one of the user's cards. */
    public record CardAnalysis(
            Long cardId,
            String cardName,
            BigDecimal availableLimit,
            BigDecimal availableLimitAfter,
            /** Card utilization after the purchase, percentage with 1 decimal. */
            BigDecimal utilizationAfterPercent,
            /** Invoice month the first installment would land on. */
            YearMonth firstInvoiceMonth,
            boolean limitSufficient) {
    }

    /**
     * One option's figures, each in the currency its name says.
     *
     * <p>{@code nominalCost}, {@code presentValue}, {@code upfrontCost} and
     * {@code monthlyBurden} are in {@code currency}, the item's. {@code
     * cashAfterPurchase}, {@code nominalCostBase} and {@code upfrontCostBase} are
     * in the base currency: the last two are the converted costs that feed the
     * cash after the purchase, equal to the native ones when item and base share
     * a currency. The two kinds are never added to each other.
     */
    public record OptionAnalysis(
            Long optionId,
            String merchant,
            PurchaseOptionKind kind,
            /** The item's currency: the unit of the native figures below. */
            String currency,
            BigDecimal nominalCost,
            /** Nominal cost discounted at the monthly opportunity rate. */
            BigDecimal presentValue,
            /** Cash leaving the pocket at purchase time (full price when CASH, upfront extras when INSTALLMENT). */
            BigDecimal upfrontCost,
            /** Recurring monthly load while installments last; null for CASH. */
            BigDecimal monthlyBurden,
            Integer installmentCount,
            /** The nominal cost converted into the base currency. */
            BigDecimal nominalCostBase,
            /** The upfront cost converted into the base currency. */
            BigDecimal upfrontCostBase,
            /** Available cash (base currency) after paying the upfront cost (base currency). */
            BigDecimal cashAfterPurchase,
            /** Null when the option is not linked to a credit card. */
            CardAnalysis card,
            boolean safe,
            List<OptionIssue> issues) {
    }

    /**
     * The assumptions the engine used, surfaced so the UI can explain itself.
     * Every amount is in the base currency: a foreign balance or a foreign
     * history is already converted at the date of each figure.
     */
    public record AnalysisAssumptions(
            BigDecimal availableCash,
            BigDecimal minimumCashBuffer,
            BigDecimal monthlyOpportunityRate,
            BigDecimal maxInstallmentCommitmentRatio,
            BigDecimal avgMonthlyIncome,
            BigDecimal avgMonthlyExpense,
            BigDecimal avgMonthlySurplus,
            BigDecimal monthlyCommitments,
            /** Unpaid card obligations across all invoices, present and future. */
            BigDecimal cardOutstandingTotal,
            /** Card installments already scheduled for next month's invoices. */
            BigDecimal nextMonthCardInstallments,
            int historyMonthsUsed) {
    }

    public record Recommendation(
            RecommendationType type,
            Long recommendedOptionId,
            List<String> reasonCodes,
            String explanation,
            List<String> warnings,
            /** Extra cash needed before the cheapest option becomes safe; only for WAIT. */
            BigDecimal requiredAdditionalCash,
            /** Months of average surplus needed to accumulate that cash; null without surplus history. */
            Integer estimatedMonthsToAfford) {
    }

    /**
     * The analysis, or the honest statement that it cannot be produced.
     *
     * <p>When {@code availability} is {@code EXCHANGE_RATE_REQUIRED} the
     * assumptions, option analyses and recommendation are all absent — not
     * emptied, not zeroed, and above all not replaced by WAIT. A WAIT standing
     * in for "unknown" reads as financial advice, which is the specific failure
     * this contract exists to prevent.
     *
     * <p>The two factory methods are the intended way to build a response, and
     * the canonical constructor rejects the illegal combinations outright — a
     * recommendation alongside an unavailable status, or an available status
     * without assumptions — so neither a future factory nor a direct call can
     * assemble one by accident.
     *
     * <p>{@code RATE_STALE} keeps the assumptions and the option analyses (the
     * figures stay visible) and drops only the recommendation: the verdict is
     * what an old rate cannot support.
     *
     * @param baseCurrency the owner's base currency, the unit of the assumptions,
     *     {@code cashAfterPurchase} and the {@code *Base} figures
     * @param itemCurrency the currency of the item and all of its options
     * @param missingCurrencies what still needs a quotation to be converted
     * @param unavailableReasons empty when {@code availability} is AVAILABLE;
     *     exactly one {@code RATE_STALE} reason when it is RATE_STALE
     * @param appliedRates the quotations the conversions used, with their dates
     *     and ages; empty when nothing had to be converted and always empty when
     *     {@code availability} is EXCHANGE_RATE_REQUIRED
     */
    public record AnalysisResponse(
            Long itemId,
            String itemName,
            AnalysisAvailability availability,
            String baseCurrency,
            String itemCurrency,
            List<String> missingCurrencies,
            List<UnavailableReason> unavailableReasons,
            AnalysisAssumptions assumptions,
            List<OptionAnalysis> options,
            Recommendation recommendation,
            List<AppliedRate> appliedRates) {

        /** The reason code of a verdict withheld because a rate is too old. */
        public static final String RATE_STALE_CODE = "RATE_STALE";

        /**
         * Enforces the invariants the availability contract rests on.
         *
         * @throws IllegalArgumentException when an unavailable response carries
         *     assumptions, option analyses, a recommendation or rates; when an
         *     available one is missing its assumptions or recommendation; or when
         *     a stale one carries a recommendation, lacks its figures, or does
         *     not cite a withheld rate
         */
        public AnalysisResponse {
            appliedRates = appliedRates == null ? List.of() : List.copyOf(appliedRates);
            switch (availability) {
                case EXCHANGE_RATE_REQUIRED -> {
                    if (assumptions != null || recommendation != null
                            || (options != null && !options.isEmpty())
                            || !appliedRates.isEmpty()) {
                        throw new IllegalArgumentException(
                                "An unavailable analysis carries no assumptions, options, "
                                        + "recommendation or rates: a conclusion here would "
                                        + "have needed a rate.");
                    }
                    if (unavailableReasons == null || unavailableReasons.isEmpty()) {
                        throw new IllegalArgumentException(
                                "An unavailable analysis must state why it is unavailable.");
                    }
                }
                case AVAILABLE -> {
                    if (assumptions == null || recommendation == null) {
                        throw new IllegalArgumentException(
                                "An available analysis carries its assumptions and recommendation.");
                    }
                    if (unavailableReasons != null && !unavailableReasons.isEmpty()) {
                        throw new IllegalArgumentException(
                                "An available analysis has no blocking reasons.");
                    }
                }
                case RATE_STALE -> {
                    if (assumptions == null || options == null) {
                        throw new IllegalArgumentException(
                                "A stale-rate analysis keeps its assumptions and options visible.");
                    }
                    if (recommendation != null) {
                        throw new IllegalArgumentException(
                                "A stale-rate analysis withholds the recommendation: a verdict "
                                        + "built on an old rate is exactly what it refuses to give.");
                    }
                    if (appliedRates.stream().noneMatch(AppliedRate::actionableBlocked)) {
                        throw new IllegalArgumentException(
                                "A stale-rate analysis cites at least one withheld rate.");
                    }
                    if (unavailableReasons == null || unavailableReasons.size() != 1
                            || !RATE_STALE_CODE.equals(unavailableReasons.get(0).code())) {
                        throw new IllegalArgumentException(
                                "A stale-rate analysis states exactly one RATE_STALE reason.");
                    }
                }
            }
        }

        /**
         * The complete analysis. {@code itemCurrency} may differ from the base
         * currency once the item was converted; {@code appliedRates} then says how.
         */
        public static AnalysisResponse available(Long itemId, String itemName, String baseCurrency,
                String itemCurrency, AnalysisAssumptions assumptions, List<OptionAnalysis> options,
                Recommendation recommendation, List<AppliedRate> appliedRates) {
            return new AnalysisResponse(itemId, itemName, AnalysisAvailability.AVAILABLE,
                    baseCurrency, itemCurrency, List.of(), List.of(),
                    assumptions, options, recommendation, appliedRates);
        }

        /**
         * No assumptions, no option analyses, no recommendation — and therefore
         * no BUY and no WAIT. The item, its options and its price history stay
         * reachable through their own endpoints.
         */
        public static AnalysisResponse exchangeRateRequired(Long itemId, String itemName,
                String baseCurrency, String itemCurrency, List<String> missingCurrencies,
                List<UnavailableReason> reasons) {
            return new AnalysisResponse(itemId, itemName,
                    AnalysisAvailability.EXCHANGE_RATE_REQUIRED,
                    baseCurrency, itemCurrency, missingCurrencies, reasons,
                    null, List.of(), null, List.of());
        }

        /**
         * Every figure converted and visible, no verdict: the oldest rate used is
         * older than the withhold threshold. The one reason carries the date and
         * the age so the screen can say what to update.
         */
        public static AnalysisResponse rateStale(Long itemId, String itemName,
                String baseCurrency, String itemCurrency, UnavailableReason reason,
                AnalysisAssumptions assumptions, List<OptionAnalysis> options,
                List<AppliedRate> appliedRates) {
            return new AnalysisResponse(itemId, itemName, AnalysisAvailability.RATE_STALE,
                    baseCurrency, itemCurrency, List.of(), List.of(reason),
                    assumptions, options, null, appliedRates);
        }
    }
}
