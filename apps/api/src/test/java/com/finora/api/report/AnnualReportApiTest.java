package com.finora.api.report;

import static com.finora.api.common.money.CurrencyCode.BRL;
import static com.finora.api.common.money.CurrencyCode.USD;
import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.hasSize;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.finora.api.category.CategoryType;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.time.YearMonth;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;

/**
 * FX-S9, RF-13: {@code GET /api/reports/annual}. Dates come from the injected
 * business clock; every flow is in the year before the current one.
 */
class AnnualReportApiTest extends AnnualReportSupport {

    // ── shape ───────────────────────────────────────────────────────────

    @Test
    void anEmptyYearHasTwelveMonthsWithNothingInThemAndACompleteZero() throws Exception {
        JsonNode report = report(alice);

        assertThat(report.get("year").asInt()).isEqualTo(year);
        assertThat(report.get("baseCurrency").asString()).isEqualTo("BRL");
        assertThat(report.get("months")).hasSize(12);
        for (int number = 1; number <= 12; number++) {
            JsonNode month = month(report, number);
            assertThat(month.get("month").asInt()).isEqualTo(number);
            assertThat(month.get("byCategory")).isEmpty();
            for (String side : new String[] {"income", "expense", "monthResult"}) {
                JsonNode converted = month.get("totals").get(side).get("converted");
                assertThat(converted.get("status").asString()).isEqualTo("COMPLETE");
                assertThat(amount(converted.get("amount"))).isEqualByComparingTo("0");
            }
        }
        for (String side : new String[] {"income", "expense", "monthResult"}) {
            JsonNode converted = report.get("yearTotals").get(side).get("converted");
            assertThat(converted.get("status").asString()).isEqualTo("COMPLETE");
            assertThat(amount(converted.get("amount"))).isEqualByComparingTo("0");
        }
    }

    // ── native sums are exact ───────────────────────────────────────────

    /** A March with three currencies, one of them (EUR) without any quotation. */
    private void aMarchWithThreeCurrencies() throws Exception {
        rate(alice, USD, BRL, on(3, 1), "5.00");
        transaction(alice, "INCOME", "1000.00", on(3, 2), salary, "BRL");
        transaction(alice, "EXPENSE", "200.00", on(3, 3), food, "BRL");
        transaction(alice, "EXPENSE", "100.00", on(3, 3), food, "USD");
        transaction(alice, "EXPENSE", "20.00", on(3, 9), food, "USD");
        transaction(alice, "EXPENSE", "40.00", on(3, 4), food, "EUR");
        transaction(alice, "EXPENSE", "10.00", on(3, 5), leisure, "USD");
    }

    @Test
    void theNativeSumsOfTheCategoriesEqualTheTotalsExactlyPerCurrency() throws Exception {
        aMarchWithThreeCurrencies();

        JsonNode report = report(alice);

        assertNativeSumsAreExact(report);
        JsonNode groceries = category(report, 3, "Alimentação", "EXPENSE");
        assertThat(amount(cell(groceries, "BRL").get("amount"))).isEqualByComparingTo("200.00");
        assertThat(amount(cell(groceries, "USD").get("amount"))).isEqualByComparingTo("120.00");
        assertThat(amount(cell(groceries, "EUR").get("amount"))).isEqualByComparingTo("40.00");
        JsonNode totals = month(report, 3).get("totals").get("expense");
        assertThat(totals.get("byCurrency")).hasSize(3);
        // Nothing leaks into the other months.
        assertThat(month(report, 2).get("byCategory")).isEmpty();
        assertThat(month(report, 4).get("byCategory")).isEmpty();
    }

    @Test
    void eachCurrencyOfACategoryCarriesItsOwnConvertedTotalAndTheCategorySumsThem()
            throws Exception {
        aMarchWithThreeCurrencies();

        JsonNode groceries = category(report(alice), 3, "Alimentação", "EXPENSE");

        // The base currency needs no rate.
        JsonNode inBrl = cell(groceries, "BRL").get("converted");
        assertThat(inBrl.get("status").asString()).isEqualTo("COMPLETE");
        assertThat(amount(inBrl.get("amount"))).isEqualByComparingTo("200.00");
        assertThat(inBrl.get("currency").asString()).isEqualTo("BRL");
        assertThat(inBrl.get("appliedRates")).isEmpty();
        // 100 USD on day 3 and 20 USD on day 9, both at the rate of day 1.
        JsonNode inUsd = cell(groceries, "USD").get("converted");
        assertThat(inUsd.get("status").asString()).isEqualTo("COMPLETE");
        assertThat(amount(inUsd.get("amount"))).isEqualByComparingTo("600.00");
        assertThat(inUsd.get("appliedRates")).hasSize(1);
        assertThat(inUsd.get("appliedRates").get(0).get("rate").asString()).isEqualTo("5.0000000000");
        assertThat(inUsd.get("appliedRates").get(0).get("rateDate").asString())
                .isEqualTo(on(3, 1).toString());
        // No EUR quotation: no amount, and the pair is named.
        JsonNode inEur = cell(groceries, "EUR").get("converted");
        assertThat(inEur.get("status").asString()).isEqualTo("RATE_MISSING");
        assertThat(hasNoAmount(inEur)).isTrue();
        assertThat(inEur.get("missing")).hasSize(1);
        assertThat(inEur.get("missing").get(0).get("from").asString()).isEqualTo("EUR");
        assertThat(inEur.get("missing").get(0).get("to").asString()).isEqualTo("BRL");
        assertThat(inEur.get("missing").get(0).get("fromDate").asString())
                .isEqualTo(on(3, 4).toString());
        // The category carries the worst status of its cells (EUR is RATE_MISSING),
        // never a partial multi-currency subtotal.
        JsonNode category = groceries.get("converted");
        assertThat(category.get("status").asString()).isEqualTo("RATE_MISSING");
        assertThat(hasNoAmount(category)).isTrue();
        assertThat(category.get("missing")).hasSize(1);
        assertThat(category.get("appliedRates")).isEmpty();
    }

    @Test
    void aCategoryWhoseCurrenciesAllConvertSumsTheirConvertedAmounts() throws Exception {
        aMarchWithThreeCurrencies();

        JsonNode report = report(alice);

        // Salário is BRL only; Lazer is 10 USD at 5.00.
        JsonNode pay = category(report, 3, "Salário", "INCOME").get("converted");
        assertThat(pay.get("status").asString()).isEqualTo("COMPLETE");
        assertThat(amount(pay.get("amount"))).isEqualByComparingTo("1000.00");
        JsonNode fun = category(report, 3, "Lazer", "EXPENSE").get("converted");
        assertThat(fun.get("status").asString()).isEqualTo("COMPLETE");
        assertThat(amount(fun.get("amount"))).isEqualByComparingTo("50.00");
    }

    // ── the credit card adjustment without a category ───────────────────

    @Test
    void aCreditAdjustmentWithoutACategoryLandsInTheSemCategoriaBucketAndTheSumsStayExact()
            throws Exception {
        rate(alice, USD, BRL, on(1, 1), "5.00");
        YearMonth reference = usdCardWithAnUncategorizedRefund(alice);
        assertThat(reference.getYear()).isEqualTo(year);

        JsonNode report = report(alice);

        JsonNode bucket = category(report, reference.getMonthValue(), "Sem categoria", "EXPENSE");
        assertThat(bucket.get("categoryId").isNull()).isTrue();
        assertThat(amount(cell(bucket, "USD").get("amount"))).isEqualByComparingTo("-10.00");
        JsonNode purchase = category(report, reference.getMonthValue(), "Compras", "EXPENSE");
        assertThat(amount(cell(purchase, "USD").get("amount"))).isEqualByComparingTo("100.00");
        // 100 purchase - 10 refund: the bucket keeps the totals exact.
        JsonNode expense = month(report, reference.getMonthValue()).get("totals").get("expense");
        assertThat(amount(expense.get("byCurrency").get(0).get("amount")))
                .isEqualByComparingTo("90.00");
        assertNativeSumsAreExact(report);
        // Card expense is converted on min(end of the invoice month, today).
        assertThat(amount(expense.get("converted").get("amount"))).isEqualByComparingTo("450.00");
        assertThat(amount(bucket.get("converted").get("amount"))).isEqualByComparingTo("-50.00");
    }

    @Test
    void aUserCategoryNamedSemCategoriaKeepsItsOwnIdAndIsNotTheBucket() throws Exception {
        // The bucket is told apart by its null id, never by its name.
        Long lookalike = newCategory(alice, "Sem categoria", CategoryType.EXPENSE);
        transaction(alice, "EXPENSE", "30.00", on(5, 5), lookalike, "BRL");

        JsonNode report = report(alice);

        JsonNode row = category(report, 5, "Sem categoria", "EXPENSE");
        assertThat(row.get("categoryId").asLong()).isEqualTo(lookalike);
    }

    // ── the drift rule ──────────────────────────────────────────────────

    @Test
    void theCellsMayDifferFromTheTotalsByGroupRounding() throws Exception {
        // 2 expenses of 0,50 USD on the same day, in 2 categories, at 5,01.
        rate(alice, USD, BRL, on(3, 1), "5.01");
        transaction(alice, "EXPENSE", "0.50", on(3, 10), food, "USD");
        transaction(alice, "EXPENSE", "0.50", on(3, 10), leisure, "USD");

        JsonNode report = report(alice);

        // Each cell is its own group: 0,50 x 5,01 = 2,505 -> 2,51.
        JsonNode groceries = cell(category(report, 3, "Alimentação", "EXPENSE"), "USD");
        JsonNode fun = cell(category(report, 3, "Lazer", "EXPENSE"), "USD");
        assertThat(amount(groceries.get("converted").get("amount"))).isEqualByComparingTo("2.51");
        assertThat(amount(fun.get("converted").get("amount"))).isEqualByComparingTo("2.51");
        // The total is one group (day, USD): 1,00 x 5,01 = 5,01 (the dashboard's figure).
        JsonNode total = month(report, 3).get("totals").get("expense").get("converted");
        assertThat(amount(total.get("amount"))).isEqualByComparingTo("5.01");
        // The API does not force the cells to add up; the gap stays within 0,5 x groups.
        var cells = amount(groceries.get("converted").get("amount"))
                .add(amount(fun.get("converted").get("amount")));
        assertThat(cells).isEqualByComparingTo("5.02");
        assertThat(cells.subtract(amount(total.get("amount"))).abs())
                .isLessThanOrEqualTo(new BigDecimal("0.01"));
        // The native sums stay exact.
        assertNativeSumsAreExact(report);
    }

    @Test
    void theYearIsTheSumOfTheTwelveRoundedMonthsNotAConversionOfTheYear() throws Exception {
        rate(alice, USD, BRL, on(3, 1), "5.01");
        transaction(alice, "EXPENSE", "0.50", on(3, 10), food, "USD");
        transaction(alice, "EXPENSE", "0.50", on(4, 10), food, "USD");

        JsonNode report = report(alice);

        // 2,505 -> 2,51 in each month; 1,00 x 5,01 = 5,01 would be a conversion of the year.
        assertThat(amount(month(report, 3).get("totals").get("expense").get("converted")
                .get("amount"))).isEqualByComparingTo("2.51");
        assertThat(amount(month(report, 4).get("totals").get("expense").get("converted")
                .get("amount"))).isEqualByComparingTo("2.51");
        JsonNode year = report.get("yearTotals").get("expense");
        assertThat(amount(year.get("converted").get("amount"))).isEqualByComparingTo("5.02");
        assertThat(amount(year.get("byCurrency").get(0).get("amount")))
                .isEqualByComparingTo("1.00");
    }

    // ── the month result ────────────────────────────────────────────────

    @Test
    void theMonthResultIsTheDifferenceOfTheTwoRoundedTotals() throws Exception {
        rate(alice, USD, BRL, on(3, 1), "5.01");
        transaction(alice, "INCOME", "1000.00", on(3, 2), salary, "BRL");
        transaction(alice, "EXPENSE", "0.50", on(3, 10), food, "USD");
        transaction(alice, "EXPENSE", "0.50", on(3, 10), leisure, "USD");

        JsonNode totals = month(report(alice), 3).get("totals");

        // 1000,00 - 5,01, not a conversion of the net per group.
        assertThat(amount(totals.get("monthResult").get("converted").get("amount")))
                .isEqualByComparingTo("994.99");
        assertThat(totals.get("monthResult").get("converted").get("status").asString())
                .isEqualTo("COMPLETE");
    }

    // ── partial and missing rates ───────────────────────────────────────

    @Test
    void withoutAnyQuotationTheConvertedHasNoAmountAndNamesTheMissingPair() throws Exception {
        transaction(alice, "INCOME", "1000.00", on(3, 2), salary, "BRL");
        transaction(alice, "EXPENSE", "100.00", on(3, 4), food, "USD");

        JsonNode report = report(alice);

        JsonNode expense = month(report, 3).get("totals").get("expense").get("converted");
        assertThat(expense.get("status").asString()).isEqualTo("RATE_MISSING");
        // Never the native 100, never 1:1, never zero.
        assertThat(hasNoAmount(expense)).isTrue();
        assertThat(expense.get("appliedRates")).isEmpty();
        assertThat(expense.get("missing").get(0).get("from").asString()).isEqualTo("USD");
        assertThat(month(report, 3).get("totals").get("income").get("converted")
                .get("status").asString()).isEqualTo("COMPLETE");
        JsonNode result = month(report, 3).get("totals").get("monthResult").get("converted");
        assertThat(result.get("status").asString()).isEqualTo("RATE_MISSING");
        assertThat(hasNoAmount(result)).isTrue();
        // The native amounts stay visible.
        assertThat(amount(cell(category(report, 3, "Alimentação", "EXPENSE"), "USD")
                .get("amount"))).isEqualByComparingTo("100.00");
        assertThat(report.get("yearTotals").get("expense").get("converted").get("status")
                .asString()).isEqualTo("RATE_MISSING");
    }

    @Test
    void aCurrencyWithAQuotationForOnlyPartOfItsDaysIsPartialInThatCell() throws Exception {
        // The only quotation is dated the 5th: day 3 has none, day 9 has it.
        rate(alice, USD, BRL, on(3, 5), "5.00");
        transaction(alice, "EXPENSE", "10.00", on(3, 3), food, "USD");
        transaction(alice, "EXPENSE", "20.00", on(3, 9), food, "USD");

        JsonNode usd = cell(category(report(alice), 3, "Alimentação", "EXPENSE"), "USD");

        JsonNode converted = usd.get("converted");
        assertThat(converted.get("status").asString()).isEqualTo("PARTIAL");
        assertThat(hasNoAmount(converted)).isTrue();
        assertThat(converted.get("appliedRates")).hasSize(1);
        assertThat(converted.get("missing").get(0).get("fromDate").asString())
                .isEqualTo(on(3, 3).toString());
    }

    @Test
    void theYearCarriesTheWorstMonthStatusWhenOneMonthMissedItsRate() throws Exception {
        rate(alice, USD, BRL, on(3, 1), "5.00");
        // Gap in February (no quotation on or before day 10), covered in March.
        transaction(alice, "EXPENSE", "10.00", on(2, 10), food, "USD");
        transaction(alice, "EXPENSE", "10.00", on(3, 10), food, "USD");

        JsonNode report = report(alice);

        assertThat(month(report, 2).get("totals").get("expense").get("converted")
                .get("status").asString()).isEqualTo("RATE_MISSING");
        assertThat(month(report, 3).get("totals").get("expense").get("converted")
                .get("status").asString()).isEqualTo("COMPLETE");
        // Design 5.5: the year has the worst status of its months, and no amount.
        JsonNode year = report.get("yearTotals").get("expense").get("converted");
        assertThat(year.get("status").asString()).isEqualTo("RATE_MISSING");
        assertThat(hasNoAmount(year)).isTrue();
        assertThat(year.get("appliedRates")).isEmpty();
        assertThat(year.get("missing")).hasSize(1);
        assertThat(year.get("missing").get(0).get("fromDate").asString())
                .isEqualTo(on(2, 10).toString());
        // The result of the year is the sum of the monthly results: same status.
        JsonNode result = report.get("yearTotals").get("monthResult").get("converted");
        assertThat(result.get("status").asString()).isEqualTo("RATE_MISSING");
        assertThat(hasNoAmount(result)).isTrue();
        assertThat(result.get("missing")).hasSize(1);
    }

    /**
     * The year result is the sum of the twelve monthly results (5.5), so it carries
     * the worst status of the months: a month with no rate makes it RATE_MISSING,
     * with no applied quotation, even when the year income did convert.
     *
     * <p>Fail-able by construction: if {@code AnnualReportService.yearTotals} derived
     * the year result as {@code converter.difference(year income, year expense)}, the
     * rated March income would leave one applied quotation on the left side, and
     * {@code ConvertedTotal.of} (which derives the status from the union of what is
     * known and what is missing) would turn the status PARTIAL with that quotation
     * listed. The status and the empty {@code appliedRates} asserted below would both
     * fail. {@code ConvertedSums.sum} gives RATE_MISSING and lists no quotation.
     */
    @Test
    void theYearResultFollowsTheWorstMonthAndListsNoRateEvenWhenTheYearIncomeConverted()
            throws Exception {
        rate(alice, USD, BRL, on(3, 1), "5.00");
        // February has no quotation on or before day 10; March does.
        transaction(alice, "EXPENSE", "10.00", on(2, 10), food, "USD");
        transaction(alice, "EXPENSE", "10.00", on(3, 10), food, "USD");
        transaction(alice, "INCOME", "100.00", on(3, 12), salary, "USD");

        JsonNode report = report(alice);

        // The parts: the rated March converts, so its result is COMPLETE with the rate.
        JsonNode march = month(report, 3).get("totals").get("monthResult").get("converted");
        assertThat(march.get("status").asString()).isEqualTo("COMPLETE");
        assertThat(amount(march.get("amount"))).isEqualByComparingTo("450.00");
        assertThat(march.get("appliedRates")).hasSize(1);
        JsonNode february = month(report, 2).get("totals").get("monthResult").get("converted");
        assertThat(february.get("status").asString()).isEqualTo("RATE_MISSING");
        assertThat(hasNoAmount(february)).isTrue();
        // The year income converted on its own and does list the quotation.
        JsonNode yearIncome = report.get("yearTotals").get("income").get("converted");
        assertThat(yearIncome.get("status").asString()).isEqualTo("COMPLETE");
        assertThat(amount(yearIncome.get("amount"))).isEqualByComparingTo("500.00");
        assertThat(yearIncome.get("appliedRates")).hasSize(1);
        // The year expense has the worst month status.
        assertThat(report.get("yearTotals").get("expense").get("converted").get("status")
                .asString()).isEqualTo("RATE_MISSING");
        // The year result follows the worst of the twelve results: nothing converted
        // is claimed, no quotation is listed, and the gap is the February one.
        JsonNode result = report.get("yearTotals").get("monthResult").get("converted");
        assertThat(result.get("status").asString()).isEqualTo("RATE_MISSING");
        assertThat(hasNoAmount(result)).isTrue();
        assertThat(result.get("appliedRates")).isEmpty();
        assertThat(result.get("missing")).hasSize(1);
        assertThat(result.get("missing").get(0).get("from").asString()).isEqualTo("USD");
        assertThat(result.get("missing").get(0).get("fromDate").asString())
                .isEqualTo(on(2, 10).toString());
    }

    @Test
    void theYearIsPartialWhenAMonthIsPartialAndTheOthersConverted() throws Exception {
        // The quotation is dated the 5th: March 3 has none, April 9 has it.
        rate(alice, USD, BRL, on(3, 5), "5.00");
        transaction(alice, "EXPENSE", "10.00", on(3, 3), food, "USD");
        transaction(alice, "EXPENSE", "20.00", on(3, 9), food, "USD");
        transaction(alice, "EXPENSE", "10.00", on(4, 9), food, "USD");

        JsonNode year = report(alice).get("yearTotals").get("expense").get("converted");

        assertThat(year.get("status").asString()).isEqualTo("PARTIAL");
        assertThat(hasNoAmount(year)).isTrue();
        assertThat(year.get("appliedRates")).hasSize(1);
        assertThat(year.get("missing")).hasSize(1);
    }

    @Test
    void aStaleQuotationStaysFlaggedWithItsOldestUseInTheMonthAndTheYear() throws Exception {
        rate(alice, USD, BRL, on(1, 1), "5.00");
        transaction(alice, "EXPENSE", "10.00", on(1, 3), food, "USD");
        transaction(alice, "EXPENSE", "10.00", on(3, 10), food, "USD");

        JsonNode report = report(alice);

        JsonNode january = month(report, 1).get("totals").get("expense").get("converted")
                .get("appliedRates").get(0);
        JsonNode march = month(report, 3).get("totals").get("expense").get("converted")
                .get("appliedRates").get(0);
        JsonNode yearRate = report.get("yearTotals").get("expense").get("converted")
                .get("appliedRates");
        assertThat(march.get("stale").asBoolean()).isTrue();
        assertThat(march.get("actionableBlocked").asBoolean()).isTrue();
        assertThat(yearRate).hasSize(1);
        assertThat(yearRate.get(0).get("stale").asBoolean()).isTrue();
        assertThat(yearRate.get(0).get("actionableBlocked").asBoolean()).isTrue();
        // The year keeps the oldest use (March, the greater age), not the fresh January one.
        assertThat(january.get("stale").asBoolean()).isFalse();
        assertThat(yearRate.get(0).get("ageDays").asInt())
                .isEqualTo(march.get("ageDays").asInt())
                .isGreaterThan(january.get("ageDays").asInt());
    }

    // ── agreement with the dashboard ────────────────────────────────────

    @Test
    void theMonthTotalsAreTheSameFiguresTheDashboardShowsForThatMonth() throws Exception {
        aMarchWithThreeCurrencies();

        JsonNode report = report(alice);
        String dashboard = mockMvc.perform(get("/api/dashboard").cookie(alice.session())
                        .param("month", YearMonth.of(year, 3).toString()))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        JsonNode panel = objectMapper.readTree(dashboard);

        for (String side : new String[] {"income", "expense", "monthResult"}) {
            JsonNode mine = month(report, 3).get("totals").get(side);
            JsonNode theirs = panel.get(side);
            assertThat(mine.get("converted").get("status").asString())
                    .as(side).isEqualTo(theirs.get("converted").get("status").asString());
            if (!hasNoAmount(theirs.get("converted"))) {
                assertThat(amount(mine.get("converted").get("amount")))
                        .as(side).isEqualByComparingTo(amount(theirs.get("converted").get("amount")));
            }
            assertThat(mine.get("byCurrency")).as(side).isEqualTo(theirs.get("byCurrency"));
        }
    }

    // ── ownership ───────────────────────────────────────────────────────

    @Test
    void anotherOwnersDataAndQuotationsNeverAppear() throws Exception {
        rate(bruno, USD, BRL, on(3, 1), "9.00");
        transaction(bruno, "INCOME", "5000.00", on(3, 2),
                categoryId(bruno, "Salário", CategoryType.INCOME), "BRL");
        transaction(bruno, "EXPENSE", "77.00", on(3, 3),
                categoryId(bruno, "Alimentação", CategoryType.EXPENSE), "USD");
        usdCardWithAnUncategorizedRefund(bruno);
        // Alice has a USD expense of her own and no quotation of her own.
        transaction(alice, "EXPENSE", "10.00", on(3, 4), food, "USD");

        JsonNode mine = report(alice);

        assertThat(month(mine, 3).get("byCategory")).hasSize(1);
        assertThat(category(mine, 3, "Alimentação", "EXPENSE")).isNotNull();
        // Bruno's 9,00 quotation is not applied to Alice: she still has no rate.
        assertThat(month(mine, 3).get("totals").get("expense").get("converted")
                .get("status").asString()).isEqualTo("RATE_MISSING");
        assertThat(mine.get("yearTotals").get("income").get("byCurrency")).isEmpty();
        assertThat(mine.toString()).doesNotContain("5000").doesNotContain("77.00");
        for (JsonNode month : mine.get("months")) {
            if (month.get("month").asInt() != 3) {
                assertThat(month.get("byCategory")).isEmpty();
            }
        }
        // And the other way round: Bruno sees his own.
        JsonNode his = report(bruno);
        assertThat(amount(cell(category(his, 3, "Alimentação", "EXPENSE"), "USD").get("amount")))
                .isEqualByComparingTo("77.00");
        assertThat(amount(cell(category(his, 3, "Alimentação", "EXPENSE"), "USD")
                .get("converted").get("amount"))).isEqualByComparingTo("693.00");
    }

    @Test
    void theReportRequiresASession() throws Exception {
        mockMvc.perform(get("/api/reports/annual").param("year", String.valueOf(year)))
                .andExpect(status().isUnauthorized());
        mockMvc.perform(get("/api/reports/annual.csv").param("year", String.valueOf(year)))
                .andExpect(status().isUnauthorized());
    }

    // ── year validation (RFC 9457) ──────────────────────────────────────

    @Test
    void aYearOutsideTwoThousandAndTheCurrentYearIsRefusedWithAProblemDetail() throws Exception {
        for (Object bad : new Object[] {1999, today.getYear() + 1, 0, -2024, "abc", "20x6", " "}) {
            reportRequest(alice, bad)
                    .andExpect(status().isUnprocessableEntity())
                    .andExpect(jsonPath("$.code").value("REPORT_YEAR_INVALID"))
                    .andExpect(jsonPath("$.status").value(422))
                    .andExpect(jsonPath("$.type").value("https://finora.app/errors/business-rule"))
                    .andExpect(jsonPath("$.detail").value(
                            "Informe um ano de 2000 a " + today.getYear() + "."));
        }
    }

    @Test
    void aMissingYearIsRefusedTheSameWay() throws Exception {
        mockMvc.perform(get("/api/reports/annual").cookie(alice.session()))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("REPORT_YEAR_INVALID"));
    }

    @Test
    void theFirstAndTheLastAcceptedYearsAreServed() throws Exception {
        reportRequest(alice, 2000).andExpect(status().isOk())
                .andExpect(jsonPath("$.year").value(2000))
                .andExpect(jsonPath("$.months", hasSize(12)));
        reportRequest(alice, today.getYear()).andExpect(status().isOk())
                .andExpect(jsonPath("$.year").value(today.getYear()));
    }
}
