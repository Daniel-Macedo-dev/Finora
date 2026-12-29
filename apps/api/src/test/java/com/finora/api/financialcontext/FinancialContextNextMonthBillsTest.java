package com.finora.api.financialcontext;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;

import com.finora.api.AbstractIntegrationTest;
import com.finora.api.category.CategoryType;
import com.finora.api.common.money.CurrencyTotals;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.LocalDate;
import java.time.YearMonth;
import java.util.stream.Collectors;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;

/**
 * Next month's bills follow what happened to each of their dates, and a card
 * bill already posted is left to the installments figure. Every date comes from
 * the injected {@link Clock}.
 */
@Transactional(propagation = Propagation.NOT_SUPPORTED)
class FinancialContextNextMonthBillsTest extends AbstractIntegrationTest {

    @Autowired
    private FinancialContextService service;

    @Autowired
    private Clock clock;

    private TestUser user;
    private Long expense;
    private long accountId;
    private LocalDate today;
    /** Next month, the one the figure is about, and the one after it. */
    private YearMonth next;
    private YearMonth later;

    @BeforeEach
    void setUp() throws Exception {
        today = LocalDate.now(clock);
        next = YearMonth.from(today).plusMonths(1);
        later = next.plusMonths(1);
        user = registerUser();
        expense = categoryId(user, "Assinaturas", CategoryType.EXPENSE);
        accountId = create("/api/accounts",
                "{\"name\": \"Conta\", \"type\": \"CHECKING\", \"openingBalance\": 5000.00}");
    }

    // ── skipped, brought back, reversed ──────────────────────────────────────

    @Test
    void aSkippedDateLeavesTheSumAndComesBackWhenUnskipped() throws Exception {
        long school = monthly("Escola", "1200.00", next, account());
        assertThat(bills()).isEqualTo("BRL 1200.00");

        act(school, next.atDay(10), "skip", null);
        assertThat(bills()).isEmpty();

        act(school, next.atDay(10), "unskip", null);
        assertThat(bills()).isEqualTo("BRL 1200.00");
    }

    @Test
    void aReversedDateDoesNotCount() throws Exception {
        long bill = monthly("Escola", "1200.00", next, account());
        act(bill, next.atDay(10), "materialize", null);
        act(bill, next.atDay(10), "reverse", null);

        assertThat(bills()).isEmpty();
    }

    @Test
    void aWeeklyBillWithOneOfFourDatesSkippedCountsThree() throws Exception {
        long bill = weekly("Faxina", "100.00", "");
        assertThat(bills()).isEqualTo("BRL 400.00");

        act(bill, next.atDay(8), "skip", null);

        assertThat(bills()).isEqualTo("BRL 300.00");
    }

    // ── posted early ─────────────────────────────────────────────────────────

    @Test
    void aCardBillPostedOnNextMonthsInvoiceIsCountedOnce() throws Exception {
        // Closes on day 27: the purchase of day 10 is on next month's invoice.
        long bill = monthly("Escola", "1200.00", next, card(27, 28));
        assertThat(bills()).isEqualTo("BRL 1200.00");
        assertThat(installments()).isEmpty();

        act(bill, next.atDay(10), "materialize", null);

        assertThat(bills()).isEmpty();
        assertThat(installments()).isEqualTo("BRL 1200.00");
    }

    @Test
    void aCardBillPostedForTheInvoiceAfterIsNotCounted() throws Exception {
        // Closes on day 5: the purchase of day 10 is on the month after.
        long bill = monthly("Escola", "1200.00", next, card(5, 15));

        act(bill, next.atDay(10), "materialize", null);

        assertThat(bills()).isEmpty();
        assertThat(installments()).isEmpty();
    }

    @Test
    void aCardBillLinkedToARecordedPurchaseIsNotCountedAgain() throws Exception {
        long cardId = createCard(27, 28);
        long bill = monthly("Escola", "1200.00", next, cardTarget(cardId));
        long purchase = create("/api/credit-cards/%d/purchases".formatted(cardId), """
                {"description": "Escola", "categoryId": %d, "purchaseDate": "%s",
                 "totalAmount": 1200.00, "installmentCount": 1}
                """.formatted(expense, today));

        // The date is on day 1, within reach of an entry dated today.
        move(bill, next.atDay(10), next.atDay(1));
        act(bill, next.atDay(10), "link", "{\"cardPurchaseId\": %d}".formatted(purchase));

        assertThat(bills()).isEmpty();
    }

    @Test
    void anAccountBillPostedEarlyCountsOnce() throws Exception {
        long bill = monthly("Aluguel", "900.00", next, account());

        act(bill, next.atDay(10), "materialize", null);

        assertThat(bills()).isEqualTo("BRL 900.00");
        assertThat(installments()).isEmpty();
    }

    // ── card bills in instalments ────────────────────────────────────────────

    @Test
    void aYearlyCardBillInInstalmentsCountsOneOfThem() throws Exception {
        create("/api/commitments", definition("Seguro", "1200.00", "YEARLY", null,
                next.atDay(10), card(27, 28) + inInstalments(12)));

        assertThat(bills()).isEqualTo("BRL 100.00");
    }

    @Test
    void aMonthlyCardBillInInstalmentsCountsOneBesideTheOnesAlreadyPosted() throws Exception {
        YearMonth start = next.minusMonths(11);
        long bill = monthly("Curso", "1200.00", start, card(27, 28) + inInstalments(12));
        assertThat(bills()).isEqualTo("BRL 100.00");

        for (YearMonth month = start; month.isBefore(next); month = month.plusMonths(1)) {
            act(bill, month.atDay(10), "materialize", null);
        }

        assertThat(bills()).isEqualTo("BRL 100.00");
        assertThat(installments()).isEqualTo("BRL 1100.00");
    }

    @Test
    void theInstalmentCountedIsTheOneThePostedPurchasePutsOnTheInvoice() throws Exception {
        long bill = monthly("Curso", "100.00", next, card(27, 28) + inInstalments(3));
        String counted = bills();
        assertThat(counted).isEqualTo("BRL 33.33");

        act(bill, next.atDay(10), "materialize", null);

        assertThat(installments()).isEqualTo(counted);
    }

    @Test
    void aCardBillWithFewerCentsThanInstalmentsIsLeftOut() throws Exception {
        monthly("Centavos", "0.02", next, card(27, 28) + inInstalments(3));

        assertThat(bills()).isEmpty();
    }

    // ── moved ────────────────────────────────────────────────────────────────

    @Test
    void aDateMovedToTheMonthAfterDoesNotCount() throws Exception {
        long bill = monthly("Curso", "300.00", next, account());

        move(bill, next.atDay(10), later.atDay(3));

        assertThat(bills()).isEmpty();
    }

    @Test
    void aDateMovedIntoNextMonthCounts() throws Exception {
        long bill = monthly("Curso", "300.00", later, account());
        assertThat(bills()).isEmpty();

        move(bill, later.atDay(10), next.atDay(20));

        assertThat(bills()).isEqualTo("BRL 300.00");
    }

    // ── currencies ───────────────────────────────────────────────────────────

    @Test
    void billsInTwoCurrenciesStayTwoFigures() throws Exception {
        long real = weekly("Faxina", "100.00", "");
        weekly("Streaming", "20.00", ", \"currency\": \"USD\"");
        act(real, next.atDay(1), "skip", null);

        assertThat(bills()).isEqualTo("BRL 300.00, USD 80.00");
    }

    // ── failed ───────────────────────────────────────────────────────────────

    @Test
    void aFailedFutureDateStillCountsOnce() throws Exception {
        long bill = failedOnDayOne();

        assertThat(bills()).isEqualTo("BRL 99.90");
        assertThat(read(bill).get("failedOccurrences").asInt()).isEqualTo(1);
    }

    @Test
    void aFailedDateStillCountsOnceAfterTheDueDayIsEdited() throws Exception {
        long bill = failedOnDayOne();

        send(put("/api/commitments/" + bill), definition("Internet", "99.90", "MONTHLY", 15,
                next.atDay(1), account() + ", \"executionMode\": \"AUTOMATIC\""), 200);

        assertThat(read(bill).get("failedOccurrences").asInt()).isEqualTo(1);
        assertThat(bills()).isEqualTo("BRL 99.90");
    }

    /** An automatic bill whose entry for next month's day 1 was linked, then removed. */
    private long failedOnDayOne() throws Exception {
        long bill = create("/api/commitments", definition("Internet", "99.90", "MONTHLY", 1,
                next.atDay(1), account() + ", \"executionMode\": \"AUTOMATIC\""));
        long entry = create("/api/transactions", """
                {"type": "EXPENSE", "amount": 99.90, "description": "Paga", "date": "%s",
                 "categoryId": %d, "accountId": %d}
                """.formatted(today, expense, accountId));
        act(bill, next.atDay(1), "link", "{\"transactionId\": %d}".formatted(entry));
        send(delete("/api/transactions/" + entry), null, 204);
        return bill;
    }

    // ── fixtures, through the public API ─────────────────────────────────────

    private String bills() {
        return figure(service.build(user.id(), today).monthlyCommitments());
    }

    private String installments() {
        return figure(service.build(user.id(), today).nextMonthCardInstallments());
    }

    private static String figure(CurrencyTotals totals) {
        return totals.byCurrency().stream()
                .map(amount -> amount.currency() + " " + amount.amount().toPlainString())
                .collect(Collectors.joining(", "));
    }

    private String account() {
        return "\"targetKind\": \"ACCOUNT_TRANSACTION\", \"accountId\": " + accountId;
    }

    private String card(int closingDay, int dueDay) throws Exception {
        return cardTarget(createCard(closingDay, dueDay));
    }

    private static String cardTarget(long cardId) {
        return "\"targetKind\": \"CREDIT_CARD_PURCHASE\", \"creditCardId\": " + cardId;
    }

    private static String inInstalments(int count) {
        return ", \"installmentCount\": " + count;
    }

    private long createCard(int closingDay, int dueDay) throws Exception {
        return create("/api/credit-cards", """
                {"name": "Cartão", "brand": "VISA", "creditLimit": 50000,
                 "closingDay": %d, "dueDay": %d}
                """.formatted(closingDay, dueDay));
    }

    /** Due on day 10, from the first day of {@code start} on. */
    private long monthly(String description, String amount, YearMonth start, String target)
            throws Exception {
        return create("/api/commitments",
                definition(description, amount, "MONTHLY", 10, start.atDay(1), target));
    }

    /** Four dates in next month: days 1, 8, 15 and 22. */
    private long weekly(String description, String amount, String extra) throws Exception {
        return create("/api/commitments", definition(description, amount, "WEEKLY", null,
                next.atDay(1), "\"endDate\": \"" + next.atDay(22) + "\"" + extra));
    }

    private String definition(String description, String amount, String cadence, Integer dueDay,
            LocalDate start, String extra) {
        return """
                {"description": "%s", "amount": %s, "categoryId": %d, "cadence": "%s",
                 "dueDay": %s, "startDate": "%s", %s}
                """.formatted(description, amount, expense, cadence, dueDay, start, extra);
    }

    private void act(long bill, LocalDate date, String action, String json) throws Exception {
        send(post("/api/commitments/%d/occurrences/%s/%s".formatted(bill, date, action)),
                json, 200);
    }

    private void move(long bill, LocalDate date, LocalDate newDate) throws Exception {
        act(bill, date, "reschedule", "{\"newDate\": \"%s\"}".formatted(newDate));
    }

    private JsonNode read(long bill) throws Exception {
        return send(get("/api/commitments/" + bill), null, 200);
    }

    private long create(String url, String json) throws Exception {
        return send(post(url), json, 201).get("id").asLong();
    }

    private JsonNode send(MockHttpServletRequestBuilder request, String json, int expected)
            throws Exception {
        request.cookie(user.session()).with(csrf());
        if (json != null) {
            request.contentType(MediaType.APPLICATION_JSON).content(json);
        }
        MvcResult result = mockMvc.perform(request).andReturn();
        String text = result.getResponse().getContentAsString(StandardCharsets.UTF_8);
        assertThat(result.getResponse().getStatus()).as(text).isEqualTo(expected);
        return text.isBlank() ? null : objectMapper.readTree(text);
    }
}
