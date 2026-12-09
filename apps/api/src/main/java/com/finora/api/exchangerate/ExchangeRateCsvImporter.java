package com.finora.api.exchangerate;

import com.finora.api.common.csv.CsvReader;
import com.finora.api.common.csv.CsvReader.CsvFormatException;
import com.finora.api.common.csv.CsvReader.Row;
import com.finora.api.common.error.BusinessRuleException;
import com.finora.api.common.money.CurrencyCode;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.Clock;
import java.time.LocalDate;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Pattern;
import org.springframework.stereotype.Component;

/**
 * The internal CSV contract {@code date,from,to,rate} (registered as the
 * format {@code internal}) and the one function, {@link #read}, through which
 * every import format is judged.
 *
 * <p>{@link #read} is shared by the preview and the import, so both endpoints
 * always agree: it keeps a set of the {@code (from, to, date)} identities
 * already seen in the file, the first valid occurrence follows the normal
 * flow, and every later one is a {@code DUPLICATE_IN_FILE} that never reaches
 * the database (RF-20). A row that is invalid does not register its identity,
 * so a later valid line of the same identity still counts.
 *
 * <p>Messages about a row never contain any piece of its cells (docs/security.md).
 */
@Component
public class ExchangeRateCsvImporter implements ReferenceFileImporter {

    /** Data rows per file (the header is not counted). */
    static final int MAX_ROWS = 20_000;

    private static final List<String> HEADER = List.of("date", "from", "to", "rate");
    private static final Pattern ISO_DATE = Pattern.compile("\\d{4}-\\d{2}-\\d{2}");
    /** Bounded digits so a hostile cell cannot make {@code BigDecimal} do huge work. */
    private static final Pattern DECIMAL = Pattern.compile("\\d{1,30}(\\.\\d{1,30})?");

    /** A row that passed every rule. */
    public record ValidRow(int line, CurrencyCode from, CurrencyCode to, LocalDate rateDate,
                           BigDecimal rate) {

        Key key() {
            return new Key(from, to, rateDate);
        }
    }

    /** A row that did not, with a stable code and a message free of cell content. */
    public record RowIssue(int line, String code, String message) {
    }

    /** The identity of a quotation inside one owner's ledger. */
    public record Key(CurrencyCode from, CurrencyCode to, LocalDate rateDate) {
    }

    /**
     * The verdict on a whole file.
     *
     * @param totalRows data rows read
     * @param valid first occurrence of each identity, in file order
     * @param invalid unusable rows, in file order
     * @param duplicatesInFile later occurrences of an identity already in {@code valid}
     */
    public record ParsedFile(int totalRows, List<ValidRow> valid, List<RowIssue> invalid,
                             List<ValidRow> duplicatesInFile) {
    }

    private final Clock clock;

    public ExchangeRateCsvImporter(Clock clock) {
        this.clock = clock;
    }

    @Override
    public String id() {
        return ReferenceFileImporterRegistry.DEFAULT_FORMAT;
    }

    @Override
    public List<SourceRow> parse(InputStream in) throws IOException {
        List<Row> records;
        try {
            records = CsvReader.read(in, MAX_ROWS + 1);
        } catch (CsvFormatException e) {
            throw importInvalid(switch (e.problem()) {
                case NOT_UTF8 -> "O arquivo precisa estar em UTF-8.";
                case MALFORMED -> "O arquivo CSV está malformado (aspas sem fechar ou fora do lugar).";
                case TOO_MANY_RECORDS -> "O arquivo tem mais de %d linhas.".formatted(MAX_ROWS);
            });
        }
        if (records.isEmpty() || !isHeader(records.get(0).fields())) {
            throw importInvalid("O cabeçalho deve ser exatamente: date,from,to,rate.");
        }
        List<SourceRow> rows = new ArrayList<>(records.size() - 1);
        for (Row record : records.subList(1, records.size())) {
            List<String> f = record.fields();
            rows.add(f.size() == HEADER.size()
                    ? new SourceRow(record.lineNumber(), f.get(0), f.get(1), f.get(2), f.get(3))
                    : SourceRow.malformed(record.lineNumber()));
        }
        return rows;
    }

    private static boolean isHeader(List<String> fields) {
        if (fields.size() != HEADER.size()) {
            return false;
        }
        for (int i = 0; i < HEADER.size(); i++) {
            if (!HEADER.get(i).equals(fields.get(i).trim().toLowerCase(Locale.ROOT))) {
                return false;
            }
        }
        return true;
    }

    /**
     * Reads {@code content} with {@code adapter} and judges every row with the
     * same rules, whatever the format.
     *
     * @throws BusinessRuleException {@code EXCHANGE_RATE_IMPORT_INVALID} when
     *     the file as a whole is unusable
     */
    public ParsedFile read(ReferenceFileImporter adapter, byte[] content) {
        List<SourceRow> rows;
        try (InputStream in = new ByteArrayInputStream(content)) {
            rows = adapter.parse(in);
        } catch (IOException e) {
            throw importInvalid("Não foi possível ler o arquivo.");
        }
        if (rows.size() > MAX_ROWS) {
            throw importInvalid("O arquivo tem mais de %d linhas.".formatted(MAX_ROWS));
        }
        LocalDate today = LocalDate.now(clock);
        Set<Key> seen = new HashSet<>();
        List<ValidRow> valid = new ArrayList<>();
        List<RowIssue> invalid = new ArrayList<>();
        List<ValidRow> duplicates = new ArrayList<>();
        for (SourceRow row : rows) {
            ValidRow checked;
            try {
                checked = check(row, today);
            } catch (RowProblem problem) {
                invalid.add(new RowIssue(row.line(), problem.code, problem.getMessage()));
                continue;
            }
            if (seen.add(checked.key())) {
                valid.add(checked);
            } else {
                duplicates.add(checked);
            }
        }
        return new ParsedFile(rows.size(), List.copyOf(valid), List.copyOf(invalid),
                List.copyOf(duplicates));
    }

    private static ValidRow check(SourceRow row, LocalDate today) {
        if (row.isMalformed()) {
            throw new RowProblem("ROW_FIELD_COUNT_INVALID",
                    "A linha não tem as 4 colunas esperadas (date,from,to,rate).");
        }
        LocalDate date = parseDate(row.date());
        CurrencyCode from = parseCurrency(row.from());
        CurrencyCode to = parseCurrency(row.to());
        if (from == to) {
            throw new RowProblem("EXCHANGE_RATE_SAME_CURRENCY",
                    "A moeda de origem e a de destino devem ser diferentes.");
        }
        BigDecimal rate = parseRate(row.rate());
        if (date.isAfter(today)) {
            throw new RowProblem("EXCHANGE_RATE_FUTURE_DATE",
                    "A data da cotação não pode ser posterior a hoje.");
        }
        return new ValidRow(row.line(), from, to, date, rate);
    }

    private static LocalDate parseDate(String cell) {
        String text = cell == null ? "" : cell.trim();
        try {
            if (ISO_DATE.matcher(text).matches()) {
                return LocalDate.parse(text);
            }
        } catch (DateTimeParseException e) {
            // falls through to the same generic problem
        }
        throw new RowProblem("DATE_INVALID", "A data deve estar no formato AAAA-MM-DD.");
    }

    private static CurrencyCode parseCurrency(String cell) {
        try {
            return CurrencyCode.parse(cell);
        } catch (BusinessRuleException e) {
            // CurrencyCode's own message quotes the cell; this one never does.
            throw new RowProblem("CURRENCY_UNSUPPORTED",
                    "Moeda fora do catálogo. Moedas aceitas: %s."
                            .formatted(CurrencyCode.supportedCodes()));
        }
    }

    private static BigDecimal parseRate(String cell) {
        String text = cell == null ? "" : cell.trim();
        if (DECIMAL.matcher(text).matches()) {
            BigDecimal rate = new BigDecimal(text);
            if (ExchangeRateService.isValidRate(rate)) {
                return rate.setScale(ExchangeRateService.RATE_SCALE, RoundingMode.UNNECESSARY);
            }
        }
        throw new RowProblem("EXCHANGE_RATE_INVALID",
                "A taxa deve ser um decimal com ponto, maior que zero, com no máximo %d casas."
                        .formatted(ExchangeRateService.RATE_SCALE));
    }

    private static BusinessRuleException importInvalid(String message) {
        return new BusinessRuleException("EXCHANGE_RATE_IMPORT_INVALID", message);
    }

    /** Control-flow carrier for one unusable row; no stack trace, 20 000 may be thrown. */
    private static final class RowProblem extends RuntimeException {

        private final String code;

        RowProblem(String code, String message) {
            super(message, null, false, false);
            this.code = code;
        }
    }
}
