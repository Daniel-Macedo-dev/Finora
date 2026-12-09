package com.finora.api.exchangerate;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.finora.api.AbstractIntegrationTest;
import com.finora.api.common.money.CurrencyCode;
import com.finora.api.exchangerate.ExchangeRateDtos.ImportPreviewResponse;
import com.finora.api.exchangerate.ExchangeRateDtos.OnDuplicate;
import com.finora.api.identity.CurrentUserProvider;
import java.io.IOException;
import java.io.InputStream;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.LocalDate;
import java.util.List;
import java.util.stream.Collectors;
import java.util.stream.IntStream;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockMultipartHttpServletRequestBuilder;

/**
 * CSV import with preview. Preview and import read the file through the same
 * function, so a repeated {@code (from, to, date)} inside one file is judged
 * identically by both (RF-20): the first occurrence counts, the rest are
 * {@code DUPLICATE_IN_FILE} and never reach the database.
 */
class ExchangeRateImportApiTest extends AbstractIntegrationTest {

    private static final String URL = "/api/exchange-rates";
    private static final String HEADER = "date,from,to,rate";

    @Autowired
    private Clock clock;

    @Autowired
    private ExchangeRateRepository rates;

    @Autowired
    private ExchangeRateCsvImporter csvImporter;

    @Autowired
    private CurrentUserProvider currentUser;

    private LocalDate today;
    private TestUser alice;

    @BeforeEach
    void owner() throws Exception {
        today = LocalDate.now(clock);
        alice = registerUser("Alice");
    }

    // ── helpers ─────────────────────────────────────────────────────────

    private static String csv(String... lines) {
        return HEADER + "\n" + String.join("\n", lines) + "\n";
    }

    private MockMultipartHttpServletRequestBuilder upload(String path, byte[] bytes, TestUser user) {
        return multipart(URL + path)
                .file(new MockMultipartFile("file", "rates.csv", "text/csv", bytes));
    }

    private ResultActions preview(TestUser user, String csv) throws Exception {
        return mockMvc.perform(upload("/import/preview", csv.getBytes(StandardCharsets.UTF_8), user)
                .cookie(user.session()).with(csrf()));
    }

    private ResultActions importFile(TestUser user, String csv, String onDuplicate)
            throws Exception {
        MockMultipartHttpServletRequestBuilder request =
                upload("/import", csv.getBytes(StandardCharsets.UTF_8), user);
        if (onDuplicate != null) {
            request.param("onDuplicate", onDuplicate);
        }
        return mockMvc.perform(request.cookie(user.session()).with(csrf()));
    }

    private ExchangeRate stored(TestUser user, CurrencyCode from, CurrencyCode to, LocalDate date) {
        return rates.findByUserIdAndFromCurrencyAndToCurrencyAndRateDate(
                user.id(), from, to, date).orElse(null);
    }

    private ExchangeRate seed(TestUser user, String from, String to, LocalDate date, String rate) {
        return rates.saveAndFlush(new ExchangeRate(user.id(), CurrencyCode.valueOf(from),
                CurrencyCode.valueOf(to), date, new BigDecimal(rate), RateSource.MANUAL));
    }

    private String line(int daysAgo, String from, String to, String rate) {
        return "%s,%s,%s,%s".formatted(today.minusDays(daysAgo), from, to, rate);
    }

    private void assertImportInvalid(ResultActions result) throws Exception {
        result.andExpect(status().isUnprocessableEntity())
                .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_PROBLEM_JSON))
                .andExpect(jsonPath("$.code").value("EXCHANGE_RATE_IMPORT_INVALID"));
    }

    // ── happy path ──────────────────────────────────────────────────────

    @Test
    void previewClassifiesValidRowsAndWritesNothing() throws Exception {
        preview(alice, csv(line(1, "USD", "BRL", "5.1"), line(1, "EUR", "BRL", "6.2")))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.format").value("internal"))
                .andExpect(jsonPath("$.totalRows").value(2))
                .andExpect(jsonPath("$.valid.length()").value(2))
                .andExpect(jsonPath("$.valid[0].line").value(2))
                .andExpect(jsonPath("$.valid[0].from").value("USD"))
                .andExpect(jsonPath("$.valid[0].to").value("BRL"))
                .andExpect(jsonPath("$.valid[0].rateDate").value(today.minusDays(1).toString()))
                .andExpect(jsonPath("$.valid[0].rate").value("5.1000000000"))
                .andExpect(jsonPath("$.invalid.length()").value(0))
                .andExpect(jsonPath("$.duplicates.length()").value(0));

        assertThat(rates.findAllByUserIdOrderByIdAsc(alice.id())).isEmpty();
    }

    @Test
    void importWritesValidRowsAsCsvImportAndReportsCounts() throws Exception {
        importFile(alice, csv(line(1, "USD", "BRL", "5.1"), line(1, "EUR", "BRL", "6.2")), null)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.format").value("internal"))
                .andExpect(jsonPath("$.totalRows").value(2))
                .andExpect(jsonPath("$.created").value(2))
                .andExpect(jsonPath("$.overwritten").value(0))
                .andExpect(jsonPath("$.skipped").value(0))
                .andExpect(jsonPath("$.duplicatesInFile").value(0))
                .andExpect(jsonPath("$.invalid").value(0));

        ExchangeRate usd = stored(alice, CurrencyCode.USD, CurrencyCode.BRL, today.minusDays(1));
        assertThat(usd.getRate()).isEqualByComparingTo("5.1");
        assertThat(usd.getSource()).isEqualTo(RateSource.CSV_IMPORT);
        assertThat(rates.findAllByUserIdOrderByIdAsc(alice.id())).hasSize(2);
    }

    @Test
    void acceptsBomCrlfQuotedCellsAndALowercaseCurrency() throws Exception {
        String file = "﻿date,from,to,rate\r\n"
                + "\"%s\",\"usd\",BRL,\"5.1\"\r\n".formatted(today.minusDays(1));

        preview(alice, file)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.valid.length()").value(1))
                .andExpect(jsonPath("$.valid[0].from").value("USD"));
    }

    @Test
    void theHeaderIsMatchedIgnoringCaseAndSurroundingSpaces() throws Exception {
        preview(alice, " Date , FROM,to,Rate\n" + line(1, "USD", "BRL", "5.1") + "\n")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.valid.length()").value(1));
    }

    @Test
    void aHeaderOnlyFileIsAnEmptyReport() throws Exception {
        preview(alice, HEADER + "\n")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.totalRows").value(0))
                .andExpect(jsonPath("$.valid.length()").value(0));
    }

    // ── RF-20: duplicates inside one file ───────────────────────────────

    private String threeLinesOfTheSameTriple() {
        return csv(line(1, "USD", "BRL", "5.1"), line(1, "USD", "BRL", "5.2"),
                line(1, "USD", "BRL", "5.3"));
    }

    @Test
    void previewKeepsTheFirstOfThreeLinesOfTheSameTripleAndFlagsTheOthers() throws Exception {
        preview(alice, threeLinesOfTheSameTriple())
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.totalRows").value(3))
                .andExpect(jsonPath("$.valid.length()").value(1))
                .andExpect(jsonPath("$.valid[0].line").value(2))
                .andExpect(jsonPath("$.valid[0].rate").value("5.1000000000"))
                .andExpect(jsonPath("$.duplicates.length()").value(2))
                .andExpect(jsonPath("$.duplicates[0].line").value(3))
                .andExpect(jsonPath("$.duplicates[0].reason").value("DUPLICATE_IN_FILE"))
                .andExpect(jsonPath("$.duplicates[1].line").value(4))
                .andExpect(jsonPath("$.duplicates[1].reason").value("DUPLICATE_IN_FILE"))
                .andExpect(jsonPath("$.invalid.length()").value(0));
    }

    @Test
    void importAgreesWithPreviewAndKeepsTheFirstRateWithSkip() throws Exception {
        importFile(alice, threeLinesOfTheSameTriple(), "SKIP")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.totalRows").value(3))
                .andExpect(jsonPath("$.created").value(1))
                .andExpect(jsonPath("$.duplicatesInFile").value(2))
                .andExpect(jsonPath("$.skipped").value(0));

        assertThat(rates.findAllByUserIdOrderByIdAsc(alice.id())).hasSize(1);
        assertThat(stored(alice, CurrencyCode.USD, CurrencyCode.BRL, today.minusDays(1))
                .getRate()).isEqualByComparingTo("5.1");
    }

    @Test
    void importAgreesWithPreviewAndKeepsTheFirstRateWithOverwrite() throws Exception {
        importFile(alice, threeLinesOfTheSameTriple(), "OVERWRITE")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.created").value(1))
                .andExpect(jsonPath("$.overwritten").value(0))
                .andExpect(jsonPath("$.duplicatesInFile").value(2));

        assertThat(rates.findAllByUserIdOrderByIdAsc(alice.id())).hasSize(1);
        assertThat(stored(alice, CurrencyCode.USD, CurrencyCode.BRL, today.minusDays(1))
                .getRate()).isEqualByComparingTo("5.1");
    }

    @Test
    void withOverwriteTheFirstLineOverwritesTheDatabaseAndTheRestNeverArrive() throws Exception {
        seed(alice, "USD", "BRL", today.minusDays(1), "4.0");

        importFile(alice, threeLinesOfTheSameTriple(), "OVERWRITE")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.created").value(0))
                .andExpect(jsonPath("$.overwritten").value(1))
                .andExpect(jsonPath("$.duplicatesInFile").value(2));

        assertThat(stored(alice, CurrencyCode.USD, CurrencyCode.BRL, today.minusDays(1))
                .getRate()).isEqualByComparingTo("5.1");
    }

    @Test
    void duplicateInFileIsTheSameTripleWhateverTheCaseOfTheCurrency() throws Exception {
        preview(alice, csv(line(1, "USD", "BRL", "5.1"), line(1, "usd", "brl", "5.2")))
                .andExpect(jsonPath("$.valid.length()").value(1))
                .andExpect(jsonPath("$.duplicates.length()").value(1));
    }

    @Test
    void theInversePairOrAnotherDateIsNotADuplicateInFile() throws Exception {
        preview(alice, csv(line(1, "USD", "BRL", "5.1"), line(1, "BRL", "USD", "0.19"),
                line(2, "USD", "BRL", "5.0")))
                .andExpect(jsonPath("$.valid.length()").value(3))
                .andExpect(jsonPath("$.duplicates.length()").value(0));
    }

    @Test
    void anInvalidFirstOccurrenceDoesNotMakeALaterOneADuplicate() throws Exception {
        preview(alice, csv(line(1, "USD", "BRL", "0"), line(1, "USD", "BRL", "5.2")))
                .andExpect(jsonPath("$.invalid.length()").value(1))
                .andExpect(jsonPath("$.valid.length()").value(1))
                .andExpect(jsonPath("$.valid[0].line").value(3))
                .andExpect(jsonPath("$.duplicates.length()").value(0));
    }

    // ── duplicates against the database ─────────────────────────────────

    @Test
    void previewReportsDatabaseDuplicatesWithTheExistingRate() throws Exception {
        seed(alice, "USD", "BRL", today.minusDays(1), "4.0");

        preview(alice, csv(line(1, "USD", "BRL", "5.1"), line(2, "USD", "BRL", "5.0")))
                .andExpect(jsonPath("$.valid.length()").value(1))
                .andExpect(jsonPath("$.valid[0].line").value(3))
                .andExpect(jsonPath("$.duplicates.length()").value(1))
                .andExpect(jsonPath("$.duplicates[0].line").value(2))
                .andExpect(jsonPath("$.duplicates[0].reason").value("DUPLICATE_IN_DATABASE"))
                .andExpect(jsonPath("$.duplicates[0].existingRate").value("4.0000000000"));
    }

    @Test
    void skipKeepsTheExistingRateAndCountsTheSkippedRow() throws Exception {
        seed(alice, "USD", "BRL", today.minusDays(1), "4.0");

        importFile(alice, csv(line(1, "USD", "BRL", "5.1"), line(2, "USD", "BRL", "5.0")), "SKIP")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.created").value(1))
                .andExpect(jsonPath("$.skipped").value(1))
                .andExpect(jsonPath("$.overwritten").value(0));

        assertThat(stored(alice, CurrencyCode.USD, CurrencyCode.BRL, today.minusDays(1))
                .getRate()).isEqualByComparingTo("4.0");
    }

    @Test
    void skipIsTheDefaultWhenOnDuplicateIsOmitted() throws Exception {
        seed(alice, "USD", "BRL", today.minusDays(1), "4.0");

        importFile(alice, csv(line(1, "USD", "BRL", "5.1")), null)
                .andExpect(jsonPath("$.skipped").value(1));

        assertThat(stored(alice, CurrencyCode.USD, CurrencyCode.BRL, today.minusDays(1))
                .getRate()).isEqualByComparingTo("4.0");
    }

    @Test
    void overwriteReplacesTheExistingRateAndMarksItAsImported() throws Exception {
        ExchangeRate existing = seed(alice, "USD", "BRL", today.minusDays(1), "4.0");

        importFile(alice, csv(line(1, "USD", "BRL", "5.1"), line(2, "USD", "BRL", "5.0")),
                "OVERWRITE")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.created").value(1))
                .andExpect(jsonPath("$.overwritten").value(1))
                .andExpect(jsonPath("$.skipped").value(0));

        ExchangeRate after = stored(alice, CurrencyCode.USD, CurrencyCode.BRL, today.minusDays(1));
        assertThat(after.getId()).isEqualTo(existing.getId());
        assertThat(after.getRate()).isEqualByComparingTo("5.1");
        assertThat(after.getSource()).isEqualTo(RateSource.CSV_IMPORT);
        assertThat(after.getVersion()).isEqualTo(1L);
    }

    @Test
    void anUnknownOnDuplicateValueIsABadRequest() throws Exception {
        importFile(alice, csv(line(1, "USD", "BRL", "5.1")), "MERGE")
                .andExpect(status().isBadRequest());
    }

    // ── invalid rows ────────────────────────────────────────────────────

    @Test
    void invalidRowsAreReportedWithACodeAndDoNotFailTheFile() throws Exception {
        preview(alice, csv(
                "01/02/2026,USD,BRL,5",
                "%s,XXX,BRL,5".formatted(today.minusDays(1)),
                "%s,USD,USD,1".formatted(today.minusDays(1)),
                "%s,USD,BRL,0".formatted(today.minusDays(1)),
                "%s,USD,BRL,-2".formatted(today.minusDays(1)),
                "%s,USD,BRL,1.12345678901".formatted(today.minusDays(1)),
                "%s,USD,BRL,abc".formatted(today.minusDays(1)),
                "%s,USD,BRL,10000000000".formatted(today.minusDays(1)),
                "%s,USD,BRL,5".formatted(today.plusDays(1)),
                "%s,USD,BRL".formatted(today.minusDays(1)),
                line(3, "EUR", "BRL", "6")))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.totalRows").value(11))
                .andExpect(jsonPath("$.valid.length()").value(1))
                .andExpect(jsonPath("$.invalid.length()").value(10))
                .andExpect(jsonPath("$.invalid[0].line").value(2))
                .andExpect(jsonPath("$.invalid[0].code").value("DATE_INVALID"))
                .andExpect(jsonPath("$.invalid[1].code").value("CURRENCY_UNSUPPORTED"))
                .andExpect(jsonPath("$.invalid[2].code").value("EXCHANGE_RATE_SAME_CURRENCY"))
                .andExpect(jsonPath("$.invalid[3].code").value("EXCHANGE_RATE_INVALID"))
                .andExpect(jsonPath("$.invalid[4].code").value("EXCHANGE_RATE_INVALID"))
                .andExpect(jsonPath("$.invalid[5].code").value("EXCHANGE_RATE_INVALID"))
                .andExpect(jsonPath("$.invalid[6].code").value("EXCHANGE_RATE_INVALID"))
                .andExpect(jsonPath("$.invalid[7].code").value("EXCHANGE_RATE_INVALID"))
                .andExpect(jsonPath("$.invalid[8].code").value("EXCHANGE_RATE_FUTURE_DATE"))
                .andExpect(jsonPath("$.invalid[9].code").value("ROW_FIELD_COUNT_INVALID"))
                .andExpect(jsonPath("$.invalid[9].line").value(11))
                .andExpect(jsonPath("$.invalid[0].message").isString());
    }

    @Test
    void importWritesTheValidRowsAndCountsTheInvalidOnes() throws Exception {
        importFile(alice, csv(line(1, "USD", "BRL", "5.1"), line(1, "USD", "USD", "1"),
                line(2, "EUR", "BRL", "nope")), "SKIP")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.totalRows").value(3))
                .andExpect(jsonPath("$.created").value(1))
                .andExpect(jsonPath("$.invalid").value(2));

        assertThat(rates.findAllByUserIdOrderByIdAsc(alice.id())).hasSize(1);
    }

    @Test
    void errorMessagesNeverEchoTheContentOfACell() throws Exception {
        String body = preview(alice, csv(
                "https://evil.example/segredo,USD,BRL,5",
                "%s,SEGREDO-123,BRL,5".formatted(today.minusDays(1)),
                "%s,USD,BRL,valor-secreto".formatted(today.minusDays(1))))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);

        assertThat(body).doesNotContain("evil", "segredo", "SEGREDO", "secreto");
        assertThat(body).contains("DATE_INVALID", "CURRENCY_UNSUPPORTED", "EXCHANGE_RATE_INVALID");
    }

    // ── file-level errors ───────────────────────────────────────────────

    @Test
    void headerErrorsAreRefusedOnPreviewAndImport() throws Exception {
        for (String file : new String[] {
                "",
                "date,from,to\n",
                "from,to,date,rate\n",
                "date,from,to,rate,extra\n",
                "2026-01-01,USD,BRL,5\n"}) {
            assertImportInvalid(preview(alice, file));
            assertImportInvalid(importFile(alice, file, "SKIP"));
        }
    }

    @Test
    void aFileThatIsNotUtf8IsRefused() throws Exception {
        byte[] latin1 = (HEADER + "\n" + today.minusDays(1) + ",USD,BRL,5é\n")
                .getBytes(StandardCharsets.ISO_8859_1);

        assertImportInvalid(mockMvc.perform(upload("/import/preview", latin1, alice)
                .cookie(alice.session()).with(csrf())));
    }

    @Test
    void anUnterminatedQuoteIsRefused() throws Exception {
        assertImportInvalid(preview(alice, HEADER + "\n\"" + today.minusDays(1) + ",USD,BRL,5\n"));
    }

    @Test
    void moreThanTwentyThousandRowsIsRefusedAndExactlyTwentyThousandIsAccepted() throws Exception {
        String row = line(1, "USD", "BRL", "5");
        String twenty = HEADER + "\n" + IntStream.range(0, 20_000).mapToObj(i -> row)
                .collect(Collectors.joining("\n")) + "\n";
        String twentyOne = twenty + row + "\n";

        preview(alice, twenty)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.totalRows").value(20_000));
        assertImportInvalid(preview(alice, twentyOne));
        assertImportInvalid(importFile(alice, twentyOne, "SKIP"));
        assertThat(rates.findAllByUserIdOrderByIdAsc(alice.id())).isEmpty();
    }

    @Test
    void anUnknownFormatIsRefusedOnPreviewAndImport() throws Exception {
        assertImportInvalid(mockMvc.perform(upload("/import/preview",
                csv(line(1, "USD", "BRL", "5")).getBytes(StandardCharsets.UTF_8), alice)
                .param("format", "nonexistent").cookie(alice.session()).with(csrf())));
        assertImportInvalid(mockMvc.perform(upload("/import",
                csv(line(1, "USD", "BRL", "5")).getBytes(StandardCharsets.UTF_8), alice)
                .param("format", "nonexistent").cookie(alice.session()).with(csrf())));
        assertThat(rates.findAllByUserIdOrderByIdAsc(alice.id())).isEmpty();
    }

    @Test
    void theInternalFormatCanBeNamedExplicitly() throws Exception {
        mockMvc.perform(upload("/import/preview",
                        csv(line(1, "USD", "BRL", "5")).getBytes(StandardCharsets.UTF_8), alice)
                        .param("format", "internal").cookie(alice.session()).with(csrf()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.valid.length()").value(1));
    }

    // ── SPI ─────────────────────────────────────────────────────────────

    /** A future adapter: reads a made-up "from;to;date;rate" file into the internal rows. */
    static final class SemicolonAdapter implements ReferenceFileImporter {

        @Override
        public String id() {
            return "semicolon-test";
        }

        @Override
        public List<SourceRow> parse(InputStream in) throws IOException {
            String[] lines = new String(in.readAllBytes(), StandardCharsets.UTF_8).split("\n");
            return IntStream.range(0, lines.length).mapToObj(i -> {
                String[] c = lines[i].trim().split(";");
                return new SourceRow(i + 1, c[2], c[0], c[1], c[3]);
            }).toList();
        }
    }

    private ExchangeRateService serviceWithTheTestAdapter() {
        return new ExchangeRateService(rates, currentUser, clock,
                new ReferenceFileImporterRegistry(List.of(csvImporter, new SemicolonAdapter())),
                csvImporter);
    }

    @Test
    void anAdapterRegisteredInTheRegistryIsSelectedByFormatAndSharesTheRules() throws Exception {
        actAs(alice);
        String day = today.minusDays(1).toString();
        byte[] file = ("USD;BRL;%s;5.1\nUSD;BRL;%s;5.2\nUSD;USD;%s;1\n"
                .formatted(day, day, day)).getBytes(StandardCharsets.UTF_8);
        ExchangeRateService service = serviceWithTheTestAdapter();

        ImportPreviewResponse preview = service.previewImport("semicolon-test", file);

        assertThat(preview.format()).isEqualTo("semicolon-test");
        assertThat(preview.valid()).hasSize(1);
        assertThat(preview.duplicates()).hasSize(1);
        assertThat(preview.duplicates().get(0).reason().name()).isEqualTo("DUPLICATE_IN_FILE");
        assertThat(preview.invalid()).hasSize(1);
        assertThat(preview.invalid().get(0).code()).isEqualTo("EXCHANGE_RATE_SAME_CURRENCY");

        service.importFile("semicolon-test", file, OnDuplicate.SKIP);

        assertThat(stored(alice, CurrencyCode.USD, CurrencyCode.BRL, today.minusDays(1))
                .getRate()).isEqualByComparingTo("5.1");
    }
}
