package com.finora.api.exchangerate.importer;

import com.finora.api.common.csv.CsvReader;
import com.finora.api.common.csv.CsvReader.CsvFormatException;
import com.finora.api.common.csv.CsvReader.Row;
import com.finora.api.exchangerate.ReferenceFileImporter;
import java.io.IOException;
import java.io.InputStream;
import java.math.BigDecimal;
import java.time.LocalDate;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.regex.Pattern;
import org.springframework.stereotype.Component;

/**
 * The euro foreign exchange reference rates history of the European Central
 * Bank (format {@code ecb}, the {@code eurofxref-hist.csv} inside the zip the
 * user unzips; see {@code docs/exchange-rate-importers.md}).
 *
 * <p>Comma separated, header {@code Date,USD,JPY,...,ZAR,} (a trailing comma),
 * one row per date in {@code AAAA-MM-DD}, each cell the units of that currency
 * per 1 EUR, or {@code N/A} when not published. Every published cell of a
 * catalogue currency becomes {@code (date, EUR, <column>, rate)}. Columns outside
 * the catalogue, {@code N/A} cells and empty cells are skipped, which is not an
 * error. A cell that is not a decimal above zero (0, 0.0, a negative, text) is
 * left blank, so the shared reader reports {@code EXCHANGE_RATE_INVALID} for that
 * pair without echoing the cell.
 *
 * <p>The header must be {@code Date} followed only by three-letter currency
 * codes (one trailing empty cell, the published trailing comma, is allowed);
 * anything else is another kind of file and is refused as a whole. A data row
 * has as many cells as the header, with at most that same one trailing empty
 * cell dropped; any other count is {@code malformed}.
 *
 * <p>One date row expands to as many rows as it has usable cells, so the shared
 * limit of 20,000 rows is checked after the expansion of every line, whatever
 * the line produced (rows, a malformed row or a bad date). A date that is not a
 * real calendar date yields one row with a blank date, so the shared reader
 * reports a single {@code DATE_INVALID} for the line instead of one per currency.
 *
 * <p>Stateless, so one instance serves every request.
 */
@Component
public class EcbReferenceFileImporter implements ReferenceFileImporter {

    public static final String ID = "ecb";

    private static final String BASE_CURRENCY = "EUR";
    private static final String NOT_PUBLISHED = "N/A";
    private static final Pattern ISO_DATE = Pattern.compile("\\d{4}-\\d{2}-\\d{2}");
    private static final Pattern CURRENCY_HEADER = Pattern.compile("[A-Za-z]{3}");
    /** Bounded digits so a hostile cell cannot make {@code BigDecimal} do huge work. */
    private static final Pattern DECIMAL = Pattern.compile("\\d{1,30}(\\.\\d{1,30})?");

    /** A catalogue column: its position in the row and the currency it quotes. */
    private record Column(int index, String currency) {
    }

    @Override
    public String id() {
        return ID;
    }

    @Override
    public List<SourceRow> parse(InputStream in) throws IOException {
        List<Row> records;
        try {
            // Header + MAX_ROWS date rows; rows with no usable cell still count as lines.
            records = CsvReader.read(in, ImportFileSupport.MAX_ROWS + 1);
        } catch (CsvFormatException e) {
            throw ImportFileSupport.fromCsv(e);
        }
        List<String> header = records.isEmpty()
                ? List.of() : withoutPublishedTrailingComma(trimmed(records.get(0).fields()));
        if (!isHeader(header)) {
            throw ImportFileSupport.invalid(
                    "O cabeçalho deve ser Date seguido dos códigos de moeda de 3 letras.");
        }
        List<Column> columns = catalogueColumns(header);

        List<SourceRow> rows = new ArrayList<>();
        for (Row record : records.subList(1, records.size())) {
            List<String> cells = trimmed(record.fields());
            if (cells.stream().allMatch(String::isEmpty)) {
                // Only spaces or commas: the shared reader keeps such a line as a record,
                // but it says nothing, so it is a blank line like any other.
                continue;
            }
            if (cells.size() == header.size() + 1) {
                cells = withoutPublishedTrailingComma(cells);
            }
            expand(record.lineNumber(), cells, header.size(), columns, rows);
            if (rows.size() > ImportFileSupport.MAX_ROWS) {
                throw ImportFileSupport.tooManyRows();
            }
        }
        return rows;
    }

    /** Appends what one data line says: its rows, one malformed row, or nothing. */
    private static void expand(int line, List<String> cells, int headerSize,
                               List<Column> columns, List<SourceRow> rows) {
        if (cells.size() != headerSize) {
            rows.add(SourceRow.malformed(line));
            return;
        }
        if (columns.isEmpty()) {
            return;
        }
        String date = cells.get(0);
        if (!isCalendarDate(date)) {
            rows.add(new SourceRow(line, "", BASE_CURRENCY, columns.get(0).currency(), "1"));
            return;
        }
        for (Column column : columns) {
            String cell = cells.get(column.index());
            if (cell.isEmpty() || NOT_PUBLISHED.equalsIgnoreCase(cell)) {
                continue;
            }
            rows.add(new SourceRow(line, date, BASE_CURRENCY, column.currency(), rate(cell)));
        }
    }

    /** The cell when it is a decimal above zero; blank otherwise, so the row is invalid. */
    private static String rate(String cell) {
        return DECIMAL.matcher(cell).matches() && new BigDecimal(cell).signum() > 0 ? cell : "";
    }

    /** {@code Date} and then only currency codes, at least one. */
    private static boolean isHeader(List<String> header) {
        if (header.size() < 2 || !"date".equals(header.get(0).toLowerCase(Locale.ROOT))) {
            return false;
        }
        return header.subList(1, header.size()).stream()
                .allMatch(code -> CURRENCY_HEADER.matcher(code).matches());
    }

    private static List<Column> catalogueColumns(List<String> header) {
        List<Column> columns = new ArrayList<>();
        for (int i = 1; i < header.size(); i++) {
            String currency = header.get(i).toUpperCase(Locale.ROOT);
            if (ImportFileSupport.inCatalogue(currency) && !BASE_CURRENCY.equals(currency)) {
                columns.add(new Column(i, currency));
            }
        }
        return columns;
    }

    private static List<String> trimmed(List<String> fields) {
        List<String> cells = new ArrayList<>(fields.size());
        for (String field : fields) {
            cells.add(field.trim());
        }
        return cells;
    }

    /**
     * Drops the one empty cell the published trailing comma leaves at the end,
     * and only that one: a second empty cell is a real (empty) cell and keeps
     * the count honest.
     */
    private static List<String> withoutPublishedTrailingComma(List<String> cells) {
        List<String> kept = new ArrayList<>(cells);
        if (!kept.isEmpty() && kept.get(kept.size() - 1).isEmpty()) {
            kept.remove(kept.size() - 1);
        }
        return kept;
    }

    private static boolean isCalendarDate(String text) {
        if (!ISO_DATE.matcher(text).matches()) {
            return false;
        }
        try {
            LocalDate.parse(text);
            return true;
        } catch (DateTimeParseException e) {
            return false;
        }
    }
}
