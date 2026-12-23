package com.finora.api.account;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.finora.api.AbstractIntegrationTest;
import com.finora.api.category.CategoryType;
import com.finora.api.common.MutableClock;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.YearMonth;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Primary;
import org.springframework.http.MediaType;
import tools.jackson.databind.JsonNode;

/**
 * The current balance of an account is the money that has moved by today: a
 * row dated later stays listed and forecast, and joins the balance on its day.
 * Every date comes from the injected clock, which only moves when told to.
 */
class AccountBalanceDateTest extends AbstractIntegrationTest {

    @TestConfiguration
    static class ClockConfig {
        @Bean
        @Primary
        MutableClock balanceDateTestClock() {
            return new MutableClock(Instant.parse("2026-12-10T12:00:00Z"));
        }
    }

    @Autowired
    private MutableClock clock;

    private TestUser user;
    private LocalDate today;

    @BeforeEach
    void setUp() throws Exception {
        today = LocalDate.now(clock);
        user = registerUser();
    }

    @Test
    void anIncomeDatedTomorrowIsForecastButNotYetInTheBalance() throws Exception {
        long account = account("Conta", "BRL", "100.00");
        income(account, "1000.00", today.plusDays(1));

        assertBalanceReadEverywhere(account, "100.00");

        List<JsonNode> recorded = actualTransactions(forecast());
        assertThat(recorded).hasSize(1);
        assertThat(recorded.get(0).get("amount").decimalValue()).isEqualByComparingTo("1000.00");
        assertThat(recorded.get(0).get("date").asString())
                .isEqualTo(today.plusDays(1).toString());
    }

    @Test
    void anExpenseDatedTodayIsAlreadyInTheBalance() throws Exception {
        long account = account("Conta", "BRL", "100.00");
        expense(account, "30.00", today);

        assertBalanceReadEverywhere(account, "70.00");
        assertThat(actualTransactions(forecast())).isEmpty();
    }

    @Test
    void aTransferMovesBothBalancesOnlyFromItsDate() throws Exception {
        long from = account("Origem", "BRL", "500.00");
        long to = account("Destino", "BRL", "100.00");

        transfer(from, to, "200.00", today.plusDays(1));
        assertThat(detailBalance(from)).isEqualByComparingTo("500.00");
        assertThat(detailBalance(to)).isEqualByComparingTo("100.00");
        assertThat(overviewBalances().get(from)).isEqualByComparingTo("500.00");
        assertThat(overviewBalances().get(to)).isEqualByComparingTo("100.00");

        transfer(from, to, "50.00", today);
        assertThat(detailBalance(from)).isEqualByComparingTo("450.00");
        assertThat(detailBalance(to)).isEqualByComparingTo("150.00");
        assertThat(overviewBalances().get(from)).isEqualByComparingTo("450.00");
        assertThat(overviewBalances().get(to)).isEqualByComparingTo("150.00");
    }

    @Test
    void eachCurrencyKeepsItsOwnBalanceUpToToday() throws Exception {
        long brl = account("Conta", "BRL", "100.00");
        long usd = account("Checking", "USD", "50.00");
        expense(brl, "10.00", today);
        income(brl, "1000.00", today.plusDays(1));
        income(usd, "5.00", today);
        expense(usd, "20.00", today.plusDays(1));

        assertThat(detailBalance(brl)).isEqualByComparingTo("90.00");
        assertThat(detailBalance(usd)).isEqualByComparingTo("55.00");
        assertByCurrency(read("/api/accounts/overview").at("/totals/byCurrency"), "amount",
                "90.00", "55.00");
        assertByCurrency(dashboard().at("/accountBalances/byCurrency"), "amount",
                "90.00", "55.00");
        assertByCurrency(forecast().get("byCurrency"), "openingBalance", "90.00", "55.00");
    }

    @Test
    void aFutureRowJoinsTheBalanceOnItsDayWithNoWrite() throws Exception {
        long account = account("Conta", "BRL", "100.00");
        income(account, "1000.00", today.plusDays(1));
        assertThat(detailBalance(account)).isEqualByComparingTo("100.00");

        clock.advance(Duration.ofDays(1));

        assertBalanceReadEverywhere(account, "1100.00");
        assertThat(actualTransactions(forecast())).isEmpty();
    }

    // ── what every consumer reads ────────────────────────────────────────────

    /** For a user whose only account is this BRL one. */
    private void assertBalanceReadEverywhere(long account, String expected) throws Exception {
        assertThat(detailBalance(account)).as("account detail").isEqualByComparingTo(expected);
        assertThat(overviewBalances().get(account)).as("overview")
                .isEqualByComparingTo(expected);
        assertThat(dashboard().at("/accountBalances/byCurrency/0/amount").decimalValue())
                .as("dashboard").isEqualByComparingTo(expected);
        assertThat(availableCash()).as("purchase analysis").isEqualByComparingTo(expected);
        assertThat(forecast().get("openingBalance").decimalValue()).as("forecast opening")
                .isEqualByComparingTo(expected);
    }

    private BigDecimal detailBalance(long account) throws Exception {
        return read("/api/accounts/" + account).get("currentBalance").decimalValue();
    }

    private Map<Long, BigDecimal> overviewBalances() throws Exception {
        Map<Long, BigDecimal> balances = new LinkedHashMap<>();
        read("/api/accounts/overview").get("accounts").forEach(node -> balances.put(
                node.get("id").asLong(), node.get("currentBalance").decimalValue()));
        return balances;
    }

    private JsonNode dashboard() throws Exception {
        return read("/api/dashboard?month=" + YearMonth.from(LocalDate.now(clock)));
    }

    private JsonNode forecast() throws Exception {
        return read("/api/forecast");
    }

    private BigDecimal availableCash() throws Exception {
        long item = create("/api/wishlist", """
                {"name": "Notebook", "priority": "MEDIUM"}
                """);
        create("/api/wishlist/" + item + "/options", """
                {"merchant": "Loja", "kind": "CASH", "basePrice": 10.00,
                 "shipping": 0, "fees": 0}
                """);
        return read("/api/wishlist/" + item + "/analysis")
                .at("/assumptions/availableCash").decimalValue();
    }

    private static List<JsonNode> actualTransactions(JsonNode forecast) {
        List<JsonNode> events = new ArrayList<>();
        forecast.get("events").forEach(event -> {
            if ("ACTUAL_TRANSACTION".equals(event.get("source").asString())) {
                events.add(event);
            }
        });
        return events;
    }

    private static void assertByCurrency(JsonNode groups, String field, String brl, String usd) {
        Map<String, BigDecimal> values = new LinkedHashMap<>();
        groups.forEach(group -> values.put(
                group.get("currency").asString(), group.get(field).decimalValue()));
        assertThat(values).containsOnlyKeys("BRL", "USD");
        assertThat(values.get("BRL")).isEqualByComparingTo(brl);
        assertThat(values.get("USD")).isEqualByComparingTo(usd);
    }

    // ── data, through the public API ─────────────────────────────────────────

    private long account(String name, String currency, String opening) throws Exception {
        return create("/api/accounts", """
                {"name": "%s", "type": "CHECKING", "openingBalance": %s, "currency": "%s"}
                """.formatted(name, opening, currency));
    }

    private void income(long account, String amount, LocalDate date) throws Exception {
        transaction("INCOME", "Salário", account, amount, date);
    }

    private void expense(long account, String amount, LocalDate date) throws Exception {
        transaction("EXPENSE", "Assinaturas", account, amount, date);
    }

    /** There is no transfer entity: it is recorded as an expense and an income. */
    private void transfer(long from, long to, String amount, LocalDate date) throws Exception {
        expense(from, amount, date);
        income(to, amount, date);
    }

    private void transaction(String type, String category, long account, String amount,
                             LocalDate date) throws Exception {
        create("/api/transactions", """
                {"type": "%s", "amount": %s, "description": "%s", "date": "%s",
                 "categoryId": %d, "accountId": %d, "paymentMethod": "BANK_TRANSFER"}
                """.formatted(type, amount, category, date,
                categoryId(user, category, CategoryType.valueOf(type)), account));
    }

    private long create(String path, String body) throws Exception {
        String response = mockMvc.perform(post(path)
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isCreated())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        return objectMapper.readTree(response).get("id").asLong();
    }

    private JsonNode read(String path) throws Exception {
        return objectMapper.readTree(mockMvc.perform(get(path).cookie(user.session()))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8));
    }
}
