package com.finora.api.report;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.finora.api.AbstractIntegrationTest;
import com.finora.api.category.CategoryType;
import com.finora.api.common.money.CurrencyCode;
import com.finora.api.exchangerate.ExchangeRate;
import com.finora.api.exchangerate.ExchangeRateRepository;
import com.finora.api.exchangerate.RateSource;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.LocalDate;
import java.time.YearMonth;
import java.util.Map;
import java.util.TreeMap;
import org.junit.jupiter.api.BeforeEach;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.ResultActions;
import tools.jackson.databind.JsonNode;

/**
 * Shared fixtures of the annual report tests. Every date comes from the injected
 * business {@link Clock} (never the calendar) and every flow lives in the year
 * before the current one, so it is in the past whatever day the suite runs.
 * Data is synthetic and created through the public API, except quotations, which
 * are written straight to the ledger (the same way the dashboard tests do).
 */
abstract class AnnualReportSupport extends AbstractIntegrationTest {

    @Autowired
    private ExchangeRateRepository rates;

    @Autowired
    private Clock clock;

    protected LocalDate today;
    protected int year;
    protected TestUser alice;
    protected TestUser bruno;
    protected Long salary;
    protected Long food;
    protected Long leisure;

    @BeforeEach
    void twoOwners() throws Exception {
        today = LocalDate.now(clock);
        year = today.getYear() - 1;
        alice = registerUser("Alice");
        bruno = registerUser("Bruno");
        salary = categoryId(alice, "Salário", CategoryType.INCOME);
        food = categoryId(alice, "Alimentação", CategoryType.EXPENSE);
        leisure = categoryId(alice, "Lazer", CategoryType.EXPENSE);
    }

    protected LocalDate on(int month, int day) {
        return LocalDate.of(year, month, day);
    }

    protected void rate(TestUser owner, CurrencyCode from, CurrencyCode to, LocalDate date,
            String rate) {
        rates.saveAndFlush(new ExchangeRate(owner.id(), from, to, date, new BigDecimal(rate),
                RateSource.MANUAL));
    }

    protected void transaction(TestUser owner, String type, String amount, LocalDate date,
            Long categoryId, String currency) throws Exception {
        mockMvc.perform(post("/api/transactions")
                        .cookie(owner.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"type": "%s", "amount": %s, "description": "Teste",
                                 "date": "%s", "categoryId": %d, "currency": "%s"}
                                """.formatted(type, amount, date, categoryId, currency)))
                .andExpect(status().isCreated());
    }

    protected Long newCategory(TestUser owner, String name, CategoryType type) throws Exception {
        String body = mockMvc.perform(post("/api/categories")
                        .cookie(owner.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name": "%s", "type": "%s"}
                                """.formatted(name, type)))
                .andExpect(status().isCreated())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        return objectMapper.readTree(body).get("id").asLong();
    }

    /**
     * A USD card with one purchase of 100.00 in June of the report year (category
     * "Compras") and one 10.00 refund with no category. Returns the invoice month.
     */
    protected YearMonth usdCardWithAnUncategorizedRefund(TestUser owner) throws Exception {
        String card = mockMvc.perform(post("/api/credit-cards")
                        .cookie(owner.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name": "Cartão USD", "brand": "VISA", "creditLimit": 10000.00,
                                 "closingDay": 5, "dueDay": 12, "currency": "USD",
                                 "lastFourDigits": "1234"}
                                """))
                .andExpect(status().isCreated())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        long cardId = objectMapper.readTree(card).get("id").asLong();
        mockMvc.perform(post("/api/credit-cards/{id}/purchases", cardId)
                        .cookie(owner.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"description": "Compra", "categoryId": %d,
                                 "purchaseDate": "%s", "totalAmount": 100.00,
                                 "installmentCount": 1}
                                """.formatted(categoryId(owner, "Compras", CategoryType.EXPENSE),
                                on(6, 10))))
                .andExpect(status().isCreated());
        String invoices = mockMvc.perform(
                        get("/api/credit-cards/{id}/invoices", cardId).cookie(owner.session()))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        JsonNode invoice = objectMapper.readTree(invoices).get(0);
        mockMvc.perform(post("/api/credit-cards/{c}/invoices/{i}/adjustments",
                        cardId, invoice.get("id").asLong())
                        .cookie(owner.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"kind": "REFUND", "description": "Estorno", "amount": 10.00}
                                """))
                .andExpect(status().isCreated());
        return YearMonth.parse(invoice.get("referenceMonth").asString().substring(0, 7));
    }

    // ── requests ────────────────────────────────────────────────────────

    protected ResultActions reportRequest(TestUser owner, Object yearParam) throws Exception {
        return mockMvc.perform(get("/api/reports/annual").cookie(owner.session())
                .param("year", String.valueOf(yearParam)));
    }

    protected JsonNode report(TestUser owner) throws Exception {
        String body = reportRequest(owner, year)
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        return objectMapper.readTree(body);
    }

    protected ResultActions csvRequest(TestUser owner, Object yearParam) throws Exception {
        return mockMvc.perform(get("/api/reports/annual.csv").cookie(owner.session())
                .param("year", String.valueOf(yearParam)));
    }

    protected String csv(TestUser owner) throws Exception {
        return csvRequest(owner, year)
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
    }

    // ── reading the JSON ────────────────────────────────────────────────

    protected static JsonNode month(JsonNode report, int month) {
        return report.get("months").get(month - 1);
    }

    /** The category entry of a month, found by name and type; fails when absent. */
    protected static JsonNode category(JsonNode report, int month, String name, String type) {
        for (JsonNode entry : month(report, month).get("byCategory")) {
            if (name.equals(entry.get("categoryName").asString())
                    && type.equals(entry.get("type").asString())) {
                return entry;
            }
        }
        throw new AssertionError("no category " + name + "/" + type + " in month " + month);
    }

    /** The native item of a category in one currency; fails when absent. */
    protected static JsonNode cell(JsonNode category, String currency) {
        for (JsonNode item : category.get("nativeByCurrency")) {
            if (currency.equals(item.get("currency").asString())) {
                return item;
            }
        }
        throw new AssertionError("no " + currency + " cell in " + category);
    }

    protected static BigDecimal amount(JsonNode node) {
        return node.decimalValue();
    }

    /** True when a {@code converted} carries no amount (JSON null, never a number). */
    protected static boolean hasNoAmount(JsonNode converted) {
        JsonNode amount = converted.get("amount");
        return amount == null || amount.isNull();
    }

    /**
     * Per currency, the native sum of the categories equals {@code totals}
     * exactly, for every month and both sides of the ledger: the rule of design 5.5
     * that holds without any rounding.
     */
    protected static void assertNativeSumsAreExact(JsonNode report) {
        for (JsonNode month : report.get("months")) {
            for (String side : new String[] {"INCOME", "EXPENSE"}) {
                Map<String, BigDecimal> fromCategories = new TreeMap<>();
                for (JsonNode category : month.get("byCategory")) {
                    if (!side.equals(category.get("type").asString())) {
                        continue;
                    }
                    for (JsonNode item : category.get("nativeByCurrency")) {
                        fromCategories.merge(item.get("currency").asString(),
                                amount(item.get("amount")), BigDecimal::add);
                    }
                }
                Map<String, BigDecimal> fromTotals = new TreeMap<>();
                for (JsonNode entry : month.get("totals").get(side.toLowerCase())
                        .get("byCurrency")) {
                    fromTotals.put(entry.get("currency").asString(), amount(entry.get("amount")));
                }
                assertThat(fromCategories.keySet())
                        .as("currencies, month %s %s", month.get("month"), side)
                        .isEqualTo(fromTotals.keySet());
                fromTotals.forEach((currency, expected) -> assertThat(fromCategories.get(currency))
                        .as("%s, month %s %s", currency, month.get("month"), side)
                        .isEqualByComparingTo(expected));
            }
        }
    }
}
