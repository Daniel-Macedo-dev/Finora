package com.finora.api.exchangerate;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.finora.api.AbstractIntegrationTest;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.LocalDate;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.web.servlet.ResultActions;
import tools.jackson.databind.JsonNode;

/**
 * The exchange-rate ledger API: CRUD, one case per 422 code (RF-01), the
 * duplicate rule (RF-02) and the version conflict (RF-19). Dates are relative
 * to the injected business clock, never to the calendar.
 */
class ExchangeRateApiIntegrationTest extends AbstractIntegrationTest {

    private static final String URL = "/api/exchange-rates";

    @Autowired
    private Clock clock;

    private LocalDate today;
    private TestUser alice;

    @BeforeEach
    void owner() throws Exception {
        today = LocalDate.now(clock);
        alice = registerUser("Alice");
    }

    private static String body(String from, String to, LocalDate date, String rate) {
        return """
                {"from": "%s", "to": "%s", "rateDate": "%s", "rate": %s}
                """.formatted(from, to, date, rate);
    }

    private ResultActions create(TestUser user, String from, String to, LocalDate date,
                                 String rate) throws Exception {
        return mockMvc.perform(post(URL)
                .cookie(user.session()).with(csrf())
                .contentType(MediaType.APPLICATION_JSON)
                .content(body(from, to, date, rate)));
    }

    private JsonNode createOk(String from, String to, LocalDate date, String rate)
            throws Exception {
        String json = create(alice, from, to, date, rate)
                .andExpect(status().isCreated())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        return objectMapper.readTree(json);
    }

    private ResultActions update(TestUser user, long id, String rate, Long version)
            throws Exception {
        String json = version == null
                ? "{\"rate\": %s}".formatted(rate)
                : "{\"rate\": %s, \"version\": %d}".formatted(rate, version);
        return mockMvc.perform(put(URL + "/" + id)
                .cookie(user.session()).with(csrf())
                .contentType(MediaType.APPLICATION_JSON)
                .content(json));
    }

    private void assertBusinessRule(ResultActions result, String code) throws Exception {
        result.andExpect(status().isUnprocessableEntity())
                .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_PROBLEM_JSON))
                .andExpect(jsonPath("$.code").value(code));
    }

    // ── create: happy path ──────────────────────────────────────────────

    @Test
    void createsAManualRateOwnedByTheCaller() throws Exception {
        create(alice, "USD", "BRL", today, "5.4321")
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.id").isNumber())
                .andExpect(jsonPath("$.from").value("USD"))
                .andExpect(jsonPath("$.to").value("BRL"))
                .andExpect(jsonPath("$.rateDate").value(today.toString()))
                .andExpect(jsonPath("$.rate").value("5.4321000000"))
                .andExpect(jsonPath("$.source").value("MANUAL"))
                .andExpect(jsonPath("$.version").value(0));
    }

    @Test
    void acceptsTheTenDecimalAndTheMaximumBoundaries() throws Exception {
        create(alice, "JPY", "BRL", today, "0.0345678901")
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.rate").value("0.0345678901"));
        create(alice, "EUR", "BRL", today, "9999999999.9999999999")
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.rate").value("9999999999.9999999999"));
    }

    @Test
    void acceptsToday() throws Exception {
        create(alice, "USD", "BRL", today, "5").andExpect(status().isCreated());
    }

    @Test
    void acceptsTheRateAsAJsonString() throws Exception {
        mockMvc.perform(post(URL)
                        .cookie(alice.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"from": "USD", "to": "BRL", "rateDate": "%s", "rate": "5.5"}
                                """.formatted(today)))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.rate").value("5.5000000000"));
    }

    // ── RF-01: one case per 422 code ────────────────────────────────────

    @Test
    void unsupportedCurrencyIsRefused() throws Exception {
        assertBusinessRule(create(alice, "XXX", "BRL", today, "5"), "CURRENCY_UNSUPPORTED");
        assertBusinessRule(create(alice, "USD", "BTC", today, "5"), "CURRENCY_UNSUPPORTED");
    }

    @Test
    void sameCurrencyPairIsRefused() throws Exception {
        assertBusinessRule(create(alice, "USD", "USD", today, "1"),
                "EXCHANGE_RATE_SAME_CURRENCY");
    }

    @Test
    void zeroNegativeOverPreciseAndOverMaximumRatesAreRefused() throws Exception {
        for (String rate : new String[] {"0", "0.0000000000", "-1", "5.12345678901",
                "10000000000", "10000000000.0000000001"}) {
            assertBusinessRule(create(alice, "USD", "BRL", today, rate),
                    "EXCHANGE_RATE_INVALID");
        }
    }

    @Test
    void aDateAfterTodayByTheClockIsRefused() throws Exception {
        assertBusinessRule(create(alice, "USD", "BRL", today.plusDays(1), "5"),
                "EXCHANGE_RATE_FUTURE_DATE");
    }

    @Test
    void aDateBelowTheStorableFloorIsRefusedNotAServerError() throws Exception {
        for (LocalDate tooOld : new LocalDate[] {LocalDate.of(0, 1, 1), LocalDate.of(0, 12, 31),
                LocalDate.of(-5000, 1, 1)}) {
            assertBusinessRule(create(alice, "USD", "BRL", tooOld, "5"),
                    "EXCHANGE_RATE_DATE_TOO_OLD");
        }
    }

    @Test
    void theOldestStorableDateIsStillAccepted() throws Exception {
        create(alice, "USD", "BRL", ExchangeRateDates.OLDEST, "5")
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.rateDate").value(ExchangeRateDates.OLDEST.toString()));
    }

    @Test
    void missingFieldsAreABadRequest() throws Exception {
        mockMvc.perform(post(URL)
                        .cookie(alice.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"from\": \"USD\"}"))
                .andExpect(status().isBadRequest());
    }

    // ── RF-02: duplicates ───────────────────────────────────────────────

    @Test
    void aSecondRateForTheSamePairAndDateIsADuplicate() throws Exception {
        createOk("USD", "BRL", today, "5.1");

        assertBusinessRule(create(alice, "USD", "BRL", today, "5.2"), "EXCHANGE_RATE_DUPLICATE");
    }

    @Test
    void anotherDateOrTheInversePairIsNotADuplicate() throws Exception {
        createOk("USD", "BRL", today, "5.1");

        create(alice, "USD", "BRL", today.minusDays(1), "5.0").andExpect(status().isCreated());
        create(alice, "BRL", "USD", today, "0.19").andExpect(status().isCreated());
    }

    // ── import limits (codes of the file surface) ───────────────────────

    @Test
    void aFileOverTwoMegabytesIsTooLargeOnPreviewAndImport() throws Exception {
        byte[] big = new byte[2 * 1024 * 1024 + 1];
        java.util.Arrays.fill(big, (byte) 'a');
        for (String path : new String[] {"/import/preview", "/import"}) {
            assertBusinessRule(mockMvc.perform(multipart(URL + path)
                    .file(new MockMultipartFile("file", "big.csv", "text/csv", big))
                    .cookie(alice.session()).with(csrf())), "EXCHANGE_RATE_FILE_TOO_LARGE");
        }
    }

    @Test
    void aFileWithoutTheContractHeaderIsRefused() throws Exception {
        assertBusinessRule(mockMvc.perform(multipart(URL + "/import/preview")
                .file(new MockMultipartFile("file", "x.csv", "text/csv",
                        "foo,bar\n1,2\n".getBytes(StandardCharsets.UTF_8)))
                .cookie(alice.session()).with(csrf())), "EXCHANGE_RATE_IMPORT_INVALID");
    }

    // ── read ────────────────────────────────────────────────────────────

    @Test
    void getsOneRateById() throws Exception {
        long id = createOk("USD", "BRL", today, "5.1").get("id").asLong();

        mockMvc.perform(get(URL + "/" + id).cookie(alice.session()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.id").value(id))
                .andExpect(jsonPath("$.rate").value("5.1000000000"));
    }

    @Test
    void listsNewestFirstWithPaginationEnvelope() throws Exception {
        createOk("USD", "BRL", today.minusDays(2), "5.0");
        createOk("USD", "BRL", today, "5.2");
        createOk("EUR", "BRL", today.minusDays(1), "6.0");

        mockMvc.perform(get(URL).cookie(alice.session()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.totalElements").value(3))
                .andExpect(jsonPath("$.content[0].rateDate").value(today.toString()))
                .andExpect(jsonPath("$.content[1].rateDate").value(today.minusDays(1).toString()))
                .andExpect(jsonPath("$.content[2].rateDate").value(today.minusDays(2).toString()));

        mockMvc.perform(get(URL).param("page", "1").param("size", "2").cookie(alice.session()))
                .andExpect(jsonPath("$.content.length()").value(1))
                .andExpect(jsonPath("$.page").value(1))
                .andExpect(jsonPath("$.size").value(2))
                .andExpect(jsonPath("$.totalPages").value(2));
    }

    @Test
    void filtersByPairAndInclusiveDateRange() throws Exception {
        createOk("USD", "BRL", today.minusDays(3), "5.0");
        createOk("USD", "BRL", today.minusDays(1), "5.1");
        createOk("EUR", "BRL", today.minusDays(1), "6.0");

        mockMvc.perform(get(URL).param("from", "USD").param("to", "BRL")
                        .cookie(alice.session()))
                .andExpect(jsonPath("$.totalElements").value(2));
        mockMvc.perform(get(URL).param("dateFrom", today.minusDays(1).toString())
                        .param("dateTo", today.minusDays(1).toString())
                        .cookie(alice.session()))
                .andExpect(jsonPath("$.totalElements").value(2));
        mockMvc.perform(get(URL).param("from", "EUR").cookie(alice.session()))
                .andExpect(jsonPath("$.totalElements").value(1));
    }

    @Test
    void anUnsupportedFilterCurrencyIsRefused() throws Exception {
        assertBusinessRule(mockMvc.perform(get(URL).param("from", "XXX")
                .cookie(alice.session())), "CURRENCY_UNSUPPORTED");
    }

    @Test
    void oversizedPagesAreClamped() throws Exception {
        mockMvc.perform(get(URL).param("size", "100000").cookie(alice.session()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.size").value(100));
    }

    // ── update and RF-19 ────────────────────────────────────────────────

    @Test
    void updatesOnlyTheRateAndBumpsTheVersion() throws Exception {
        JsonNode created = createOk("USD", "BRL", today, "5.1");
        long id = created.get("id").asLong();

        update(alice, id, "5.55", created.get("version").asLong())
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.rate").value("5.5500000000"))
                .andExpect(jsonPath("$.from").value("USD"))
                .andExpect(jsonPath("$.rateDate").value(today.toString()))
                .andExpect(jsonPath("$.version").value(1));
    }

    @Test
    void aStaleVersionIsAnExchangeRateVersionConflict() throws Exception {
        JsonNode created = createOk("USD", "BRL", today, "5.1");
        long id = created.get("id").asLong();
        update(alice, id, "5.2", 0L).andExpect(status().isOk());

        update(alice, id, "5.3", 0L)
                .andExpect(status().isConflict())
                .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_PROBLEM_JSON))
                .andExpect(jsonPath("$.code").value("EXCHANGE_RATE_VERSION_CONFLICT"));

        mockMvc.perform(get(URL + "/" + id).cookie(alice.session()))
                .andExpect(jsonPath("$.rate").value("5.2000000000"));
    }

    @Test
    void updateRequiresTheVersion() throws Exception {
        long id = createOk("USD", "BRL", today, "5.1").get("id").asLong();

        update(alice, id, "5.2", null).andExpect(status().isBadRequest());
    }

    @Test
    void updateValidatesTheRate() throws Exception {
        long id = createOk("USD", "BRL", today, "5.1").get("id").asLong();

        assertBusinessRule(update(alice, id, "0", 0L), "EXCHANGE_RATE_INVALID");
        assertBusinessRule(update(alice, id, "1.12345678901", 0L), "EXCHANGE_RATE_INVALID");
    }

    @Test
    void updatingAnUnknownIdIsNotFound() throws Exception {
        update(alice, 987654321L, "5", 0L).andExpect(status().isNotFound());
    }

    // ── delete ──────────────────────────────────────────────────────────

    @Test
    void deletesARate() throws Exception {
        long id = createOk("USD", "BRL", today, "5.1").get("id").asLong();

        mockMvc.perform(delete(URL + "/" + id).cookie(alice.session()).with(csrf()))
                .andExpect(status().isNoContent());
        mockMvc.perform(get(URL + "/" + id).cookie(alice.session()))
                .andExpect(status().isNotFound());
        // The identity is free again.
        create(alice, "USD", "BRL", today, "5.3").andExpect(status().isCreated());
    }

    @Test
    void deletingAnUnknownIdIsNotFound() throws Exception {
        mockMvc.perform(delete(URL + "/987654321").cookie(alice.session()).with(csrf()))
                .andExpect(status().isNotFound());
    }

    // ── authentication and CSRF ─────────────────────────────────────────

    @Test
    void everyRouteRequiresAuthentication() throws Exception {
        mockMvc.perform(get(URL)).andExpect(status().isUnauthorized());
        mockMvc.perform(post(URL).with(csrf()).contentType(MediaType.APPLICATION_JSON)
                .content(body("USD", "BRL", today, "5"))).andExpect(status().isUnauthorized());
    }

    @Test
    void mutationsWithoutCsrfAreRejected() throws Exception {
        mockMvc.perform(post(URL).cookie(alice.session())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body("USD", "BRL", today, "5")))
                .andExpect(status().isForbidden());
        mockMvc.perform(delete(URL + "/1").cookie(alice.session()))
                .andExpect(status().isForbidden());
        mockMvc.perform(put(URL + "/1").cookie(alice.session())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"rate\": 1, \"version\": 0}"))
                .andExpect(status().isForbidden());
    }
}
