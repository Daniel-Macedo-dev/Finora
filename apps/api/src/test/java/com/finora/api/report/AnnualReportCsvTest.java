package com.finora.api.report;

import static com.finora.api.common.money.CurrencyCode.BRL;
import static com.finora.api.common.money.CurrencyCode.JPY;
import static com.finora.api.common.money.CurrencyCode.USD;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.finora.api.category.CategoryType;
import java.time.YearMonth;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.stream.Collectors;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;

/**
 * FX-S9, RF-14: {@code GET /api/reports/annual.csv}. Each row is one
 * {@code nativeByCurrency[]} item of the JSON of the same year, with the same
 * {@code converted}.
 */
class AnnualReportCsvTest extends AnnualReportSupport {

    private static final String HEADER =
            "year,month,category,type,currency,native_amount,base_currency,converted_amount,"
                    + "rate_dates,status";

    /** The CSV body as rows of cells; the synthetic names used here have no comma. */
    private static List<List<String>> rows(String csv) {
        List<List<String>> rows = new ArrayList<>();
        for (String line : csv.split("\n", -1)) {
            if (!line.isEmpty()) {
                rows.add(Arrays.asList(line.split(",", -1)));
            }
        }
        return rows;
    }

    /** The row of a month, category, type and currency; fails when absent. */
    private static List<String> row(String csv, int month, String category, String type,
            String currency) {
        return rows(csv).stream()
                .skip(1)
                .filter(cells -> cells.get(1).equals(String.valueOf(month))
                        && cells.get(2).equals(category) && cells.get(3).equals(type)
                        && cells.get(4).equals(currency))
                .findFirst()
                .orElseThrow(() -> new AssertionError(
                        "no row " + month + "/" + category + "/" + type + "/" + currency));
    }

    /** A year with three currencies: complete, partial and missing cells, and a yen. */
    private void aBusyMarch() throws Exception {
        rate(alice, USD, BRL, on(3, 1), "5.00");
        rate(alice, JPY, BRL, on(3, 1), "0.04");
        transaction(alice, "INCOME", "1000.00", on(3, 2), salary, "BRL");
        transaction(alice, "EXPENSE", "200.00", on(3, 3), food, "BRL");
        transaction(alice, "EXPENSE", "100.00", on(3, 3), food, "USD");
        transaction(alice, "EXPENSE", "40.00", on(3, 4), food, "EUR");
        transaction(alice, "EXPENSE", "5000", on(3, 6), leisure, "JPY");
    }

    // ── response ────────────────────────────────────────────────────────

    @Test
    void itIsAnAttachmentThatIsNeverCachedWithTheFixedColumns() throws Exception {
        aBusyMarch();

        csvRequest(alice, year)
                .andExpect(status().isOk())
                .andExpect(header().string("Content-Type", "text/csv;charset=UTF-8"))
                .andExpect(header().string("Cache-Control", "no-store"))
                .andExpect(header().string("Content-Disposition",
                        "attachment; filename=\"finora-relatorio-anual-" + year + ".csv\""));
        assertThat(csv(alice).split("\n")[0]).isEqualTo(HEADER);
    }

    @Test
    void anEmptyYearIsJustTheHeader() throws Exception {
        assertThat(csv(alice)).isEqualTo(HEADER + "\n");
    }

    // ── the CSV is the JSON, row by row ─────────────────────────────────

    @Test
    void everyRowEqualsAnItemOfTheJsonInTheSameOrderWithTheSameConverted() throws Exception {
        aBusyMarch();
        usdCardWithAnUncategorizedRefund(alice);
        rate(alice, USD, BRL, on(1, 1), "5.00");

        JsonNode report = report(alice);
        List<List<String>> rows = rows(csv(alice));

        List<List<String>> expected = new ArrayList<>();
        for (JsonNode month : report.get("months")) {
            for (JsonNode category : month.get("byCategory")) {
                for (JsonNode item : category.get("nativeByCurrency")) {
                    JsonNode converted = item.get("converted");
                    String rateDates = new java.util.TreeSet<String>(
                            toList(converted.get("appliedRates"), "rateDate")).stream()
                            .collect(Collectors.joining(";"));
                    expected.add(Arrays.asList(
                            String.valueOf(report.get("year").asInt()),
                            String.valueOf(month.get("month").asInt()),
                            category.get("categoryId").isNull() ? ""
                                    : category.get("categoryName").asString(),
                            category.get("type").asString(),
                            item.get("currency").asString(),
                            amount(item.get("amount")).toPlainString(),
                            report.get("baseCurrency").asString(),
                            hasNoAmount(converted) ? "" : amount(converted.get("amount")).toPlainString(),
                            rateDates,
                            converted.get("status").asString()));
                }
            }
        }

        assertThat(rows.get(0)).isEqualTo(Arrays.asList(HEADER.split(",")));
        assertThat(rows).hasSize(expected.size() + 1);
        assertThat(expected).hasSizeGreaterThanOrEqualTo(6);
        for (int i = 0; i < expected.size(); i++) {
            List<String> actual = rows.get(i + 1);
            List<String> want = expected.get(i);
            // Amounts compare by value, so 100.00 and 100 are the same; the rest is text.
            for (int column = 0; column < want.size(); column++) {
                if (column == 5 || column == 7) {
                    assertThat(actual.get(column).isEmpty()).as("row %d col %d", i, column)
                            .isEqualTo(want.get(column).isEmpty());
                    if (!want.get(column).isEmpty()) {
                        assertThat(new java.math.BigDecimal(actual.get(column)))
                                .as("row %d col %d", i, column)
                                .isEqualByComparingTo(want.get(column));
                    }
                } else {
                    assertThat(actual.get(column)).as("row %d col %d", i, column)
                            .isEqualTo(want.get(column));
                }
            }
        }
    }

    private static List<String> toList(JsonNode array, String field) {
        List<String> values = new ArrayList<>();
        array.forEach(node -> values.add(node.get(field).asString()));
        return values;
    }

    // ── converted_amount ────────────────────────────────────────────────

    @Test
    void theConvertedAmountIsEmptyWheneverTheStatusIsNotComplete() throws Exception {
        aBusyMarch();
        // A USD day in February: the only USD quotation is dated March 1st.
        transaction(alice, "EXPENSE", "10.00", on(2, 10), food, "USD");
        transaction(alice, "EXPENSE", "10.00", on(3, 20), leisure, "USD");
        String body = csv(alice);

        // COMPLETE: the base currency, and USD / JPY with a quotation.
        assertThat(row(body, 3, "Alimentação", "EXPENSE", "BRL").subList(5, 10))
                .containsExactly("200.00", "BRL", "200.00", "", "COMPLETE");
        assertThat(row(body, 3, "Alimentação", "EXPENSE", "USD").subList(5, 10))
                .containsExactly("100.00", "BRL", "500.00", on(3, 1).toString(), "COMPLETE");
        // RATE_MISSING: no quotation of the euro at all; no amount, no rate date.
        assertThat(row(body, 3, "Alimentação", "EXPENSE", "EUR").subList(5, 10))
                .containsExactly("40.00", "BRL", "", "", "RATE_MISSING");
        // No USD quotation on or before February: that cell has no amount either.
        assertThat(row(body, 2, "Alimentação", "EXPENSE", "USD").subList(5, 10))
                .containsExactly("10.00", "BRL", "", "", "RATE_MISSING");
    }

    @Test
    void aPartialCellHasNoConvertedAmountButKeepsTheRateDateItUsed() throws Exception {
        rate(alice, USD, BRL, on(3, 5), "5.00");
        transaction(alice, "EXPENSE", "10.00", on(3, 3), food, "USD");
        transaction(alice, "EXPENSE", "20.00", on(3, 9), food, "USD");

        List<String> row = row(csv(alice), 3, "Alimentação", "EXPENSE", "USD");

        assertThat(row.subList(5, 10))
                .containsExactly("30.00", "BRL", "", on(3, 5).toString(), "PARTIAL");
    }

    @Test
    void theRateDatesListEveryQuotationUsedSortedAndSeparatedBySemicolons() throws Exception {
        rate(alice, USD, BRL, on(3, 1), "5.00");
        rate(alice, USD, BRL, on(3, 8), "6.00");
        transaction(alice, "EXPENSE", "10.00", on(3, 3), food, "USD");
        transaction(alice, "EXPENSE", "10.00", on(3, 9), food, "USD");

        List<String> row = row(csv(alice), 3, "Alimentação", "EXPENSE", "USD");

        // 10 x 5,00 + 10 x 6,00.
        assertThat(row.subList(5, 10)).containsExactly("20.00", "BRL", "110.00",
                on(3, 1) + ";" + on(3, 8), "COMPLETE");
    }

    // ── money cells use the places of their own currency ────────────────

    @Test
    void aYenHasNoDecimalPlacesInTheNativeCellAndTheConvertedCellHasTheBasePlaces()
            throws Exception {
        aBusyMarch();

        List<String> yen = row(csv(alice), 3, "Lazer", "EXPENSE", "JPY");

        // 5000 JPY x 0,04 = 200,00 BRL: never "5000.00".
        assertThat(yen.subList(5, 10))
                .containsExactly("5000", "BRL", "200.00", on(3, 1).toString(), "COMPLETE");
    }

    // ── formula-safe text, numbers untouched ────────────────────────────

    @Test
    void aCategoryNameThatLooksLikeAFormulaIsPrefixedButNegativeNumbersAreNot() throws Exception {
        Long formula = newCategory(alice, "=SOMA(A1)", CategoryType.EXPENSE);
        transaction(alice, "EXPENSE", "30.00", on(5, 5), formula, "BRL");
        rate(alice, USD, BRL, on(1, 1), "5.00");
        YearMonth reference = usdCardWithAnUncategorizedRefund(alice);
        String body = csv(alice);

        assertThat(row(body, 5, "'=SOMA(A1)", "EXPENSE", "BRL").get(2)).isEqualTo("'=SOMA(A1)");
        // The refund has no category (an empty cell) and a negative amount: a sign, not a formula.
        List<String> refund = row(body, reference.getMonthValue(), "", "EXPENSE", "USD");
        assertThat(refund.get(5)).isEqualTo("-10.00");
        assertThat(refund.get(7)).isEqualTo("-50.00");
        assertThat(body).doesNotContain("'-10.00").doesNotContain("'-50.00");
    }

    // ── ownership and validation ────────────────────────────────────────

    @Test
    void anotherOwnersRowsNeverAppear() throws Exception {
        rate(bruno, USD, BRL, on(3, 1), "9.00");
        transaction(bruno, "EXPENSE", "77.00", on(3, 3),
                categoryId(bruno, "Alimentação", CategoryType.EXPENSE), "USD");
        usdCardWithAnUncategorizedRefund(bruno);
        transaction(alice, "EXPENSE", "10.00", on(3, 4), food, "USD");

        String mine = csv(alice);
        String his = csv(bruno);

        assertThat(rows(mine)).hasSize(2);
        assertThat(mine).doesNotContain("77.00").doesNotContain("693.00");
        // Alice has no quotation of her own: Bruno's 9,00 is not applied to her.
        assertThat(row(mine, 3, "Alimentação", "EXPENSE", "USD").subList(7, 10))
                .containsExactly("", "", "RATE_MISSING");
        assertThat(his).contains("77.00,BRL,693.00");
    }

    @Test
    void aBadYearIsRefusedWithAProblemDetailAndNoFile() throws Exception {
        csvRequest(alice, 1999)
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("REPORT_YEAR_INVALID"));
        csvRequest(alice, today.getYear() + 1)
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("REPORT_YEAR_INVALID"));
        csvRequest(alice, "abc")
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("REPORT_YEAR_INVALID"));
    }
}
