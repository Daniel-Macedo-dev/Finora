package com.finora.api.exchangerate.importer;

import com.finora.api.common.csv.CsvReader;
import com.finora.api.common.csv.CsvReader.CsvFormatException;
import com.finora.api.common.csv.CsvReader.Row;
import com.finora.api.exchangerate.ReferenceFileImporter;
import java.io.IOException;
import java.io.InputStream;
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
 * the catalogue and {@code N/A} cells are skipped, which is not an error.
 *
 * <p>One date row expands to as many rows as it has usable cells, so the shared
 * limit of 20,000 rows is checked after the expansion, while the rows are built.
 * A data row with another number of cells is {@code malformed}. A date that is
 * not a real calendar date yields one row with a blank date, so the shared reader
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
                ? List.of() : withoutTrailingBlanks(records.get(0).fields());
        if (header.size() < 2 || !"date".equals(header.get(0).toLowerCase(Locale.ROOT))) {
            throw ImportFileSupport.invalid(
                    "O cabeçalho deve começar com Date e listar ao menos uma moeda.");
        }
        List<Column> columns = catalogueColumns(header);

        List<SourceRow> rows = new ArrayList<>();
        for (Row record : records.subList(1, records.size())) {
            List<String> cells = withoutTrailingBlanks(record.fields());
            if (cells.isEmpty()) {
                // Only spaces or commas: the shared reader keeps such a line as a record,
                // but it says nothing, so it is a blank line like any other.
                continue;
            }
            if (cells.size() != header.size()) {
                rows.add(SourceRow.malformed(record.lineNumber()));
                continue;
            }
            if (columns.isEmpty()) {
                continue;
            }
            String date = cells.get(0);
            if (!isCalendarDate(date)) {
                rows.add(new SourceRow(record.lineNumber(), "", BASE_CURRENCY,
                        columns.get(0).currency(), "1"));
                continue;
            }
            for (Column column : columns) {
                String cell = cells.get(column.index());
                if (NOT_PUBLISHED.equalsIgnoreCase(cell)) {
                    continue;
                }
                rows.add(new SourceRow(record.lineNumber(), date, BASE_CURRENCY,
                        column.currency(), cell));
            }
            if (rows.size() > ImportFileSupport.MAX_ROWS) {
                throw ImportFileSupport.tooManyRows();
            }
        }
        return rows;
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

    /** Trimmed cells without the empty ones the trailing comma leaves at the end. */
    private static List<String> withoutTrailingBlanks(List<String> fields) {
        List<String> cells = new ArrayList<>(fields.size());
        for (String field : fields) {
            cells.add(field.trim());
        }
        while (!cells.isEmpty() && cells.get(cells.size() - 1).isEmpty()) {
            cells.remove(cells.size() - 1);
        }
        return cells;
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
