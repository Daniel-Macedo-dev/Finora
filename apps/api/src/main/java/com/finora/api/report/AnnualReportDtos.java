package com.finora.api.report;

import com.finora.api.common.money.ConvertedTotal;
import com.finora.api.common.money.CurrencyCode;
import com.finora.api.common.money.CurrencyTotals;
import com.finora.api.dashboard.MonthlyFlowsReader.FlowType;
import java.math.BigDecimal;
import java.util.List;

/**
 * The annual report contract (design 5.5). Money is a JSON number, as everywhere
 * else; only the quotation inside {@code appliedRates} is a decimal string.
 */
public final class AnnualReportDtos {

    private AnnualReportDtos() {
    }

    /**
     * One year, month by month.
     *
     * @param baseCurrency the owner's base currency, the one every {@code converted} is in
     * @param months always twelve, January first
     * @param yearTotals the sum of the twelve already rounded monthly totals
     */
    public record AnnualReportResponse(
            int year,
            CurrencyCode baseCurrency,
            List<MonthReport> months,
            ReportTotals yearTotals) {
    }

    /** One month: its categories and its totals. */
    public record MonthReport(int month, List<CategoryReport> byCategory, ReportTotals totals) {
    }

    /**
     * Income, expense and result, each a {@link CurrencyTotals} with its own
     * {@code converted}. {@code monthResult.converted} is the difference of the two
     * rounded totals, never a conversion of the net.
     */
    public record ReportTotals(
            CurrencyTotals income,
            CurrencyTotals expense,
            CurrencyTotals monthResult) {
    }

    /**
     * One category of one side of the ledger.
     *
     * @param categoryId null for the fixed "Sem categoria" bucket
     * @param converted the sum of the {@code converted} of {@code nativeByCurrency}:
     *     an amount only when every item is complete, so no partial multi-currency
     *     subtotal ever appears
     */
    public record CategoryReport(
            Long categoryId,
            String categoryName,
            FlowType type,
            List<CurrencyCell> nativeByCurrency,
            ConvertedTotal converted) {
    }

    /**
     * What a category holds in one currency: the exact native sum and its own
     * conversion (one rounding per {@code (date, currency)} group). This is the row
     * of the CSV, one to one.
     */
    public record CurrencyCell(CurrencyCode currency, BigDecimal amount, ConvertedTotal converted) {
    }
}
