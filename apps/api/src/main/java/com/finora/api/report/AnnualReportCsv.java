package com.finora.api.report;

import com.finora.api.common.csv.CsvWriter;
import com.finora.api.common.money.AppliedRate;
import com.finora.api.common.money.ConvertedTotal;
import com.finora.api.exchangerate.ConvertedAmounts;
import com.finora.api.report.AnnualReportDtos.AnnualReportResponse;
import com.finora.api.report.AnnualReportDtos.CategoryReport;
import com.finora.api.report.AnnualReportDtos.CurrencyCell;
import com.finora.api.report.AnnualReportDtos.MonthReport;
import java.io.StringWriter;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.stream.Collectors;

/**
 * Writes the annual report as CSV, one row per {@code nativeByCurrency[]} item of
 * the very response the JSON endpoint returns, so the two can never disagree.
 *
 * <p>Money cells carry the places of their own currency (a yen has none): the
 * writer never formats money itself. {@code converted_amount} is empty whenever
 * the item's status is not COMPLETE, never the native value and never zero.
 * {@code rate_dates} lists the quotation dates behind the converted value as
 * provenance, not as a way to redo the conversion: the quotation can be edited
 * later and its value is not in the file.
 */
final class AnnualReportCsv {

    /** The columns, fixed by the design (5.5). */
    static final List<String> COLUMNS = List.of("year", "month", "category", "type", "currency",
            "native_amount", "base_currency", "converted_amount", "rate_dates", "status");

    private AnnualReportCsv() {
    }

    /** A finished download: the file name and its UTF-8 bytes. */
    record File(String filename, byte[] content) {
    }

    static File of(AnnualReportResponse report) {
        StringWriter out = new StringWriter();
        CsvWriter csv = new CsvWriter(out);
        COLUMNS.forEach(csv::text);
        csv.endRow();
        for (MonthReport month : report.months()) {
            for (CategoryReport category : month.byCategory()) {
                for (CurrencyCell cell : category.nativeByCurrency()) {
                    row(csv, report, month, category, cell);
                }
            }
        }
        csv.flush();
        return new File("finora-relatorio-anual-%d.csv".formatted(report.year()),
                out.toString().getBytes(StandardCharsets.UTF_8));
    }

    private static void row(CsvWriter csv, AnnualReportResponse report, MonthReport month,
            CategoryReport category, CurrencyCell cell) {
        ConvertedTotal converted = cell.converted();
        csv.number(report.year())
                .number(month.month())
                // The bucket without a category keeps its row, with an empty name.
                .text(category.categoryId() == null ? null : category.categoryName())
                .text(category.type().name())
                .text(cell.currency().name())
                .number(ConvertedAmounts.round(cell.amount(), cell.currency()))
                .text(report.baseCurrency().name());
        if (converted.status() == ConvertedTotal.Status.COMPLETE) {
            csv.number(ConvertedAmounts.round(converted.amount(), report.baseCurrency()));
        } else {
            csv.blank();
        }
        csv.text(converted.appliedRates().stream()
                        .map(AppliedRate::rateDate)
                        .distinct()
                        .sorted()
                        .map(Object::toString)
                        .collect(Collectors.joining(";")))
                .text(converted.status().name())
                .endRow();
    }
}
