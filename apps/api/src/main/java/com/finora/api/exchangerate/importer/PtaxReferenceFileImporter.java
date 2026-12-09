package com.finora.api.exchangerate.importer;

import com.finora.api.exchangerate.ReferenceFileImporter;
import com.finora.api.exchangerate.importer.ImportFileSupport.Line;
import java.io.IOException;
import java.io.InputStream;
import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.springframework.stereotype.Component;

/**
 * The daily closing file of the Banco Central do Brasil (format {@code ptax}).
 *
 * <p>Published at {@code https://www4.bcb.gov.br/Download/fechamento/AAAAMMDD.csv}
 * (see {@code docs/exchange-rate-importers.md}). No header line, {@code ;}
 * separator, decimal comma, date {@code DD/MM/AAAA}, eight columns:
 * {@code Data;Código da moeda;Tipo;Moeda (ISO);Taxa compra;Taxa venda;Paridade compra;Paridade venda}.
 *
 * <p>A line becomes {@code (date, <ISO>, BRL, rate)} where the rate is the exact
 * midpoint of buy and sell, both in reais per unit of the currency. The parity
 * columns are not read. Lines of currencies outside the app catalogue (the file
 * lists about 35) are skipped, which is not an error. A line with another number
 * of columns is {@code malformed}; an unusable date or number is left blank so the
 * shared reader reports {@code DATE_INVALID} or {@code EXCHANGE_RATE_INVALID}
 * without echoing the cell.
 *
 * <p>Stateless, so one instance serves every request.
 */
@Component
public class PtaxReferenceFileImporter implements ReferenceFileImporter {

    public static final String ID = "ptax";

    private static final int COLUMNS = 8;
    private static final int COLUMN_DATE = 0;
    private static final int COLUMN_ISO = 3;
    private static final int COLUMN_BUY = 4;
    private static final int COLUMN_SELL = 5;

    private static final String QUOTE_CURRENCY = "BRL";
    private static final BigDecimal HALF = new BigDecimal("0.5");
    private static final Pattern BR_DATE = Pattern.compile("(\\d{2})/(\\d{2})/(\\d{4})");
    /** Bounded digits so a hostile cell cannot make {@code BigDecimal} do huge work. */
    private static final Pattern BR_DECIMAL = Pattern.compile("\\d{1,30}(,\\d{1,30})?");

    @Override
    public String id() {
        return ID;
    }

    @Override
    public List<SourceRow> parse(InputStream in) throws IOException {
        List<Line> lines = ImportFileSupport.lines(
                ImportFileSupport.decodeUtf8(in), ImportFileSupport.MAX_ROWS);
        if (lines.isEmpty()) {
            throw ImportFileSupport.invalid("O arquivo está vazio.");
        }
        // The published file has no header: a first line that does not start with a date
        // is another file (a header copied in, the internal CSV), not N malformed rows.
        if (!BR_DATE.matcher(lines.get(0).text().split(";", -1)[0].trim()).matches()) {
            throw ImportFileSupport.invalid(
                    "O arquivo não parece ser o fechamento do BCB: a primeira linha deve "
                            + "começar com uma data DD/MM/AAAA (o arquivo não tem cabeçalho).");
        }
        List<SourceRow> rows = new ArrayList<>(lines.size());
        for (Line line : lines) {
            String[] cells = line.text().split(";", -1);
            if (cells.length != COLUMNS) {
                rows.add(SourceRow.malformed(line.number()));
                continue;
            }
            String currency = cells[COLUMN_ISO].trim().toUpperCase(Locale.ROOT);
            if (!ImportFileSupport.inCatalogue(currency) || QUOTE_CURRENCY.equals(currency)) {
                continue;
            }
            rows.add(new SourceRow(line.number(), isoDate(cells[COLUMN_DATE]), currency,
                    QUOTE_CURRENCY, midpoint(cells[COLUMN_BUY], cells[COLUMN_SELL])));
        }
        return rows;
    }

    /** {@code DD/MM/AAAA} to {@code AAAA-MM-DD}; blank when the cell is not that shape. */
    private static String isoDate(String cell) {
        Matcher m = BR_DATE.matcher(cell.trim());
        return m.matches() ? m.group(3) + "-" + m.group(2) + "-" + m.group(1) : "";
    }

    /**
     * Exact (buy + sell) / 2 as a plain string; blank when either leg is not a
     * positive decimal, so a zero or negative leg is never averaged with the other.
     */
    private static String midpoint(String buy, String sell) {
        BigDecimal low = positiveDecimal(buy);
        BigDecimal high = positiveDecimal(sell);
        if (low == null || high == null) {
            return "";
        }
        return low.add(high).multiply(HALF).stripTrailingZeros().toPlainString();
    }

    /** The cell as a number, or {@code null} when it is not an unsigned decimal above zero. */
    private static BigDecimal positiveDecimal(String cell) {
        String text = cell.trim();
        if (!BR_DECIMAL.matcher(text).matches()) {
            return null;
        }
        BigDecimal value = new BigDecimal(text.replace(',', '.'));
        return value.signum() > 0 ? value : null;
    }
}
