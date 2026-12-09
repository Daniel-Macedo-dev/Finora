package com.finora.api.exchangerate.importer;

import com.finora.api.common.csv.CsvReader.CsvFormatException;
import com.finora.api.common.error.BusinessRuleException;
import com.finora.api.common.money.CurrencyCode;
import java.io.IOException;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Set;
import java.util.stream.Collectors;

/**
 * What the reference-file adapters share: strict UTF-8, numbered lines, the row
 * limit and the file-level error. Stateless; nothing here keeps a file.
 *
 * <p>Messages never carry a piece of the file's content.
 */
final class ImportFileSupport {

    /** The same limit as the internal CSV: data rows per file, after any expansion. */
    static final int MAX_ROWS = 20_000;

    private static final Set<String> CATALOGUE = Arrays.stream(CurrencyCode.values())
            .map(Enum::name)
            .collect(Collectors.toUnmodifiableSet());

    /** One non-blank physical line and its 1-based number. */
    record Line(int number, String text) {
    }

    private ImportFileSupport() {
    }

    /** True for a code of the app catalogue (BRL USD EUR GBP CAD AUD CHF JPY). */
    static boolean inCatalogue(String code) {
        return CATALOGUE.contains(code);
    }

    static BusinessRuleException invalid(String message) {
        return new BusinessRuleException("EXCHANGE_RATE_IMPORT_INVALID", message);
    }

    static BusinessRuleException tooManyRows() {
        return invalid("O arquivo tem mais de %d linhas.".formatted(MAX_ROWS));
    }

    /** The same sentences as the internal CSV for the problems of the shared reader. */
    static BusinessRuleException fromCsv(CsvFormatException e) {
        return invalid(switch (e.problem()) {
            case NOT_UTF8 -> notUtf8Message();
            case MALFORMED -> "O arquivo CSV está malformado (aspas sem fechar ou fora do lugar).";
            case TOO_MANY_RECORDS -> "O arquivo tem mais de %d linhas.".formatted(MAX_ROWS);
        });
    }

    private static String notUtf8Message() {
        return "O arquivo precisa estar em UTF-8.";
    }

    /** Strict UTF-8 (a leading byte-order mark is dropped); anything else is a file-level error. */
    static String decodeUtf8(InputStream in) throws IOException {
        String text;
        try {
            text = StandardCharsets.UTF_8.newDecoder()
                    .onMalformedInput(CodingErrorAction.REPORT)
                    .onUnmappableCharacter(CodingErrorAction.REPORT)
                    .decode(ByteBuffer.wrap(in.readAllBytes()))
                    .toString();
        } catch (CharacterCodingException e) {
            throw invalid(notUtf8Message());
        }
        return !text.isEmpty() && text.charAt(0) == '﻿' ? text.substring(1) : text;
    }

    /**
     * Splits on CRLF, LF and lone CR. Blank lines are skipped but still counted
     * in the numbering.
     *
     * @throws BusinessRuleException when more than {@code maxLines} non-blank lines exist
     */
    static List<Line> lines(String text, int maxLines) {
        List<Line> lines = new ArrayList<>();
        int n = text.length();
        int start = 0;
        int number = 1;
        int i = 0;
        while (i <= n) {
            if (i == n || text.charAt(i) == '\n' || text.charAt(i) == '\r') {
                String content = text.substring(start, i);
                if (!content.isBlank()) {
                    if (lines.size() >= maxLines) {
                        throw tooManyRows();
                    }
                    lines.add(new Line(number, content));
                }
                if (i < n && text.charAt(i) == '\r' && i + 1 < n && text.charAt(i + 1) == '\n') {
                    i++;
                }
                number++;
                i++;
                start = i;
            } else {
                i++;
            }
        }
        return lines;
    }
}
