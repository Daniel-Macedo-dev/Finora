package com.finora.api.exchangerate.importer;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.tuple;

import com.finora.api.common.error.BusinessRuleException;
import com.finora.api.common.money.CurrencyCode;
import com.finora.api.exchangerate.ExchangeRateCsvImporter;
import com.finora.api.exchangerate.ExchangeRateCsvImporter.ParsedFile;
import com.finora.api.exchangerate.ExchangeRateCsvImporter.RowIssue;
import com.finora.api.exchangerate.ExchangeRateCsvImporter.ValidRow;
import com.finora.api.exchangerate.ReferenceFileImporter;
import com.finora.api.exchangerate.ReferenceFileImporter.SourceRow;
import com.finora.api.exchangerate.ReferenceFileImporterRegistry;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.List;
import java.util.stream.Collectors;
import java.util.stream.IntStream;
import org.junit.jupiter.api.Test;

/**
 * The BCB daily closing file read through the shared validation. Synthetic
 * quotations only; every date is relative to the fixed clock, never the calendar.
 */
class PtaxReferenceFileImporterTest {

    private static final Clock CLOCK =
            Clock.fixed(Instant.parse("2026-12-09T12:00:00Z"), ZoneOffset.UTC);
    private static final LocalDate TODAY = LocalDate.now(CLOCK);
    private static final DateTimeFormatter BR_DATE = DateTimeFormatter.ofPattern("dd/MM/uuuu");

    private final PtaxReferenceFileImporter adapter = new PtaxReferenceFileImporter();
    private final ExchangeRateCsvImporter shared = new ExchangeRateCsvImporter(CLOCK);

    private static LocalDate day(int daysAgo) {
        return TODAY.minusDays(daysAgo);
    }

    private static String line(LocalDate date, String iso, String buy, String sell) {
        return line(date.format(BR_DATE), iso, buy, sell);
    }

    private static String line(String date, String iso, String buy, String sell) {
        return "%s;220;A;%s;%s;%s;1,0000;1,0000".formatted(date, iso, buy, sell);
    }

    private static byte[] bytes(String... lines) {
        return (String.join("\n", lines) + "\n").getBytes(StandardCharsets.UTF_8);
    }

    private ParsedFile read(String... lines) {
        return shared.read(adapter, bytes(lines));
    }

    private static RowIssue onlyIssue(ParsedFile parsed) {
        assertThat(parsed.invalid()).hasSize(1);
        return parsed.invalid().get(0);
    }

    @Test
    void importsEveryCatalogueCurrencyAtTheMidpointOfBuyAndSell() {
        ParsedFile parsed = read(
                line(day(1), "USD", "4,8506", "4,8512"),
                line(day(1), "EUR", "5,3000", "5,3100"),
                line(day(1), "JPY", "0,0330", "0,0332"));

        assertThat(parsed.totalRows()).isEqualTo(3);
        assertThat(parsed.invalid()).isEmpty();
        assertThat(parsed.duplicatesInFile()).isEmpty();
        assertThat(parsed.valid())
                .extracting(ValidRow::line, ValidRow::from, ValidRow::to, ValidRow::rateDate)
                .containsExactly(
                        tuple(1, CurrencyCode.USD, CurrencyCode.BRL, day(1)),
                        tuple(2, CurrencyCode.EUR, CurrencyCode.BRL, day(1)),
                        tuple(3, CurrencyCode.JPY, CurrencyCode.BRL, day(1)));
        assertThat(parsed.valid().get(0).rate()).isEqualByComparingTo("4.8509");
        assertThat(parsed.valid().get(1).rate()).isEqualByComparingTo("5.3050");
        assertThat(parsed.valid().get(2).rate()).isEqualByComparingTo("0.0331");
    }

    @Test
    void theMidpointIsExactArithmeticNotADouble() {
        ParsedFile parsed = read(line(day(1), "USD", "4,8506", "4,8507"));

        assertThat(parsed.valid()).hasSize(1);
        assertThat(parsed.valid().get(0).rate()).isEqualTo(new BigDecimal("4.8506500000"));
    }

    @Test
    void thePublishedEightDecimalBuyAndSellGiveTheExactMidpoint() {
        ParsedFile parsed = read(
                day(1).format(BR_DATE)
                        + ";220;A;USD;5,43210001;5,43290000;1,00000000;1,00000000");

        assertThat(parsed.invalid()).isEmpty();
        assertThat(parsed.valid()).hasSize(1);
        // (5.43210001 + 5.43290000) / 2 = 5.432500005: nine decimals, kept whole.
        assertThat(parsed.valid().get(0).rate()).isEqualTo(new BigDecimal("5.4325000050"));
    }

    @Test
    void aNonPositiveBuyOrSellIsAnInvalidRateInEveryOrderNeverTheOtherLegHalved() {
        ParsedFile parsed = read(
                line(day(1), "USD", "0,0000", "5,0000"),
                line(day(1), "EUR", "5,0000", "0,0000"),
                line(day(1), "GBP", "0,0000", "0,0000"),
                line(day(1), "CAD", "-5,0000", "5,0000"),
                line(day(1), "AUD", "5,0000", "-3,0000"),
                line(day(1), "CHF", "-5,0000", "-3,0000"));

        assertThat(parsed.valid()).isEmpty();
        assertThat(parsed.duplicatesInFile()).isEmpty();
        assertThat(parsed.invalid()).extracting(RowIssue::line, RowIssue::code)
                .containsExactly(
                        tuple(1, "EXCHANGE_RATE_INVALID"),
                        tuple(2, "EXCHANGE_RATE_INVALID"),
                        tuple(3, "EXCHANGE_RATE_INVALID"),
                        tuple(4, "EXCHANGE_RATE_INVALID"),
                        tuple(5, "EXCHANGE_RATE_INVALID"),
                        tuple(6, "EXCHANGE_RATE_INVALID"));
        assertThat(parsed.invalid()).extracting(RowIssue::message)
                .noneMatch(m -> m.contains("5,0000") || m.contains("-"));
    }

    @Test
    void aFirstLineThatIsAHeaderInsteadOfADateIsAFileLevelError() {
        byte[] withHeader = bytes(
                "Data;Código da moeda;Tipo;Moeda (ISO);Taxa compra;Taxa venda;"
                        + "Paridade compra;Paridade venda",
                line(day(1), "USD", "4,8506", "4,8512"));
        byte[] shortHeader = bytes(
                "Data;Cod;Tipo;ISO;Compra;Venda;Pc;Pv",
                line(day(1), "USD", "4,8506", "4,8512"));

        assertThatThrownBy(() -> shared.read(adapter, withHeader))
                .isInstanceOfSatisfying(BusinessRuleException.class, e -> {
                    assertThat(e.getCode()).isEqualTo("EXCHANGE_RATE_IMPORT_INVALID");
                    assertThat(e.getMessage()).doesNotContain("Taxa").doesNotContain("Data;");
                });
        assertThatThrownBy(() -> shared.read(adapter, shortHeader))
                .isInstanceOfSatisfying(BusinessRuleException.class,
                        e -> assertThat(e.getCode()).isEqualTo("EXCHANGE_RATE_IMPORT_INVALID"));
        // The internal CSV sent as ptax is refused as a file, not as N malformed rows.
        assertThatThrownBy(() -> shared.read(adapter, bytes("date,from,to,rate", "x,y,z,1")))
                .isInstanceOfSatisfying(BusinessRuleException.class,
                        e -> assertThat(e.getCode()).isEqualTo("EXCHANGE_RATE_IMPORT_INVALID"));
    }

    @Test
    void linesThatStartWithADateButLackTheEightColumnsStayMalformedRowsNotAFileError() {
        ParsedFile parsed = read(
                day(2).format(BR_DATE) + ";USD;BRL;5",
                day(1).format(BR_DATE) + ";EUR;BRL;6");

        assertThat(parsed.valid()).isEmpty();
        assertThat(parsed.invalid()).extracting(RowIssue::line, RowIssue::code)
                .containsExactly(
                        tuple(1, "ROW_FIELD_COUNT_INVALID"),
                        tuple(2, "ROW_FIELD_COUNT_INVALID"));
    }

    @Test
    void aByteOrderMarkAndBlankLinesBeforeTheFirstDateAreNotAHeader() {
        String text = "﻿\n\n" + line(day(1), "USD", "4,8506", "4,8512") + "\n";

        ParsedFile parsed = shared.read(adapter, text.getBytes(StandardCharsets.UTF_8));

        assertThat(parsed.invalid()).isEmpty();
        assertThat(parsed.valid()).extracting(ValidRow::line).containsExactly(3);
    }

    @Test
    void aMidpointNeedingMoreThanTenDecimalsIsAnInvalidRowNotARoundedOne() {
        ParsedFile parsed = read(line(day(1), "USD", "1,0000000001", "1,0000000000"));

        assertThat(parsed.valid()).isEmpty();
        assertThat(onlyIssue(parsed).code()).isEqualTo("EXCHANGE_RATE_INVALID");
    }

    @Test
    void currenciesOutsideTheCatalogueAreSkippedAndAreNotErrors() {
        ParsedFile parsed = read(
                line(day(1), "ARS", "0,0059", "0,0061"),
                line(day(1), "CNY", "0,6800", "0,6900"),
                line(day(1), "GBP", "6,1000", "6,1200"),
                line(day(1), "ZAR", "0,2600", "0,2700"));

        assertThat(parsed.totalRows()).isEqualTo(1);
        assertThat(parsed.invalid()).isEmpty();
        assertThat(parsed.valid()).extracting(ValidRow::from).containsExactly(CurrencyCode.GBP);
        assertThat(parsed.valid().get(0).line()).isEqualTo(3);
    }

    @Test
    void aFileWithOnlyForeignCurrenciesYieldsNothingToImportWithoutFailing() {
        ParsedFile parsed = read(line(day(1), "ARS", "0,0059", "0,0061"));

        assertThat(parsed.totalRows()).isZero();
        assertThat(parsed.valid()).isEmpty();
        assertThat(parsed.invalid()).isEmpty();
    }

    @Test
    void aLineWithTheWrongNumberOfColumnsIsRowFieldCountInvalidWithItsLineNumber() {
        ParsedFile parsed = read(
                line(day(1), "USD", "4,8506", "4,8512"),
                day(1).format(BR_DATE) + ";220;A;EUR;5,3000",
                line(day(1), "GBP", "6,1000", "6,1200") + ";extra");

        assertThat(parsed.valid()).hasSize(1);
        assertThat(parsed.invalid()).extracting(RowIssue::line, RowIssue::code)
                .containsExactly(
                        tuple(2, "ROW_FIELD_COUNT_INVALID"),
                        tuple(3, "ROW_FIELD_COUNT_INVALID"));
    }

    @Test
    void anUnusableDateIsDateInvalidAndTheMessageDoesNotEchoTheCell() {
        ParsedFile parsed = read(
                line("31/02/2026", "USD", "4,8506", "4,8512"),
                line("2026-12-01", "EUR", "5,3000", "5,3100"),
                line("QX/12/2026", "GBP", "6,1000", "6,1200"));

        assertThat(parsed.valid()).isEmpty();
        assertThat(parsed.invalid()).extracting(RowIssue::line, RowIssue::code)
                .containsExactly(
                        tuple(1, "DATE_INVALID"),
                        tuple(2, "DATE_INVALID"),
                        tuple(3, "DATE_INVALID"));
        assertThat(parsed.invalid()).extracting(RowIssue::message)
                .noneMatch(m -> m.contains("31/02") || m.contains("QX") || m.contains("2026"));
    }

    @Test
    void anUnusableRateIsExchangeRateInvalidAndTheMessageDoesNotEchoTheCell() {
        ParsedFile parsed = read(
                line(day(1), "USD", "x7q9", "4,8512"),
                line(day(1), "EUR", "5.3000", "5.3100"),
                line(day(1), "GBP", "1.234,50", "1.234,60"),
                line(day(1), "CAD", "", "3,9000"),
                line(day(1), "CHF", "0,0000", "0,0000"));

        assertThat(parsed.valid()).isEmpty();
        assertThat(parsed.invalid()).extracting(RowIssue::code)
                .containsOnly("EXCHANGE_RATE_INVALID").hasSize(5);
        assertThat(parsed.invalid()).extracting(RowIssue::message)
                .noneMatch(m -> m.contains("x7q9") || m.contains("5.3") || m.contains("1.234"));
    }

    @Test
    void aSecondQuotationOfTheSameCurrencyAndDayIsADuplicateInTheFile() {
        ParsedFile parsed = read(
                line(day(1), "USD", "4,8506", "4,8512"),
                line(day(1), "USD", "4,9000", "4,9100"));

        assertThat(parsed.valid()).hasSize(1);
        assertThat(parsed.valid().get(0).rate()).isEqualByComparingTo("4.8509");
        assertThat(parsed.duplicatesInFile()).hasSize(1);
        assertThat(parsed.duplicatesInFile().get(0).line()).isEqualTo(2);
    }

    @Test
    void aDateAfterTheClockIsRejectedAndTodayIsAccepted() {
        ParsedFile parsed = read(
                line(TODAY, "USD", "4,8506", "4,8512"),
                line(TODAY.plusDays(1), "EUR", "5,3000", "5,3100"));

        assertThat(parsed.valid()).extracting(ValidRow::from).containsExactly(CurrencyCode.USD);
        assertThat(onlyIssue(parsed).code()).isEqualTo("EXCHANGE_RATE_FUTURE_DATE");
        assertThat(onlyIssue(parsed).line()).isEqualTo(2);
    }

    @Test
    void blankLinesCrlfAndAByteOrderMarkAreToleratedAndLineNumbersStayPhysical() {
        String text = "﻿" + line(day(2), "USD", "4,8506", "4,8512") + "\r\n"
                + "\r\n"
                + "   \r\n"
                + line(day(1), "EUR", "5,3000", "5,3100") + "\r\n";

        ParsedFile parsed = shared.read(adapter, text.getBytes(StandardCharsets.UTF_8));

        assertThat(parsed.invalid()).isEmpty();
        assertThat(parsed.valid()).extracting(ValidRow::line).containsExactly(1, 4);
    }

    @Test
    void aLatin1FileIsRejectedAsNotUtf8() {
        byte[] latin1 = (line(day(1), "USD", "4,8506", "4,8512") + "\nCotação\n")
                .getBytes(StandardCharsets.ISO_8859_1);

        assertThatThrownBy(() -> shared.read(adapter, latin1))
                .isInstanceOfSatisfying(BusinessRuleException.class, e -> {
                    assertThat(e.getCode()).isEqualTo("EXCHANGE_RATE_IMPORT_INVALID");
                    assertThat(e.getMessage()).isEqualTo("O arquivo precisa estar em UTF-8.");
                });
    }

    @Test
    void anEmptyFileOrOneWithOnlyBlankLinesIsAFileLevelError() {
        assertThatThrownBy(() -> shared.read(adapter, new byte[0]))
                .isInstanceOfSatisfying(BusinessRuleException.class,
                        e -> assertThat(e.getCode()).isEqualTo("EXCHANGE_RATE_IMPORT_INVALID"));
        assertThatThrownBy(() -> shared.read(adapter, "\n\n  \n".getBytes(StandardCharsets.UTF_8)))
                .isInstanceOfSatisfying(BusinessRuleException.class,
                        e -> assertThat(e.getCode()).isEqualTo("EXCHANGE_RATE_IMPORT_INVALID"));
    }

    @Test
    void moreThanTwentyThousandLinesIsAFileLevelErrorAndExactlyTwentyThousandIsNot() {
        String one = line(day(1), "USD", "4,8506", "4,8512");
        String atLimit = IntStream.range(0, 20_000).mapToObj(i -> one)
                .collect(Collectors.joining("\n"));

        assertThat(shared.read(adapter, atLimit.getBytes(StandardCharsets.UTF_8)).totalRows())
                .isEqualTo(20_000);
        assertThatThrownBy(() -> shared.read(adapter,
                (atLimit + "\n" + one).getBytes(StandardCharsets.UTF_8)))
                .isInstanceOfSatisfying(BusinessRuleException.class, e -> {
                    assertThat(e.getCode()).isEqualTo("EXCHANGE_RATE_IMPORT_INVALID");
                    assertThat(e.getMessage()).doesNotContain("USD");
                });
    }

    @Test
    void theRegistryResolvesPtaxEcbAndStillInternal() {
        ReferenceFileImporter ecb = new EcbReferenceFileImporter();
        ReferenceFileImporterRegistry registry =
                new ReferenceFileImporterRegistry(List.of(shared, adapter, ecb));

        assertThat(adapter.id()).isEqualTo("ptax");
        assertThat(registry.get("ptax")).isSameAs(adapter);
        assertThat(registry.get("ecb")).isSameAs(ecb);
        assertThat(registry.get("internal")).isSameAs(shared);
    }

    @Test
    void theSameInstanceGivesTheSameRowsWhenCalledFromManyThreads() throws IOException {
        byte[] content = bytes(
                line(day(1), "USD", "4,8506", "4,8512"),
                line(day(1), "EUR", "5,3000", "5,3100"));
        List<SourceRow> expected = adapter.parse(new ByteArrayInputStream(content));

        boolean allEqual = IntStream.range(0, 64).parallel().mapToObj(i -> {
            try {
                return adapter.parse(new ByteArrayInputStream(content));
            } catch (IOException e) {
                throw new IllegalStateException(e);
            }
        }).allMatch(expected::equals);

        assertThat(allEqual).isTrue();
        assertThat(expected).hasSize(2);
    }
}
