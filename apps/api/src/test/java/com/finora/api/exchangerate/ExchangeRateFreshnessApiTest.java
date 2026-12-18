package com.finora.api.exchangerate;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.finora.api.AbstractIntegrationTest;
import com.finora.api.common.money.CurrencyCode;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.LocalDate;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.ResultActions;

/**
 * Freshness of a quotation in the ledger answer: {@code ageDays} is
 * {@code today - rateDate} by the injected {@link Clock} (never below 0) and
 * {@code freshness} follows {@link RatePolicy} (FRESH, STALE, WITHHELD) on
 * every route that returns an exchange rate.
 *
 * <p>Dates come from the business clock, never from the calendar.
 */
class ExchangeRateFreshnessApiTest extends AbstractIntegrationTest {

    private static final String URL = "/api/exchange-rates";

    @Autowired
    private Clock clock;

    @Autowired
    private ExchangeRateRepository rates;

    private LocalDate today;
    private TestUser owner;

    @BeforeEach
    void anOwner() throws Exception {
        today = LocalDate.now(clock);
        owner = registerUser("Titular");
    }

    private ResultActions createDaysAgo(int daysAgo) throws Exception {
        return mockMvc.perform(post(URL)
                .cookie(owner.session()).with(csrf())
                .contentType(MediaType.APPLICATION_JSON)
                .content("""
                        {"from": "USD", "to": "BRL", "rateDate": "%s", "rate": 5.1}
                        """.formatted(today.minusDays(daysAgo))));
    }

    private void assertCreated(int daysAgo, String freshness) throws Exception {
        createDaysAgo(daysAgo)
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.ageDays").value(daysAgo))
                .andExpect(jsonPath("$.freshness").value(freshness));
    }

    @Test
    void sevenDaysOldIsFresh() throws Exception {
        assertCreated(7, "FRESH");
    }

    @Test
    void eightDaysOldIsStale() throws Exception {
        assertCreated(8, "STALE");
    }

    @Test
    void thirtyDaysOldIsStillOnlyStale() throws Exception {
        assertCreated(30, "STALE");
    }

    @Test
    void thirtyOneDaysOldIsWithheld() throws Exception {
        assertCreated(31, "WITHHELD");
    }

    @Test
    void aRateDatedToday_hasAgeZeroAndIsFresh() throws Exception {
        assertCreated(0, "FRESH");
    }

    @Test
    void aRateDatedAfterTodayClampsToAgeZeroAndIsFresh() throws Exception {
        // The API refuses a future date on create, so the row goes in through the repository.
        ExchangeRate future = rates.saveAndFlush(new ExchangeRate(owner.id(), CurrencyCode.USD,
                CurrencyCode.BRL, today.plusDays(3), new BigDecimal("5.1"), RateSource.MANUAL));

        mockMvc.perform(get(URL + "/" + future.getId()).cookie(owner.session()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.ageDays").value(0))
                .andExpect(jsonPath("$.freshness").value("FRESH"));
        mockMvc.perform(get(URL).cookie(owner.session()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.content[0].ageDays").value(0))
                .andExpect(jsonPath("$.content[0].freshness").value("FRESH"));
    }

    @Test
    void listAndGetReturnTheSameFieldsForTheSameRow() throws Exception {
        String json = createDaysAgo(8).andExpect(status().isCreated())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        long id = objectMapper.readTree(json).get("id").asLong();

        mockMvc.perform(get(URL + "/" + id).cookie(owner.session()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.ageDays").value(8))
                .andExpect(jsonPath("$.freshness").value("STALE"));
        mockMvc.perform(get(URL).cookie(owner.session()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.content.length()").value(1))
                .andExpect(jsonPath("$.content[0].id").value(id))
                .andExpect(jsonPath("$.content[0].ageDays").value(8))
                .andExpect(jsonPath("$.content[0].freshness").value("STALE"));
    }

    @Test
    void updateResponseCarriesTheFieldsToo() throws Exception {
        String json = createDaysAgo(31).andExpect(status().isCreated())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        long id = objectMapper.readTree(json).get("id").asLong();

        mockMvc.perform(put(URL + "/" + id)
                        .cookie(owner.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"rate\": 5.2, \"version\": 0}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.ageDays").value(31))
                .andExpect(jsonPath("$.freshness").value("WITHHELD"));
    }
}
