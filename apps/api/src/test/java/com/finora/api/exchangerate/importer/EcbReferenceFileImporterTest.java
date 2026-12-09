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
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.List;
import java.util.stream.Collectors;
import java.util.stream.IntStream;
import org.junit.jupiter.api.Test;

/**
 * The ECB euro reference-rates history read through the shared validation.
 * Synthetic quotations only; every date is relative to the fixed clock.
 */
class EcbReferenceFileImporterTest {

    private static final Clock CLOCK =
            Clock.fixed(Instant.parse("2026-12-09T12:00:00Z"), ZoneOffset.UTC);
    private static final LocalDate TODAY = LocalDate.now(CLOCK);

    /** Catalogue columns here: USD JPY GBP CHF BRL. BGN and ZAR are not in it. */
    private static final String HEADER = "Date,USD,JPY,BGN,GBP,CHF,BRL,ZAR,";

    private final EcbReferenceFileImporter adapter = new EcbReferenceFileImporter();
    private final ExchangeRateCsvImporter shared = new ExchangeRateCsvImporter(CLOCK);

    private static LocalDate day(int daysAgo) {
        return TODAY.minusDays(daysAgo);
    }

    /** A date row in the published shape: seven cells and the trailing comma. */
    private static String row(Object date, String usd, String jpy, String bgn, String gbp,
                              String chf, String brl, String zar) {
        return String.join(",", date.toString(), usd, jpy, bgn, gbp, chf, brl, zar) + ",";
    }

    private static String fullRow(LocalDate date) {
        return row(date, "1.0900", "160.50", "1.9558", "0.8600", "0.9300", "5.3000", "19.8000");
    }

    private static byte[] file(String header, String... rows) {
        return (header + "\n" + String.join("\n", rows) + "\n").getBytes(StandardCharsets.UTF_8);
    }

    private ParsedFile read(String... rows) {
        return shared.read(adapter, file(HEADER, rows));
    }

    private static String describe(ValidRow v) {
        return "%d:%s>%s@%s=%s".formatted(v.line(), v.from(), v.to(), v.rateDate(),
                v.rate().stripTrailingZeros().toPlainString());
    }

    private void assertFileRefused(byte[] content) {
        assertThatThrownBy(() -> shared.read(adapter, content))
                .isInstanceOfSatisfying(BusinessRuleException.class,
                        e -> assertThat(e.getCode()).isEqualTo("EXCHANGE_RATE_IMPORT_INVALID"));
    }

    @Test
    void importsEveryPublishedCatalogueCellWithTheEuroAsTheBase() {
        ParsedFile parsed = read(
                fullRow(day(1)),
                row(day(2), "1.0800", "159.00", "1.9558", "N/A", "0.9200", "5.2000", "19.5000"));

        assertThat(parsed.invalid()).isEmpty();
        assertThat(parsed.duplicatesInFile()).isEmpty();
        assertThat(parsed.totalRows()).isEqualTo(9);
        assertThat(parsed.valid()).extracting(EcbReferenceFileImporterTest::describe)
                .containsExactly(
                        "2:EUR>USD@" + day(1) + "=1.09",
                        "2:EUR>JPY@" + day(1) + "=160.5",
                        "2:EUR>GBP@" + day(1) + "=0.86",
                        "2:EUR>CHF@" + day(1) + "=0.93",
                        "2:EUR>BRL@" + day(1) + "=5.3",
                        "3:EUR>USD@" + day(2) + "=1.08",
                        "3:EUR>JPY@" + day(2) + "=159",
                        "3:EUR>CHF@" + day(2) + "=0.92",
                        "3:EUR>BRL@" + day(2) + "=5.2");
        assertThat(parsed.valid()).extracting(ValidRow::from).containsOnly(CurrencyCode.EUR);
    }

    @Test
    void columnsOutsideTheCatalogueAndNotAvailableCellsAreSkippedNotErrors() {
        ParsedFile parsed = read(
                row(day(1), "N/A", "N/A", "1.9558", "N/A", "N/A", "N/A", "19.8000"),
                row(day(2), "1.0800", "n/a", "1.9558", "0.8500", "N/A", "N/A", "19.5000"));

        assertThat(parsed.invalid()).isEmpty();
        assertThat(parsed.totalRows()).isEqualTo(2);
        assertThat(parsed.valid()).extracting(ValidRow::to)
                .containsExactly(CurrencyCode.USD, CurrencyCode.GBP);
    }

    @Test
    void aHeaderWithNoCatalogueCurrencyImportsNothingWithoutFailing() {
        ParsedFile parsed = shared.read(adapter,
                file("Date,BGN,ZAR,", day(1) + ",1.9558,19.8000,"));

        assertThat(parsed.totalRows()).isZero();
        assertThat(parsed.valid()).isEmpty();
        assertThat(parsed.invalid()).isEmpty();
    }

    @Test
    void aRowWithTheWrongNumberOfCellsIsRowFieldCountInvalidWithItsLineNumber() {
        ParsedFile parsed = read(
                fullRow(day(1)),
                day(2) + ",1.0800,159.00,",
                fullRow(day(3)).replace(",19.8000,", ",19.8000,19.9000,"));

        assertThat(parsed.valid()).hasSize(5);
        assertThat(parsed.invalid()).extracting(RowIssue::line, RowIssue::code)
                .containsExactly(
                        tuple(3, "ROW_FIELD_COUNT_INVALID"),
                        tuple(4, "ROW_FIELD_COUNT_INVALID"));
    }

    @Test
    void aDateThatIsNotARealDateIsOneDateInvalidForTheLineNotOnePerCurrency() {
        ParsedFile parsed = read(
                fullRow(day(1)),
                row("2026-02-31", "1.0800", "159.00", "1.9558", "0.8500", "0.9200", "5.2000", "1"),
                row("09/12/2026", "1.0800", "159.00", "1.9558", "0.8500", "0.9200", "5.2000", "1"));

        assertThat(parsed.valid()).hasSize(5);
        assertThat(parsed.invalid()).extracting(RowIssue::line, RowIssue::code)
                .containsExactly(tuple(3, "DATE_INVALID"), tuple(4, "DATE_INVALID"));
        assertThat(parsed.invalid()).extracting(RowIssue::message)
                .noneMatch(m -> m.contains("2026") || m.contains("31") || m.contains("09/12"));
    }

    @Test
    void anUnusableRateInvalidatesOnlyItsOwnPairAndTheMessageDoesNotEchoTheCell() {
        ParsedFile parsed = read(
                row(day(1), "1.09x7", "160.50", "1.9558", "0.8600", "-0.93", "0", "19.8000"));

        assertThat(parsed.valid()).extracting(ValidRow::to)
                .containsExactly(CurrencyCode.JPY, CurrencyCode.GBP);
        assertThat(parsed.invalid()).extracting(RowIssue::line, RowIssue::code)
                .containsExactly(
                        tuple(2, "EXCHANGE_RATE_INVALID"),
                        tuple(2, "EXCHANGE_RATE_INVALID"),
                        tuple(2, "EXCHANGE_RATE_INVALID"));
        assertThat(parsed.invalid()).extracting(RowIssue::message)
                .noneMatch(m -> m.contains("1.09x7") || m.contains("-0.93"));
    }

    @Test
    void aDateRepeatedInTheFileMakesTheLaterCellsDuplicatesInTheFile() {
        ParsedFile parsed = read(
                fullRow(day(1)),
                row(day(1), "9.0000", "9.00", "9", "N/A", "9.0000", "9.0000", "9"));

        assertThat(parsed.valid()).hasSize(5);
        assertThat(parsed.valid().get(0).rate()).isEqualByComparingTo("1.09");
        assertThat(parsed.duplicatesInFile()).extracting(ValidRow::line, ValidRow::to)
                .containsExactly(
                        tuple(3, CurrencyCode.USD),
                        tuple(3, CurrencyCode.JPY),
                        tuple(3, CurrencyCode.CHF),
                        tuple(3, CurrencyCode.BRL));
    }

    @Test
    void aDateAfterTheClockIsRejectedForEveryCurrencyAndTodayIsAccepted() {
        ParsedFile parsed = read(fullRow(TODAY), fullRow(TODAY.plusDays(1)));

        assertThat(parsed.valid()).hasSize(5);
        assertThat(parsed.invalid()).hasSize(5);
        assertThat(parsed.invalid()).extracting(RowIssue::code)
                .containsOnly("EXCHANGE_RATE_FUTURE_DATE");
        assertThat(parsed.invalid()).extracting(RowIssue::line).containsOnly(3);
    }

    @Test
    void aBadHeaderIsAFileLevelError() {
        assertFileRefused(file("Datum,USD,JPY,", fullRow(day(1))));
        assertFileRefused(file("USD,JPY,", fullRow(day(1))));
        assertFileRefused(file("Date,", fullRow(day(1))));
        assertFileRefused(file("Date", day(1).toString()));
        assertFileRefused(new byte[0]);
        assertFileRefused("\n\n".getBytes(StandardCharsets.UTF_8));
    }

    @Test
    void aNonUtf8FileIsRejectedWithoutEchoingItsContent() {
        byte[] latin1 = (HEADER + "\n" + fullRow(day(1)) + "\nCotação\n")
                .getBytes(StandardCharsets.ISO_8859_1);

        assertThatThrownBy(() -> shared.read(adapter, latin1))
                .isInstanceOfSatisfying(BusinessRuleException.class, e -> {
                    assertThat(e.getCode()).isEqualTo("EXCHANGE_RATE_IMPORT_INVALID");
                    assertThat(e.getMessage()).isEqualTo("O arquivo precisa estar em UTF-8.");
                });
    }

    @Test
    void aMalformedCsvIsAFileLevelErrorWithoutContent() {
        byte[] unterminated = (HEADER + "\n" + day(1) + ",\"1.09,160\n")
                .getBytes(StandardCharsets.UTF_8);

        assertThatThrownBy(() -> shared.read(adapter, unterminated))
                .isInstanceOfSatisfying(BusinessRuleException.class, e -> {
                    assertThat(e.getCode()).isEqualTo("EXCHANGE_RATE_IMPORT_INVALID");
                    assertThat(e.getMessage()).doesNotContain("1.09");
                });
    }

    @Test
    void aByteOrderMarkCrlfBlankLinesAndALowercaseHeaderAreToleratedWithPhysicalLineNumbers() {
        String text = "﻿date,USD,JPY,\r\n"
                + "\r\n"
                + day(2) + ",1.08,159.00,\r\n"
                + "   \r\n"
                + day(1) + ",1.09,160.50,\r\n";

        ParsedFile parsed = shared.read(adapter, text.getBytes(StandardCharsets.UTF_8));

        assertThat(parsed.invalid()).isEmpty();
        assertThat(parsed.valid()).extracting(ValidRow::line).containsExactly(3, 3, 5, 5);
    }

    @Test
    void theRowLimitIsCountedAfterTheExpansion() {
        String header = "Date,USD,JPY,GBP,CHF,";
        String wide = day(1) + ",1.1,2.2,3.3,4.4,";
        String atLimit = IntStream.range(0, 5_000).mapToObj(i -> wide)
                .collect(Collectors.joining("\n"));

        ParsedFile parsed = shared.read(adapter,
                (header + "\n" + atLimit + "\n").getBytes(StandardCharsets.UTF_8));
        assertThat(parsed.totalRows()).isEqualTo(20_000);

        byte[] overLimit = (header + "\n" + atLimit + "\n" + day(1) + ",1.1,N/A,N/A,N/A,\n")
                .getBytes(StandardCharsets.UTF_8);
        assertThatThrownBy(() -> shared.read(adapter, overLimit))
                .isInstanceOfSatisfying(BusinessRuleException.class, e -> {
                    assertThat(e.getCode()).isEqualTo("EXCHANGE_RATE_IMPORT_INVALID");
                    assertThat(e.getMessage()).contains("20000").doesNotContain("1.1");
                });
    }

    @Test
    void moreThanTwentyThousandDateRowsIsAFileLevelErrorEvenWhenNoCellIsUsable() {
        String empty = day(1) + ",N/A,N/A,N/A,N/A,";
        String atLimit = IntStream.range(0, 20_000).mapToObj(i -> empty)
                .collect(Collectors.joining("\n"));
        String header = "Date,USD,JPY,GBP,CHF,";

        ParsedFile parsed = shared.read(adapter,
                (header + "\n" + atLimit + "\n").getBytes(StandardCharsets.UTF_8));
        assertThat(parsed.totalRows()).isZero();

        assertFileRefused((header + "\n" + atLimit + "\n" + empty + "\n")
                .getBytes(StandardCharsets.UTF_8));
    }

    // ── review round 3: non-positive cells, header, trailing comma, row guard ──

    /** Three catalogue columns, so a row is short to write: USD JPY GBP. */
    private static final String SHORT_HEADER = "Date,USD,JPY,GBP,";

    private ParsedFile readShort(String... rows) {
        return shared.read(adapter, file(SHORT_HEADER, rows));
    }

    @Test
    void zeroAndNegativeCellsAreInvalidRatesAndNeverReachTheLedger() {
        ParsedFile parsed = readShort(
                day(1) + ",0,0.0,-1.5,",
                day(2) + ",0.0000000000,-0.0001,+1,");

        assertThat(parsed.valid()).isEmpty();
        assertThat(parsed.invalid()).extracting(RowIssue::line, RowIssue::code)
                .containsExactly(
                        tuple(2, "EXCHANGE_RATE_INVALID"),
                        tuple(2, "EXCHANGE_RATE_INVALID"),
                        tuple(2, "EXCHANGE_RATE_INVALID"),
                        tuple(3, "EXCHANGE_RATE_INVALID"),
                        tuple(3, "EXCHANGE_RATE_INVALID"),
                        tuple(3, "EXCHANGE_RATE_INVALID"));
        assertThat(parsed.invalid()).extracting(RowIssue::message)
                .noneMatch(m -> m.contains("-1.5") || m.contains("+1"));
    }

    @Test
    void aPositiveCellNextToAZeroOneStillImportsAndOnlyTheZeroIsInvalid() {
        ParsedFile parsed = readShort(day(1) + ",0,160.5,0.86,");

        assertThat(parsed.valid()).extracting(ValidRow::to)
                .containsExactly(CurrencyCode.JPY, CurrencyCode.GBP);
        assertThat(parsed.invalid()).extracting(RowIssue::code)
                .containsExactly("EXCHANGE_RATE_INVALID");
    }

    @Test
    void theHeaderMustBeDateAndThenOnlyThreeLetterCodes() {
        String rows = day(1) + ",1.1,2.2,0.86,";

        assertFileRefused(file("date,from,to,rate", rows));
        assertFileRefused(file("Date,Description,Amount", rows));
        assertFileRefused(file("Date,US,JPY,", rows));
        assertFileRefused(file("Date,USD1,JPY,", rows));
        assertFileRefused(file("Date,USD,,", rows));
        assertThatThrownBy(() -> shared.read(adapter, file("Date,Description,Amount", rows)))
                .isInstanceOfSatisfying(BusinessRuleException.class,
                        e -> assertThat(e.getMessage()).doesNotContain("Description"));
    }

    @Test
    void thePublishedHeaderShapeWithItsTrailingCommaStillWorks() {
        String header = "Date,USD,JPY,BGN,CYP,CZK,DKK,EEK,GBP,HUF,ZAR,";
        String row = day(1) + ",1.09,160.5,1.95,N/A,24.5,7.45,N/A,0.86,390,19.8,";

        ParsedFile parsed = shared.read(adapter, file(header, row));

        assertThat(parsed.invalid()).isEmpty();
        assertThat(parsed.valid()).extracting(ValidRow::to)
                .containsExactly(CurrencyCode.USD, CurrencyCode.JPY, CurrencyCode.GBP);
    }

    @Test
    void aLastCurrencyCellThatIsEmptyIsSkippedAndTheRowStaysAligned() {
        ParsedFile parsed = readShort(day(1) + ",1.1,2.2,,");

        assertThat(parsed.invalid()).isEmpty();
        assertThat(parsed.valid()).extracting(ValidRow::to)
                .containsExactly(CurrencyCode.USD, CurrencyCode.JPY);
    }

    @Test
    void anEmptyMiddleCellIsSkippedLikeNotAvailable() {
        ParsedFile parsed = readShort(day(1) + ",,2.2,0.86,");

        assertThat(parsed.invalid()).isEmpty();
        assertThat(parsed.valid()).extracting(ValidRow::to)
                .containsExactly(CurrencyCode.JPY, CurrencyCode.GBP);
    }

    @Test
    void aRowWithoutTheTrailingCommaAlignsToo() {
        ParsedFile parsed = readShort(day(1) + ",1.1,2.2,0.86");

        assertThat(parsed.invalid()).isEmpty();
        assertThat(parsed.valid()).hasSize(3);
    }

    @Test
    void twoTrailingEmptyCellsAreACellCountMismatchNotTheTrailingComma() {
        ParsedFile parsed = readShort(day(1) + ",1.1,2.2,0.86,,");

        assertThat(parsed.valid()).isEmpty();
        assertThat(parsed.invalid()).extracting(RowIssue::line, RowIssue::code)
                .containsExactly(tuple(2, "ROW_FIELD_COUNT_INVALID"));
    }

    @Test
    void aMalformedRowAndABadDateCountAgainstTheRowGuardLikeValidRows() throws IOException {
        String header = "Date,USD,JPY,GBP,CHF,";
        String wide = day(1) + ",1.1,2.2,3.3,4.4,";
        String atLimit = IntStream.range(0, 5_000).mapToObj(i -> wide)
                .collect(Collectors.joining("\n"));

        assertThat(adapter.parse(new ByteArrayInputStream(
                (header + "\n" + atLimit + "\n").getBytes(StandardCharsets.UTF_8))))
                .hasSize(20_000);

        byte[] withMalformed = (header + "\n" + atLimit + "\n" + day(1) + ",1.1,\n")
                .getBytes(StandardCharsets.UTF_8);
        byte[] withBadDate = (header + "\n" + atLimit + "\n2026-02-31,1.1,2.2,3.3,4.4,\n")
                .getBytes(StandardCharsets.UTF_8);

        for (byte[] content : List.of(withMalformed, withBadDate)) {
            assertThatThrownBy(() -> adapter.parse(new ByteArrayInputStream(content)))
                    .isInstanceOfSatisfying(BusinessRuleException.class, e -> {
                        assertThat(e.getCode()).isEqualTo("EXCHANGE_RATE_IMPORT_INVALID");
                        assertThat(e.getMessage()).contains("20000");
                    });
        }
    }

    @Test
    void theRegistryResolvesEcbPtaxAndStillInternal() {
        ReferenceFileImporter ptax = new PtaxReferenceFileImporter();
        ReferenceFileImporterRegistry registry =
                new ReferenceFileImporterRegistry(List.of(shared, ptax, adapter));

        assertThat(adapter.id()).isEqualTo("ecb");
        assertThat(registry.get("ecb")).isSameAs(adapter);
        assertThat(registry.get("ptax")).isSameAs(ptax);
        assertThat(registry.get("internal")).isSameAs(shared);
    }

    @Test
    void theSameInstanceGivesTheSameRowsWhenCalledFromManyThreads() throws IOException {
        byte[] content = file(HEADER, fullRow(day(1)), fullRow(day(2)));
        List<SourceRow> expected = adapter.parse(new ByteArrayInputStream(content));

        boolean allEqual = IntStream.range(0, 64).parallel().mapToObj(i -> {
            try {
                return adapter.parse(new ByteArrayInputStream(content));
            } catch (IOException e) {
                throw new IllegalStateException(e);
            }
        }).allMatch(expected::equals);

        assertThat(allEqual).isTrue();
        assertThat(expected).hasSize(10);
    }
}
