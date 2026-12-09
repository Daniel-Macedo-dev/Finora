package com.finora.api.exchangerate;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.finora.api.common.csv.CsvReader;
import com.finora.api.common.csv.CsvReader.CsvFormatException;
import com.finora.api.common.csv.CsvReader.Problem;
import com.finora.api.common.csv.CsvReader.Row;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.List;
import org.junit.jupiter.api.Test;

/** The small RFC-4180-ish reader the importers share: quoting, BOM, strict UTF-8, line numbers. */
class ExchangeRateCsvReaderTest {

    private static List<Row> read(String text, int max) throws IOException {
        return CsvReader.read(
                new ByteArrayInputStream(text.getBytes(StandardCharsets.UTF_8)), max);
    }

    private static List<Row> readBytes(byte[] bytes, int max) throws IOException {
        return CsvReader.read(new ByteArrayInputStream(bytes), max);
    }

    @Test
    void readsRowsWithTheirPhysicalLineNumbers() throws IOException {
        List<Row> rows = read("a,b,c\n1,2,3\n4,5,6\n", 10);

        assertThat(rows).extracting(Row::lineNumber).containsExactly(1, 2, 3);
        assertThat(rows.get(1).fields()).containsExactly("1", "2", "3");
    }

    @Test
    void acceptsCrlfAndLoneCrLineEndingsAndMissingFinalNewline() throws IOException {
        assertThat(read("a,b\r\n1,2\r\n3,4", 10)).hasSize(3);
        assertThat(read("a,b\r1,2\r3,4", 10)).hasSize(3);
    }

    @Test
    void blankLinesAreSkippedButStillCounted() throws IOException {
        List<Row> rows = read("a,b\n\n\n1,2\n", 10);

        assertThat(rows).extracting(Row::lineNumber).containsExactly(1, 4);
    }

    @Test
    void quotedFieldsKeepCommasEscapedQuotesAndNewlines() throws IOException {
        List<Row> rows = read("\"x,y\",\"say \"\"hi\"\"\",\"line1\nline2\"\nz,,\n", 10);

        assertThat(rows.get(0).fields()).containsExactly("x,y", "say \"hi\"", "line1\nline2");
        // The record after a multi-line quoted cell reports the line it really starts on.
        assertThat(rows.get(1).lineNumber()).isEqualTo(3);
        assertThat(rows.get(1).fields()).containsExactly("z", "", "");
    }

    @Test
    void emptyQuotedFieldIsARecordNotABlankLine() throws IOException {
        List<Row> rows = read("\"\"\n", 10);

        assertThat(rows).hasSize(1);
        assertThat(rows.get(0).fields()).containsExactly("");
    }

    @Test
    void byteOrderMarkIsTolerated() throws IOException {
        List<Row> rows = read("﻿date,from\n", 10);

        assertThat(rows.get(0).fields()).containsExactly("date", "from");
    }

    @Test
    void invalidUtf8IsRejectedStrictly() {
        byte[] latin1 = "date,from\n2026-01-01,Réal\n".getBytes(StandardCharsets.ISO_8859_1);

        assertThatThrownBy(() -> readBytes(latin1, 10))
                .isInstanceOfSatisfying(CsvFormatException.class,
                        e -> assertThat(e.problem()).isEqualTo(Problem.NOT_UTF8));
    }

    @Test
    void unterminatedQuoteIsMalformed() {
        assertThatThrownBy(() -> read("a,\"open\n1,2\n", 10))
                .isInstanceOfSatisfying(CsvFormatException.class,
                        e -> assertThat(e.problem()).isEqualTo(Problem.MALFORMED));
    }

    @Test
    void quoteInTheMiddleOfAnUnquotedFieldIsMalformed() {
        assertThatThrownBy(() -> read("ab\"c,d\n", 10))
                .isInstanceOfSatisfying(CsvFormatException.class,
                        e -> assertThat(e.problem()).isEqualTo(Problem.MALFORMED));
    }

    @Test
    void textAfterAClosingQuoteIsMalformed() {
        assertThatThrownBy(() -> read("\"ab\"c,d\n", 10))
                .isInstanceOfSatisfying(CsvFormatException.class,
                        e -> assertThat(e.problem()).isEqualTo(Problem.MALFORMED));
    }

    @Test
    void moreRecordsThanTheLimitStopsTheRead() {
        assertThatThrownBy(() -> read("a\nb\nc\n", 2))
                .isInstanceOfSatisfying(CsvFormatException.class,
                        e -> assertThat(e.problem()).isEqualTo(Problem.TOO_MANY_RECORDS));
    }

    @Test
    void exactlyTheLimitIsAccepted() throws IOException {
        assertThat(read("a\nb\n", 2)).hasSize(2);
    }

    @Test
    void emptyInputHasNoRecords() throws IOException {
        assertThat(read("", 10)).isEmpty();
    }
}
