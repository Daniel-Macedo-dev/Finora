package com.finora.api.common.csv;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.io.Writer;
import java.math.BigDecimal;

/**
 * Writes RFC 4180 CSV (comma separated, {@code \n} between rows, double quotes
 * around any cell that holds a comma, a quote or a line break) with protection
 * against spreadsheet formula injection.
 *
 * <p>The protection depends on what the cell <em>is</em>, which only the caller
 * knows, so there are two methods and no guessing:
 * <ul>
 *   <li>{@link #text(String)}: a text cell whose first character is {@code =},
 *       {@code +}, {@code -}, {@code @}, tab or CR is prefixed with an
 *       apostrophe, so a spreadsheet shows it instead of running it.</li>
 *   <li>{@link #number(BigDecimal)} and {@link #number(long)}: a number is never
 *       prefixed. A leading {@code -} is its sign, and an apostrophe would turn
 *       {@code -12.50} into text and break every sum over the column.</li>
 * </ul>
 *
 * <p>The writer does not format money: a caller that writes an amount hands it
 * over already scaled to the places of its currency.
 *
 * <p>Not thread safe. It writes to the {@link Writer} it was given and never
 * closes it.
 */
public final class CsvWriter {

    private static final char SEPARATOR = ',';
    private static final char QUOTE = '"';
    private static final char LINE_END = '\n';
    private static final char FORMULA_PREFIX = '\'';

    private final Writer out;
    private boolean rowStarted;

    public CsvWriter(Writer out) {
        this.out = out;
    }

    /** A text cell. {@code null} and the empty string both write an empty cell. */
    public CsvWriter text(String value) {
        beginCell();
        if (value == null || value.isEmpty()) {
            return this;
        }
        String cell = isFormulaTrigger(value.charAt(0)) ? FORMULA_PREFIX + value : value;
        write(needsQuotes(cell) ? quoted(cell) : cell);
        return this;
    }

    /** A numeric cell in plain notation, with the scale it already has; never prefixed. */
    public CsvWriter number(BigDecimal value) {
        beginCell();
        if (value != null) {
            write(value.toPlainString());
        }
        return this;
    }

    /** A numeric cell for an integer such as an id or a counter; never prefixed. */
    public CsvWriter number(long value) {
        beginCell();
        write(Long.toString(value));
        return this;
    }

    /** An empty cell. */
    public CsvWriter blank() {
        beginCell();
        return this;
    }

    /** Ends the current row with a line feed. */
    public CsvWriter endRow() {
        write(String.valueOf(LINE_END));
        rowStarted = false;
        return this;
    }

    public void flush() {
        try {
            out.flush();
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    private void beginCell() {
        if (rowStarted) {
            write(String.valueOf(SEPARATOR));
        }
        rowStarted = true;
    }

    private static boolean isFormulaTrigger(char first) {
        return first == '=' || first == '+' || first == '-' || first == '@'
                || first == '\t' || first == '\r';
    }

    private static boolean needsQuotes(String cell) {
        for (int i = 0; i < cell.length(); i++) {
            char c = cell.charAt(i);
            if (c == SEPARATOR || c == QUOTE || c == '\n' || c == '\r') {
                return true;
            }
        }
        return false;
    }

    private static String quoted(String cell) {
        return QUOTE + cell.replace("\"", "\"\"") + QUOTE;
    }

    private void write(String s) {
        try {
            out.write(s);
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }
}
