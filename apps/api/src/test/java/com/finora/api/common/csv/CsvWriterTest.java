package com.finora.api.common.csv;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.StringWriter;
import java.math.BigDecimal;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;

/**
 * RF-16: a TEXT cell whose first character could start a spreadsheet formula
 * leaves prefixed by an apostrophe; a NUMBER cell never does, because there the
 * minus sign is a sign and not a formula trigger.
 */
class CsvWriterTest {

    private final StringWriter out = new StringWriter();
    private final CsvWriter csv = new CsvWriter(out);

    static Stream<Arguments> formulaTriggers() {
        return Stream.of(
                Arguments.of("=SUM(A1:A9)", "'=SUM(A1:A9)"),
                Arguments.of("+55 11 99999-0000", "'+55 11 99999-0000"),
                Arguments.of("-2+3", "'-2+3"),
                Arguments.of("@cmd", "'@cmd"),
                Arguments.of("\tcmd", "'\tcmd"),
                // CR also forces RFC 4180 quoting, on top of the prefix.
                Arguments.of("\rcmd", "\"'\rcmd\""));
    }

    @ParameterizedTest
    @MethodSource("formulaTriggers")
    void textCellStartingWithAFormulaTriggerIsPrefixedWithAnApostrophe(String raw, String expected) {
        csv.text(raw).endRow();

        assertThat(out.toString()).isEqualTo(expected + "\n");
    }

    @Test
    void negativeBigDecimalNumberIsNeverPrefixed() {
        csv.number(new BigDecimal("-12.50")).endRow();

        assertThat(out.toString()).isEqualTo("-12.50\n");
    }

    @Test
    void negativeLongNumberIsNeverPrefixed() {
        csv.number(-7L).endRow();

        assertThat(out.toString()).isEqualTo("-7\n");
    }

    @Test
    void numberIsWrittenInPlainNotationWithItsOwnScale() {
        csv.number(new BigDecimal("1E+3")).number(new BigDecimal("0.0000010000")).endRow();

        assertThat(out.toString()).isEqualTo("1000,0.0000010000\n");
    }

    @Test
    void plainTextIsNotPrefixedEvenWithTriggerCharactersInside() {
        csv.text("Mercado").text("ab-cd=e+f@g").endRow();

        assertThat(out.toString()).isEqualTo("Mercado,ab-cd=e+f@g\n");
    }

    @Test
    void textCellsWithSeparatorsQuotesOrLineBreaksAreQuotedPerRfc4180() {
        csv.text("a,b").text("say \"hi\"").text("two\nlines").endRow();

        assertThat(out.toString()).isEqualTo("\"a,b\",\"say \"\"hi\"\"\",\"two\nlines\"\n");
    }

    @Test
    void prefixIsAppliedBeforeQuoting() {
        csv.text("=1,2").endRow();

        assertThat(out.toString()).isEqualTo("\"'=1,2\"\n");
    }

    @Test
    void nullAndEmptyCellsAreEmptyAndRowsAreSeparatedByLineFeed() {
        csv.text("id").text(null).text("").endRow();
        csv.number(1L).blank().text("x").endRow();

        assertThat(out.toString()).isEqualTo("id,,\n1,,x\n");
    }

    @Test
    void aSingleDashIsStillATextTrigger() {
        csv.text("-").endRow();

        assertThat(out.toString()).isEqualTo("'-\n");
    }
}
