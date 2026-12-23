package com.finora.api.account;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;

import com.finora.api.AbstractIntegrationTest;
import com.finora.api.category.CategoryType;
import com.finora.api.common.MutableClock;
import com.finora.api.common.money.CurrencyCode;
import com.finora.api.exchangerate.ExchangeRate;
import com.finora.api.exchangerate.ExchangeRateRepository;
import com.finora.api.exchangerate.RateSource;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.YearMonth;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Primary;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import tools.jackson.databind.JsonNode;

/**
 * A card payment dated ahead settles the invoice at once, but the money leaves
 * the account only on its day: until then it is forecast, not spent. Every date
 * comes from the injected clock, which only moves when told to.
 */
class AccountBalanceFuturePaymentTest extends AbstractIntegrationTest {

    /** Five days before the invoice of this card is due, on the 30th. */
    private static final Instant START = Instant.parse("2026-12-23T12:00:00Z");

    private static final DateTimeFormatter BR_DATE = DateTimeFormatter.ofPattern("dd/MM/yyyy");

    @TestConfiguration
    static class ClockConfig {
        @Bean
        @Primary
        MutableClock futurePaymentTestClock() {
            return new MutableClock(START);
        }
    }

    @Autowired
    private MutableClock clock;

    @Autowired
    private ExchangeRateRepository rates;

    private TestUser user;
    private LocalDate today;
    private LocalDate due;
    private long account;
    private Card card;

    @BeforeEach
    void anInvoiceOfNineHundredDueInSevenDays() throws Exception {
        clock.advance(Duration.between(clock.instant(), START));
        today = LocalDate.now(clock);
        due = today.plusDays(7);
        user = registerUser();
        account = account("Conta", "BRL", "7600.00");
        card = card("Nubank", "BRL", account, "900.00");
    }

    // ── the balance ──────────────────────────────────────────────────────────

    @Test
    void theMoneyLeavesTheBalanceOnThePaymentDayAndNotBefore() throws Exception {
        pay(card, account, "900.00", due);

        assertBalanceReadEverywhere("7600.00");
        assertClosing("6700.00");

        advanceTo(due.minusDays(1));
        assertBalanceReadEverywhere("7600.00");

        advanceTo(due);
        assertBalanceReadEverywhere("6700.00");
        assertClosing("6700.00");
        assertThat(paymentEvents(forecast("days=30"))).isEmpty();

        advanceTo(due.plusDays(1));
        assertBalanceReadEverywhere("6700.00");
    }

    @Test
    void theInvoiceIsPaidAndTheLimitFreeAsSoonAsThePaymentIsRecorded() throws Exception {
        pay(card, account, "900.00", due);

        assertThat(outstanding(card)).isEqualByComparingTo("0");
        assertThat(read("/api/credit-cards/" + card.id()).at("/limit/usedLimit").decimalValue())
                .isEqualByComparingTo("0");
    }

    @ParameterizedTest
    @ValueSource(ints = {0, 7, 8})
    void aReversedPaymentGivesTheMoneyBackOnceBeforeAndAfterItsDay(int daysLater)
            throws Exception {
        long payment = pay(card, account, "900.00", due);
        advanceTo(today.plusDays(daysLater));

        send(post("/api/credit-cards/%d/invoices/%d/payments/%d/reverse"
                .formatted(card.id(), card.invoiceId(), payment)), null, 200);

        assertBalanceReadEverywhere("7600.00");
        assertThat(outstanding(card)).isEqualByComparingTo("900.00");
        JsonNode forecast = forecast("days=30");
        assertThat(paymentEvents(forecast)).isEmpty();
        assertThat(events(forecast, "CARD_INVOICE")).hasSize(1);
        assertThat(forecast.get("closingBalance").decimalValue()).isEqualByComparingTo("6700.00");
    }

    // ── the forecast ─────────────────────────────────────────────────────────

    @Test
    void aPaymentAheadIsOneForecastEventOnItsDay() throws Exception {
        String invoice = events(forecast("days=30"), "CARD_INVOICE").getFirst()
                .get("description").asString();
        pay(card, account, "900.00", due);

        JsonNode forecast = forecast("days=30");

        assertThat(forecast.get("events")).hasSize(1);
        JsonNode event = forecast.get("events").get(0);
        assertThat(event.get("source").asString()).isEqualTo("CARD_INVOICE_PAYMENT");
        assertThat(event.get("date").asString()).isEqualTo(due.toString());
        assertThat(event.get("dueDate").asString()).isEqualTo(due.toString());
        assertThat(event.get("dueStatus").asString()).isEqualTo("AHEAD");
        assertThat(event.get("description").asString())
                .isEqualTo("Pagamento da " + invoice.replaceFirst("^Fatura", "fatura"));
        assertThat(event.get("amount").decimalValue()).isEqualByComparingTo("-900.00");
        assertThat(event.get("currency").asString()).isEqualTo("BRL");
        assertThat(event.get("accountId").asLong()).isEqualTo(account);
        assertThat(event.get("accountName").asString()).isEqualTo("Conta");
        assertThat(event.get("unassigned").asBoolean()).isFalse();
        assertThat(event.get("invoiceId").asLong()).isEqualTo(card.invoiceId());
        assertThat(event.get("creditCardId").asLong()).isEqualTo(card.id());
        assertThat(event.get("commitmentId").isNull()).isTrue();
        assertThat(event.get("transactionId").isNull()).isTrue();
        assertThat(event.get("scheduledDate").isNull()).isTrue();
        assertThat(event.get("likelyRecorded").asBoolean()).isFalse();
        assertThat(event.get("balanceAfter").decimalValue()).isEqualByComparingTo("6700.00");
        assertThat(forecast.get("projectedInvoiceOutflows").decimalValue())
                .isEqualByComparingTo("900.00");
        assertThat(forecast.get("projectedAccountExpenses").decimalValue())
                .isEqualByComparingTo("0");
    }

    @Test
    void aPartialPaymentAheadLeavesTheRestOnTheInvoice() throws Exception {
        LocalDate paidOn = today.plusDays(5);
        pay(card, account, "400.00", paidOn);

        assertBalanceReadEverywhere("7600.00");
        JsonNode forecast = forecast("days=30");
        assertThat(forecast.get("events")).extracting(
                        event -> event.get("source").asString(),
                        event -> event.get("date").asString(),
                        event -> event.get("balanceAfter").asDouble())
                .containsExactly(
                        org.assertj.core.groups.Tuple.tuple(
                                "CARD_INVOICE_PAYMENT", paidOn.toString(), 7200.0),
                        org.assertj.core.groups.Tuple.tuple(
                                "CARD_INVOICE", due.toString(), 6700.0));

        advanceTo(paidOn);
        assertBalanceReadEverywhere("7200.00");
        assertClosing("6700.00");
    }

    @Test
    void aPaymentAfterTheHorizonShowsNeitherItselfNorThePartItPaid() throws Exception {
        pay(card, account, "400.00", today.plusDays(10));

        JsonNode forecast = forecast("days=7");

        assertThat(forecast.get("events")).hasSize(1);
        assertThat(forecast.at("/events/0/source").asString()).isEqualTo("CARD_INVOICE");
        assertThat(forecast.at("/events/0/amount").decimalValue())
                .isEqualByComparingTo("-500.00");
        assertThat(forecast.get("closingBalance").decimalValue()).isEqualByComparingTo("7100.00");
    }

    @Test
    void eachPaymentMovesOnlyItsOwnCurrency() throws Exception {
        long dollars = account("Checking", "USD", "500.00");
        Card dollarCard = card("Visa", "USD", dollars, "100.00");
        pay(card, account, "900.00", due);
        pay(dollarCard, dollars, "100.00", due.minusDays(1));

        JsonNode forecast = forecast("days=30");

        assertThat(paymentEvents(forecast)).extracting(
                        event -> event.get("currency").asString(),
                        event -> event.get("accountId").asLong(),
                        event -> event.get("amount").asDouble(),
                        event -> event.get("balanceAfter").asDouble())
                .containsExactly(
                        org.assertj.core.groups.Tuple.tuple("USD", dollars, -100.0, 400.0),
                        org.assertj.core.groups.Tuple.tuple("BRL", account, -900.0, 6700.0));
        assertThat(detailBalance(account)).isEqualByComparingTo("7600.00");
        assertThat(detailBalance(dollars)).isEqualByComparingTo("500.00");

        advanceTo(due.minusDays(1));
        assertThat(detailBalance(account)).isEqualByComparingTo("7600.00");
        assertThat(detailBalance(dollars)).isEqualByComparingTo("400.00");
    }

    @Test
    void theAccountFilterKeepsOnlyThatAccountsPayments() throws Exception {
        long other = account("Outra", "BRL", "1000.00");
        pay(card, account, "400.00", due);
        pay(card, other, "500.00", due);

        JsonNode forecast = forecast("days=30&accountId=" + other);

        assertThat(forecast.get("events")).hasSize(1);
        assertThat(forecast.at("/events/0/accountId").asLong()).isEqualTo(other);
        assertThat(forecast.at("/events/0/amount").decimalValue())
                .isEqualByComparingTo("-500.00");
        assertThat(forecast.get("closingBalance").decimalValue()).isEqualByComparingTo("500.00");
    }

    @Test
    void anArchivedAccountsPaymentNeverMovesTheForecast() throws Exception {
        long other = account("Antiga", "BRL", "1000.00");
        pay(card, other, "900.00", due);
        archive(other, "Antiga", "1000.00");

        JsonNode forecast = forecast("days=30");

        assertThat(forecast.get("events")).isEmpty();
        assertThat(forecast.get("openingBalance").decimalValue()).isEqualByComparingTo("7600.00");
        assertThat(forecast.get("closingBalance").decimalValue()).isEqualByComparingTo("7600.00");
    }

    @Test
    void anotherUsersPaymentNeverReachesMyForecast() throws Exception {
        pay(card, account, "900.00", due);

        user = registerUser();
        account("Minha", "BRL", "10.00");

        assertThat(forecast("days=30").get("events")).isEmpty();
    }

    // ── "Posso comprar isso?" and "Compra viável" ────────────────────────────

    @Test
    void aPurchaseThatThePaymentAheadWouldNotLeaveRoomForIsNotSafe() throws Exception {
        reserve("0");
        long item = item("Notebook", "7000.00");
        pay(card, account, "900.00", due);

        JsonNode body = read("/api/wishlist/" + item + "/analysis");

        assertThat(body.at("/assumptions/availableCash").decimalValue())
                .isEqualByComparingTo("7600.00");
        assertThat(body.at("/options/0/safe").asBoolean()).isFalse();
        assertThat(body.at("/options/0/issues/0/code").asString()).isEqualTo("UPCOMING_EXPENSES");
        assertThat(body.at("/options/0/issues/0/message").asString())
                .contains("até " + due.format(BR_DATE));
        assertThat(body.at("/recommendation/type").asString()).isEqualTo("WAIT");
        // 7000 up front against a lowest point of 6700.
        assertThat(body.at("/recommendation/requiredAdditionalCash").decimalValue())
                .isEqualByComparingTo("300.00");
        assertThat(viable()).isEmpty();
    }

    @Test
    void aPaymentAheadInAnotherCurrencyIsConvertedAsTheCashIs() throws Exception {
        reserve("0");
        long dollars = account("Checking", "USD", "1000.00");
        Card dollarCard = card("Visa", "USD", dollars, "100.00");
        rates.saveAndFlush(new ExchangeRate(user.id(), CurrencyCode.USD, CurrencyCode.BRL, today,
                new BigDecimal("5.00"), RateSource.MANUAL));
        // 7600 reais and 1000 dollars at 5.
        long item = item("Carro", "12400.00");
        pay(dollarCard, dollars, "100.00", due);

        JsonNode body = read("/api/wishlist/" + item + "/analysis");

        assertThat(body.at("/assumptions/availableCash").decimalValue())
                .isEqualByComparingTo("12600.00");
        assertThat(body.at("/options/0/safe").asBoolean()).isFalse();
        assertThat(body.at("/recommendation/requiredAdditionalCash").decimalValue())
                .isEqualByComparingTo("300.00");
    }

    @Test
    void onlyOpenAccountsAndTheNextThirtyDaysWeighOnAPurchase() throws Exception {
        reserve("0");
        long other = account("Antiga", "BRL", "1000.00");
        pay(card, other, "500.00", due);
        archive(other, "Antiga", "1000.00");
        pay(card, account, "400.00", today.plusDays(31));
        item("Notebook", "7600.00");

        assertThat(viable()).containsExactly("Compra viável: Notebook");
    }

    // ── what every consumer reads ────────────────────────────────────────────

    /** For a user whose only account with money in it is the BRL one. */
    private void assertBalanceReadEverywhere(String expected) throws Exception {
        assertThat(detailBalance(account)).as("account detail").isEqualByComparingTo(expected);
        assertThat(balanceIn(read("/api/accounts"))).as("account list")
                .isEqualByComparingTo(expected);
        assertThat(balanceIn(read("/api/accounts/overview").get("accounts"))).as("overview")
                .isEqualByComparingTo(expected);
        assertThat(read("/api/dashboard?month=" + YearMonth.from(LocalDate.now(clock)))
                .at("/accountBalances/byCurrency/0/amount").decimalValue())
                .as("dashboard").isEqualByComparingTo(expected);
        assertThat(forecast("days=30").get("openingBalance").decimalValue())
                .as("forecast opening").isEqualByComparingTo(expected);
    }

    private BigDecimal balanceIn(JsonNode list) {
        for (JsonNode node : list) {
            if (node.get("id").asLong() == account) {
                return node.get("currentBalance").decimalValue();
            }
        }
        throw new AssertionError("Conta ausente em " + list);
    }

    private BigDecimal detailBalance(long id) throws Exception {
        return read("/api/accounts/" + id).get("currentBalance").decimalValue();
    }

    private void assertClosing(String expected) throws Exception {
        assertThat(forecast("days=30").get("closingBalance").decimalValue())
                .as("forecast closing").isEqualByComparingTo(expected);
    }

    private static List<JsonNode> paymentEvents(JsonNode forecast) {
        return events(forecast, "CARD_INVOICE_PAYMENT");
    }

    private static List<JsonNode> events(JsonNode forecast, String source) {
        List<JsonNode> events = new ArrayList<>();
        forecast.get("events").forEach(event -> {
            if (source.equals(event.get("source").asString())) {
                events.add(event);
            }
        });
        return events;
    }

    private List<String> viable() throws Exception {
        List<String> titles = new ArrayList<>();
        read("/api/insights?month=" + YearMonth.from(today)).get("insights").forEach(insight -> {
            if (insight.get("type").asString().equals("WISHLIST_AFFORDABLE")) {
                titles.add(insight.get("title").asString());
            }
        });
        return titles;
    }

    // ── data, through the public API ─────────────────────────────────────────

    private record Card(long id, long invoiceId) {
    }

    private void advanceTo(LocalDate day) {
        clock.advance(Duration.ofDays(day.toEpochDay() - LocalDate.now(clock).toEpochDay()));
    }

    private long account(String name, String currency, String opening) throws Exception {
        return create("/api/accounts", """
                {"name": "%s", "type": "CHECKING", "openingBalance": %s, "currency": "%s"}
                """.formatted(name, opening, currency));
    }

    private void archive(long id, String name, String opening) throws Exception {
        send(put("/api/accounts/" + id), """
                {"name": "%s", "type": "CHECKING", "openingBalance": %s, "archived": true}
                """.formatted(name, opening), 200);
    }

    /** A card closing on the 20th and due on the 30th, with one purchase before closing. */
    private Card card(String name, String currency, long payingAccount, String purchase)
            throws Exception {
        long id = create("/api/credit-cards", """
                {"name": "%s", "brand": "VISA", "creditLimit": 5000.00, "closingDay": 20,
                 "dueDay": 30, "currency": "%s", "defaultPaymentAccountId": %d}
                """.formatted(name, currency, payingAccount));
        create("/api/credit-cards/%d/purchases".formatted(id), """
                {"description": "Compra", "categoryId": %d, "purchaseDate": "%s",
                 "totalAmount": %s, "installmentCount": 1}
                """.formatted(categoryId(user, "Compras", CategoryType.EXPENSE),
                today.minusDays(5), purchase));
        return new Card(id, read("/api/credit-cards/%d/invoices".formatted(id))
                .get(0).get("id").asLong());
    }

    private long pay(Card paid, long from, String amount, LocalDate on) throws Exception {
        return create("/api/credit-cards/%d/invoices/%d/payments"
                .formatted(paid.id(), paid.invoiceId()), """
                {"accountId": %d, "amount": %s, "paidOn": "%s"}
                """.formatted(from, amount, on));
    }

    private BigDecimal outstanding(Card of) throws Exception {
        return read("/api/credit-cards/%d/invoices/%d".formatted(of.id(), of.invoiceId()))
                .at("/invoice/outstandingAmount").decimalValue();
    }

    private void reserve(String amount) throws Exception {
        send(put("/api/settings"), """
                {"baseCurrency": "BRL", "minimumCashBuffer": %s,
                 "maxInstallmentCommitmentRatio": 0.3,
                 "monthlyOpportunityRate": 0, "budgetWarningThreshold": 0.8}
                """.formatted(amount), 200);
    }

    /** A wishlist item with one cash option. */
    private long item(String name, String price) throws Exception {
        long item = create("/api/wishlist", """
                {"name": "%s", "priority": "MEDIUM"}
                """.formatted(name));
        create("/api/wishlist/" + item + "/options", """
                {"merchant": "Loja", "kind": "CASH", "basePrice": %s, "shipping": 0, "fees": 0}
                """.formatted(price));
        return item;
    }

    private JsonNode forecast(String query) throws Exception {
        return read("/api/forecast?" + query);
    }

    private JsonNode read(String path) throws Exception {
        return send(get(path), null, 200);
    }

    private long create(String path, String body) throws Exception {
        return send(post(path), body, 201).get("id").asLong();
    }

    private JsonNode send(MockHttpServletRequestBuilder request, String body, int expected)
            throws Exception {
        request.cookie(user.session()).with(csrf());
        if (body != null) {
            request.contentType(MediaType.APPLICATION_JSON).content(body);
        }
        MvcResult result = mockMvc.perform(request).andReturn();
        String text = result.getResponse().getContentAsString(StandardCharsets.UTF_8);
        assertThat(result.getResponse().getStatus()).as(text).isEqualTo(expected);
        return text.isBlank() ? null : objectMapper.readTree(text);
    }
}
