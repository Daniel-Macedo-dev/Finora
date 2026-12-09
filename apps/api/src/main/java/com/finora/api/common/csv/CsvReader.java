package com.finora.api.common.csv;

import java.io.IOException;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

/**
 * Small RFC-4180-style CSV reader: comma separator, double-quote quoting with
 * {@code ""} as the escaped quote, quoted cells may hold commas and line breaks,
 * CRLF, LF and lone CR end a record. The input must be strict UTF-8 (a leading
 * byte-order mark is tolerated and dropped).
 *
 * <p>Blank lines are skipped but still counted, so {@link Row#lineNumber()}
 * is the physical line a record starts on. The reader never echoes cell
 * content in its errors: a {@link CsvFormatException} carries only a
 * {@link Problem}. The caller bounds the input size before calling.
 */
public final class CsvReader {

    /** What went wrong, without any piece of the file's content. */
    public enum Problem {
        NOT_UTF8,
        MALFORMED,
        TOO_MANY_RECORDS
    }

    public static final class CsvFormatException extends RuntimeException {

        private final Problem problem;

        public CsvFormatException(Problem problem) {
            super(problem.name());
            this.problem = problem;
        }

        public Problem problem() {
            return problem;
        }
    }

    /** One record and the physical line (1-based) it starts on. */
    public record Row(int lineNumber, List<String> fields) {
    }

    private CsvReader() {
    }

    /**
     * Reads every record.
     *
     * @param maxRecords the most records accepted; one more throws
     *     {@link Problem#TOO_MANY_RECORDS} instead of buffering the whole file
     */
    public static List<Row> read(InputStream in, int maxRecords) throws IOException {
        return new Parser(decode(in.readAllBytes()), maxRecords).parse();
    }

    private static String decode(byte[] bytes) {
        String text;
        try {
            text = StandardCharsets.UTF_8.newDecoder()
                    .onMalformedInput(CodingErrorAction.REPORT)
                    .onUnmappableCharacter(CodingErrorAction.REPORT)
                    .decode(ByteBuffer.wrap(bytes))
                    .toString();
        } catch (CharacterCodingException e) {
            throw new CsvFormatException(Problem.NOT_UTF8);
        }
        return !text.isEmpty() && text.charAt(0) == '﻿' ? text.substring(1) : text;
    }

    private static final class Parser {

        private final String text;
        private final int maxRecords;
        private final List<Row> rows = new ArrayList<>();
        private List<String> fields = new ArrayList<>();
        private final StringBuilder cell = new StringBuilder();
        private boolean quoted;
        private boolean recordHadQuotes;
        private int line = 1;
        private int recordLine = 1;

        Parser(String text, int maxRecords) {
            this.text = text;
            this.maxRecords = maxRecords;
        }

        List<Row> parse() {
            int n = text.length();
            int i = 0;
            while (i < n) {
                char c = text.charAt(i);
                if (c == '"') {
                    i = quote(i);
                } else if (c == ',') {
                    endCell();
                    i++;
                } else if (c == '\r' || c == '\n') {
                    if (c == '\r' && i + 1 < n && text.charAt(i + 1) == '\n') {
                        i++;
                    }
                    endRecord();
                    line++;
                    recordLine = line;
                    i++;
                } else {
                    if (quoted) {
                        throw new CsvFormatException(Problem.MALFORMED);
                    }
                    cell.append(c);
                    i++;
                }
            }
            if (cell.length() > 0 || quoted || !fields.isEmpty()) {
                endRecord();
            }
            return rows;
        }

        /** Handles a quote at {@code i}; returns the index after the quoted cell. */
        private int quote(int i) {
            if (quoted || cell.length() > 0) {
                throw new CsvFormatException(Problem.MALFORMED);
            }
            quoted = true;
            int n = text.length();
            int j = i + 1;
            while (j < n) {
                char c = text.charAt(j);
                if (c == '"') {
                    if (j + 1 < n && text.charAt(j + 1) == '"') {
                        cell.append('"');
                        j += 2;
                        continue;
                    }
                    return j + 1;
                }
                if (c == '\n') {
                    line++;
                }
                cell.append(c);
                j++;
            }
            throw new CsvFormatException(Problem.MALFORMED);
        }

        private void endCell() {
            fields.add(cell.toString());
            cell.setLength(0);
            recordHadQuotes |= quoted;
            quoted = false;
        }

        private void endRecord() {
            endCell();
            // An empty line is skipped; an explicitly quoted empty cell ("") is a record.
            boolean blank = fields.size() == 1 && fields.get(0).isEmpty() && !recordHadQuotes;
            if (!blank) {
                if (rows.size() >= maxRecords) {
                    throw new CsvFormatException(Problem.TOO_MANY_RECORDS);
                }
                rows.add(new Row(recordLine, fields));
            }
            fields = new ArrayList<>();
            recordHadQuotes = false;
        }
    }
}
