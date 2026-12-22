package com.finora.api.insight;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.finora.api.AbstractIntegrationTest;
import com.finora.api.account.Account;
import com.finora.api.account.AccountRepository;
import com.finora.api.account.AccountType;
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
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import tools.jackson.databind.JsonNode;

/**
 * The month's expenses the insights speak of are the dashboard's: ledger
 * transactions plus card charges (active installments and net adjustments of the
 * invoice month), never the invoice payment.
 *
 * <p>Every date comes from the injected {@link Clock}. The card closes on day 27,
 * so a purchase on the first day of a month lands on that month's invoice.
 */
class InsightCardExpenseTest extends AbstractIntegrationTest {

    @Autowired
    private ExchangeRateRepository rates;

    @Autowired
    private AccountRepository accounts;

    @Autowired
    private Clock clock;

    private LocalDate today;
    private YearMonth month;
    private YearMonth previous;
    private TestUser user;

    @BeforeEach
    void setUp() throws Exception {
        today = LocalDate.now(clock);
        month = YearMonth.from(today);
        previous = month.minusMonths(1);
        user = registerUser();
    }

    // ── Fixtures ─────────────────────────────────────────────────────────────

    private JsonNode read(TestUser owner, String path) throws Exception {
        String body = mockMvc.perform(get(path)
                        .cookie(owner.session()).param("month", month.toString()))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        return objectMapper.readTree(body);
    }

    private JsonNode insights(TestUser owner) throws Exception {
        return read(owner, "/api/insights");
    }

    private static JsonNode find(JsonNode response, String type) {
        for (JsonNode insight : response.get("insights")) {
            if (insight.get("type").asString().equals(type)) {
                return insight;
            }
        }
        return null;
    }

    private static List<String> strings(JsonNode array) {
        List<String> values = new ArrayList<>();
        array.forEach(node -> values.add(node.asString()));
        return values;
    }

    private static BigDecimal amount(JsonNode insight) {
        return insight.get("amount").decimalValue();
    }

    private static boolean complete(JsonNode response) {
        return response.at("/aggregateCoverage/complete").asBoolean();
    }

    private void expense(TestUser owner, String categoryName, String amount, YearMonth when,
            CurrencyCode currency) throws Exception {
        mockMvc.perform(post("/api/transactions")
                        .cookie(owner.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"type": "EXPENSE", "amount": %s, "description": "Despesa",
                                 "date": "%s", "categoryId": %d, "currency": "%s"}
                                """.formatted(amount, when.atDay(1),
                                categoryId(owner, categoryName, CategoryType.EXPENSE),
                                currency.name())))
                .andExpect(status().isCreated());
    }

    private long card(TestUser owner, CurrencyCode currency) throws Exception {
        String response = mockMvc.perform(post("/api/credit-cards")
                        .cookie(owner.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name": "Cartão %s", "brand": "VISA", "creditLimit": 20000,
                                 "closingDay": 27, "dueDay": 28, "currency": "%s"}
                                """.formatted(currency.name(), currency.name())))
                .andExpect(status().isCreated())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        return objectMapper.readTree(response).get("id").asLong();
    }

    private void purchase(TestUser owner, long cardId, String categoryName, String total,
            YearMonth when, int installments) throws Exception {
        mockMvc.perform(post("/api/credit-cards/{id}/purchases", cardId)
                        .cookie(owner.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"description": "Compra", "categoryId": %d, "purchaseDate": "%s",
                                 "totalAmount": %s, "installmentCount": %d}
                                """.formatted(
                                categoryId(owner, categoryName, CategoryType.EXPENSE),
                                when.atDay(1), total, installments)))
                .andExpect(status().isCreated());
    }

    private long invoiceOf(TestUser owner, long cardId, YearMonth reference) throws Exception {
        for (JsonNode invoice : read(owner, "/api/credit-cards/" + cardId + "/invoices")) {
            if (invoice.get("referenceMonth").asString().startsWith(reference.toString())) {
                return invoice.get("id").asLong();
            }
        }
        throw new AssertionError("no invoice for " + reference);
    }

    /** A credit without a category on the month's invoice. */
    private void refund(TestUser owner, long cardId, String value) throws Exception {
        mockMvc.perform(post("/api/credit-cards/{c}/invoices/{i}/adjustments",
                        cardId, invoiceOf(owner, cardId, month))
                        .cookie(owner.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"kind": "REFUND", "description": "Estorno", "amount": %s}
                                """.formatted(value)))
                .andExpect(status().isCreated());
    }

    private void pay(TestUser owner, long cardId, String value) throws Exception {
        Account account = accounts.save(new Account(owner.id(), "Conta", AccountType.CHECKING,
                new BigDecimal("5000.00"), 0, CurrencyCode.BRL));
        mockMvc.perform(post("/api/credit-cards/{c}/invoices/{i}/payments",
                        cardId, invoiceOf(owner, cardId, month))
                        .cookie(owner.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"accountId": %d, "amount": %s, "paidOn": "%s"}
                                """.formatted(account.getId(), value, today)))
                .andExpect(status().isCreated());
    }

    private void usdRate(TestUser owner, LocalDate date, String value) {
        rates.saveAndFlush(new ExchangeRate(owner.id(), CurrencyCode.USD, CurrencyCode.BRL, date,
                new BigDecimal(value), RateSource.MANUAL));
    }

    // ── Card charges are expenses of the month ───────────────────────────────

    @Test
    void cardSpendingThatDilutesACategoryKeepsDominanceSilent() throws Exception {
        // Ledger only, Alimentação would be 60%.
        expense(user, "Alimentação", "300.00", month, CurrencyCode.BRL);
        expense(user, "Lazer", "200.00", month, CurrencyCode.BRL);
        long card = card(user, CurrencyCode.BRL);
        purchase(user, card, "Compras", "350.00", month, 1);
        purchase(user, card, "Transporte", "300.00", month, 1);

        JsonNode response = insights(user);

        // 350 of 1 150 is the largest share: 30%.
        assertThat(find(response, "CATEGORY_DOMINANT")).isNull();
        assertThat(complete(response)).isTrue();
    }

    @Test
    void aCategoryDominantOnlyThroughCardChargesIsAnnounced() throws Exception {
        expense(user, "Alimentação", "100.00", month, CurrencyCode.BRL);
        expense(user, "Lazer", "100.00", month, CurrencyCode.BRL);
        expense(user, "Transporte", "100.00", month, CurrencyCode.BRL);
        // Only this month's installment of the three counts.
        purchase(user, card(user, CurrencyCode.BRL), "Compras", "2700.00", month, 3);

        JsonNode dominant = find(insights(user), "CATEGORY_DOMINANT");

        assertThat(dominant).isNotNull();
        assertThat(dominant.get("message").asString()).contains("Compras", "75%");
        assertThat(amount(dominant)).isEqualByComparingTo("900.00");
    }

    @Test
    void growthCausedByTheCardAloneIsAnnounced() throws Exception {
        expense(user, "Alimentação", "1000.00", previous, CurrencyCode.BRL);
        expense(user, "Alimentação", "1000.00", month, CurrencyCode.BRL);
        purchase(user, card(user, CurrencyCode.BRL), "Compras", "500.00", month, 1);

        JsonNode growth = find(insights(user), "EXPENSE_INCREASE");

        assertThat(growth).isNotNull();
        assertThat(growth.get("message").asString()).contains("50%");
        assertThat(amount(growth)).isEqualByComparingTo("500.00");
    }

    // ── Foreign cards ────────────────────────────────────────────────────────

    private void foreignCardMonth() throws Exception {
        expense(user, "Alimentação", "500.00", previous, CurrencyCode.BRL);
        expense(user, "Alimentação", "100.00", month, CurrencyCode.BRL);
        purchase(user, card(user, CurrencyCode.USD), "Compras", "100.00", month, 1);
    }

    @Test
    void aForeignCardChargeIsConvertedIntoTheMonth() throws Exception {
        foreignCardMonth();
        usdRate(user, today, "5.00");

        JsonNode response = insights(user);

        // 100 + 100 USD x 5 = 600 against 500.
        JsonNode growth = find(response, "EXPENSE_INCREASE");
        assertThat(growth).isNotNull();
        assertThat(amount(growth)).isEqualByComparingTo("100.00");
        JsonNode dominant = find(response, "CATEGORY_DOMINANT");
        assertThat(dominant).isNotNull();
        assertThat(dominant.get("message").asString()).contains("Compras", "83%");
        assertThat(amount(dominant)).isEqualByComparingTo("500.00");
        assertThat(complete(response)).isTrue();
    }

    @Test
    void aForeignCardChargeWithoutARateWithholdsTheRulesAndNamesTheCurrency() throws Exception {
        foreignCardMonth();

        JsonNode response = insights(user);

        assertThat(find(response, "EXPENSE_INCREASE")).isNull();
        assertThat(find(response, "CATEGORY_DOMINANT")).isNull();
        assertThat(strings(response.at("/aggregateCoverage/unavailableRules")))
                .contains("EXPENSE_INCREASE", "CATEGORY_DOMINANT");
        assertThat(strings(response.at("/aggregateCoverage/missingCurrencies")))
                .containsExactly("USD");
    }

    // ── Payments, the dashboard and net credits ──────────────────────────────

    @Test
    void anInvoicePaymentIsNeverASecondExpense() throws Exception {
        expense(user, "Alimentação", "100.00", previous, CurrencyCode.BRL);
        expense(user, "Alimentação", "100.00", month, CurrencyCode.BRL);
        long card = card(user, CurrencyCode.BRL);
        purchase(user, card, "Compras", "900.00", month, 1);
        JsonNode before = insights(user);

        pay(user, card, "900.00");
        JsonNode after = insights(user);

        assertThat(amount(find(after, "EXPENSE_INCREASE"))).isEqualByComparingTo("900.00");
        assertThat(amount(find(after, "CATEGORY_DOMINANT"))).isEqualByComparingTo("900.00");
        assertThat(find(after, "EXPENSE_INCREASE")).isEqualTo(find(before, "EXPENSE_INCREASE"));
        assertThat(find(after, "CATEGORY_DOMINANT")).isEqualTo(find(before, "CATEGORY_DOMINANT"));
    }

    @Test
    void theMonthTotalIsTheDashboardsConvertedExpense() throws Exception {
        usdRate(user, previous.atDay(1), "4.8765");
        usdRate(user, month.atDay(1), "5.1234");
        expense(user, "Alimentação", "100.00", previous, CurrencyCode.BRL);
        expense(user, "Lazer", "7.77", previous, CurrencyCode.USD);
        expense(user, "Lazer", "10.33", month, CurrencyCode.USD);
        purchase(user, card(user, CurrencyCode.USD), "Compras", "100.00", month, 3);

        JsonNode dashboard = read(user, "/api/dashboard");
        JsonNode growth = find(insights(user), "EXPENSE_INCREASE");

        assertThat(growth).isNotNull();
        assertThat(amount(growth)).isEqualByComparingTo(
                dashboard.at("/expense/converted/amount").decimalValue().subtract(
                        dashboard.at("/previousMonthExpense/converted/amount").decimalValue()));
    }

    @Test
    void aNetCreditNeverYieldsAShareAboveOneHundredPercent() throws Exception {
        expense(user, "Alimentação", "1000.00", month, CurrencyCode.BRL);
        long card = card(user, CurrencyCode.BRL);
        purchase(user, card, "Alimentação", "600.00", month, 1);
        refund(user, card, "600.00");

        JsonNode dominant = find(insights(user), "CATEGORY_DOMINANT");

        // Alimentação is 1 600 of a net month of 1 000.
        assertThat(dominant).isNotNull();
        assertThat(dominant.get("message").asString()).contains(" 100%");
        assertThat(amount(dominant)).isEqualByComparingTo("1600.00");
    }

    @Test
    void aMonthCreditedDownToZeroHasNoDominantCategory() throws Exception {
        long card = card(user, CurrencyCode.BRL);
        purchase(user, card, "Compras", "600.00", month, 1);
        refund(user, card, "600.00");

        JsonNode response = insights(user);

        assertThat(find(response, "CATEGORY_DOMINANT")).isNull();
        assertThat(complete(response)).isTrue();
    }

    // ── Ownership ────────────────────────────────────────────────────────────

    @Test
    void anotherOwnersCardNeverReachesMyInsights() throws Exception {
        expense(user, "Alimentação", "1000.00", previous, CurrencyCode.BRL);
        expense(user, "Alimentação", "1000.00", month, CurrencyCode.BRL);
        TestUser other = registerUser();
        purchase(other, card(other, CurrencyCode.BRL), "Compras", "5000.00", month, 1);

        JsonNode response = insights(user);

        assertThat(find(response, "EXPENSE_INCREASE")).isNull();
        assertThat(find(response, "CATEGORY_DOMINANT").get("message").asString())
                .contains("Alimentação", "100%");
    }
}
