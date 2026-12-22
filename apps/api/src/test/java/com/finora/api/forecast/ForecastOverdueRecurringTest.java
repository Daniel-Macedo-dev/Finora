package com.finora.api.forecast;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.finora.api.AbstractIntegrationTest;
import com.finora.api.category.CategoryType;
import com.finora.api.creditcard.InvoiceCycleCalculator;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;

/**
 * A recurring bill that is due today or already past, and was never posted, is
 * still money the person has to pay: the forecast counts it today, exactly
 * once, within the same look-back the notification synchronizer uses.
 *
 * <p>Definitions are YEARLY so each one has a single occurrence, on its start
 * date, inside every window used here. Every date comes from the injected
 * {@link Clock}.
 */
@Transactional(propagation = Propagation.NOT_SUPPORTED)
class ForecastOverdueRecurringTest extends AbstractIntegrationTest {

    private static final int LOOKBACK_DAYS = 30;

    @Autowired
    private Clock clock;

    private TestUser user;
    private Long expenseCategory;
    private Long incomeCategory;
    private long accountId;
    private LocalDate today;

    @BeforeEach
    void setUp() throws Exception {
        today = LocalDate.now(clock);
        user = registerUser();
        expenseCategory = categoryId(user, "Assinaturas", CategoryType.EXPENSE);
        incomeCategory = categoryId(user, "Salário", CategoryType.INCOME);
        accountId = createAccount("Conta", "1000.00", "BRL");
    }

    // ── account and projection-only definitions ──────────────────────────────

    @Test
    void anOverdueBillIsChargedToday() throws Exception {
        long id = accountBill("Luz", "100.00", today.minusDays(10));

        forecast(60)
                .andExpect(jsonPath("$.events.length()").value(1))
                .andExpect(jsonPath("$.events[0].source").value("RECURRING_ACCOUNT_OCCURRENCE"))
                .andExpect(jsonPath("$.events[0].commitmentId").value(id))
                .andExpect(jsonPath("$.events[0].date").value(today.toString()))
                .andExpect(jsonPath("$.events[0].amount").value(-100.00))
                .andExpect(jsonPath("$.projectedAccountExpenses").value(100.00))
                .andExpect(jsonPath("$.closingBalance").value(900.00));
    }

    @Test
    void aBillDueTodayIsCharged() throws Exception {
        accountBill("Luz", "100.00", today);

        assertSingleEvent(today, 900.00);
    }

    @Test
    void aFailedOverdueBillStaysExpected() throws Exception {
        long id = accountBill("Luz", "100.00", today.minusDays(5));
        archiveAccount(true);
        action(id, today.minusDays(5), "materialize").andExpect(status().isUnprocessableEntity());
        archiveAccount(false);

        assertSingleEvent(today, 900.00);
    }

    @Test
    void aPastOccurrenceRescheduledToTheFutureMovesThere() throws Exception {
        long id = accountBill("Luz", "100.00", today.minusDays(5));
        reschedule(id, today.minusDays(5), today.plusDays(8));

        assertSingleEvent(today.plusDays(8), 900.00);
    }

    @Test
    void aFutureOccurrenceRescheduledIntoThePastIsChargedToday() throws Exception {
        long id = accountBill("Luz", "100.00", today.plusDays(10));
        reschedule(id, today.plusDays(10), today.minusDays(2));

        assertSingleEvent(today, 900.00);
    }

    @Test
    void aFutureOccurrenceRescheduledToTodayIsChargedToday() throws Exception {
        long id = accountBill("Luz", "100.00", today.plusDays(10));
        reschedule(id, today.plusDays(10), today);

        assertSingleEvent(today, 900.00);
    }

    @Test
    void anOccurrenceScheduledBeyondTheHorizonAndPulledBackFarStillCounts() throws Exception {
        long id = accountBill("Luz", "100.00", today.plusDays(90));
        reschedule(id, today.plusDays(90), today.minusDays(LOOKBACK_DAYS + 10));

        assertSingleEvent(today, 900.00);
    }

    @Test
    void aPastOccurrenceRescheduledToAnotherPastDateCountsOnce() throws Exception {
        long id = accountBill("Luz", "100.00", today.minusDays(12));
        reschedule(id, today.minusDays(12), today.minusDays(3));

        assertSingleEvent(today, 900.00);
    }

    @Test
    void aSkippedPastOccurrenceIsNotCounted() throws Exception {
        long id = accountBill("Luz", "100.00", today.minusDays(5));
        action(id, today.minusDays(5), "skip").andExpect(status().isOk());

        assertNoEvents(1000.00);
    }

    @Test
    void aReversedPastOccurrenceIsNotCounted() throws Exception {
        long id = accountBill("Luz", "100.00", today.minusDays(5));
        action(id, today.minusDays(5), "materialize").andExpect(status().isOk());
        action(id, today.minusDays(5), "reverse").andExpect(status().isOk());

        assertNoEvents(1000.00);
    }

    @Test
    void aMaterializedPastOccurrenceCountsOnceThroughItsTransaction() throws Exception {
        long id = accountBill("Luz", "100.00", today.minusDays(5));
        action(id, today.minusDays(5), "materialize").andExpect(status().isOk());

        // The transaction is already part of today's opening balance.
        forecast(60)
                .andExpect(jsonPath("$.events.length()").value(0))
                .andExpect(jsonPath("$.openingBalance").value(900.00))
                .andExpect(jsonPath("$.closingBalance").value(900.00));
    }

    @Test
    void aPastProjectionOnlyOccurrenceIsPlainHistory() throws Exception {
        planningBill("Estimativa", "100.00", today.minusDays(5));

        assertNoEvents(1000.00);
    }

    @Test
    void aProjectionOnlyOccurrenceDueTodayIsDisclosedAsUnassigned() throws Exception {
        planningBill("Estimativa", "100.00", today);

        forecast(60)
                .andExpect(jsonPath("$.events.length()").value(1))
                .andExpect(jsonPath("$.events[0].date").value(today.toString()))
                .andExpect(jsonPath("$.events[0].unassigned").value(true))
                .andExpect(jsonPath("$.unassignedOutflows").value(100.00))
                .andExpect(jsonPath("$.closingBalance").value(1000.00));
    }

    @Test
    void anOverdueIncomeIsExpectedToday() throws Exception {
        commitment("Salário", "500.00", incomeCategory, today.minusDays(4),
                ", \"targetKind\": \"ACCOUNT_TRANSACTION\", \"accountId\": " + accountId);

        forecast(60)
                .andExpect(jsonPath("$.events.length()").value(1))
                .andExpect(jsonPath("$.events[0].date").value(today.toString()))
                .andExpect(jsonPath("$.events[0].amount").value(500.00))
                .andExpect(jsonPath("$.projectedIncome").value(500.00))
                .andExpect(jsonPath("$.closingBalance").value(1500.00));
    }

    @Test
    void eachCurrencyKeepsItsOwnOverdueBill() throws Exception {
        long usd = createAccount("Checking", "300.00", "USD");
        accountBill("Luz", "100.00", today.minusDays(3));
        commitment("Hosting", "40.00", expenseCategory, today.minusDays(3),
                ", \"targetKind\": \"ACCOUNT_TRANSACTION\", \"accountId\": " + usd);

        forecast(60)
                .andExpect(jsonPath("$.events.length()").value(2))
                .andExpect(jsonPath("$.byCurrency[0].currency").value("BRL"))
                .andExpect(jsonPath("$.byCurrency[0].closingBalance").value(900.00))
                .andExpect(jsonPath("$.byCurrency[1].currency").value("USD"))
                .andExpect(jsonPath("$.byCurrency[1].closingBalance").value(260.00));
    }

    @Test
    void theAccountFilterKeepsOnlyThatAccountsOverdueBills() throws Exception {
        long other = createAccount("Outra", "200.00", "BRL");
        accountBill("Luz", "100.00", today.minusDays(3));
        commitment("Água", "40.00", expenseCategory, today.minusDays(3),
                ", \"targetKind\": \"ACCOUNT_TRANSACTION\", \"accountId\": " + other);

        mockMvc.perform(get("/api/forecast?days=60&accountId=" + other).cookie(user.session()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.events.length()").value(1))
                .andExpect(jsonPath("$.events[0].description").value("Água"))
                .andExpect(jsonPath("$.closingBalance").value(160.00));
    }

    @Test
    void theLookBackEdgeIsInclusive() throws Exception {
        accountBill("Na borda", "100.00", today.minusDays(LOOKBACK_DAYS));
        accountBill("Fora", "70.00", today.minusDays(LOOKBACK_DAYS + 1));

        forecast(60)
                .andExpect(jsonPath("$.events.length()").value(1))
                .andExpect(jsonPath("$.events[0].description").value("Na borda"))
                .andExpect(jsonPath("$.closingBalance").value(900.00));
    }

    @Test
    void theLookBackAppliesToTheScheduledDateOfARescheduledOccurrence() throws Exception {
        long id = accountBill("Antiga", "100.00", today.minusDays(LOOKBACK_DAYS + 5));
        reschedule(id, today.minusDays(LOOKBACK_DAYS + 5), today.minusDays(1));

        assertNoEvents(1000.00);
    }

    // ── card-target definitions ──────────────────────────────────────────────

    @Test
    void aPastCardPurchaseReachesCashThroughItsInvoiceCycle() throws Exception {
        LocalDate purchase = today.minusDays(10);
        Card card = card(today.minusDays(5), today.minusDays(2));
        cardBill("Streaming", "90.00", purchase, card, 3);
        List<LocalDate> dues = dueDates(card, purchase, 3);
        assertThat(dues.get(0)).isBefore(today);
        assertThat(dues.get(1)).isBetween(today.plusDays(1), today.plusDays(40));
        assertThat(dues.get(2)).isAfter(today.plusDays(40));

        // First installment is overdue (today), second keeps its due date and
        // the third falls after the horizon.
        forecast(40)
                .andExpect(jsonPath("$.events.length()").value(2))
                .andExpect(jsonPath("$.events[0].source")
                        .value("PROJECTED_RECURRING_CARD_PURCHASE"))
                .andExpect(jsonPath("$.events[0].date").value(today.toString()))
                .andExpect(jsonPath("$.events[0].amount").value(-30.00))
                .andExpect(jsonPath("$.events[1].date").value(dues.get(1).toString()))
                .andExpect(jsonPath("$.projectedInvoiceOutflows").value(60.00))
                .andExpect(jsonPath("$.closingBalance").value(940.00));
    }

    @Test
    void aPastCardPurchaseOnAnInvoiceDueTodayIsChargedToday() throws Exception {
        Card card = card(today.minusDays(5), today);
        cardBill("Streaming", "90.00", today.minusDays(10), card, 1);
        assertThat(dueDates(card, today.minusDays(10), 1).get(0)).isEqualTo(today);

        assertSingleEvent(today, 910.00);
    }

    @Test
    void aPastCardPurchaseOnAnOpenCycleKeepsTheInvoiceDueDate() throws Exception {
        LocalDate purchase = today.minusDays(3);
        Card card = card(today.plusDays(5), today.plusDays(12));
        cardBill("Streaming", "90.00", purchase, card, 1);

        assertSingleEvent(dueDates(card, purchase, 1).get(0), 910.00);
    }

    @Test
    void aMaterializedPastCardPurchaseCountsOnlyThroughItsInvoice() throws Exception {
        LocalDate purchase = today.minusDays(10);
        Card card = card(today.minusDays(5), today.minusDays(2));
        long id = cardBill("Streaming", "90.00", purchase, card, 1);
        action(id, purchase, "materialize").andExpect(status().isOk());

        forecast(40)
                .andExpect(jsonPath("$.events.length()").value(1))
                .andExpect(jsonPath("$.events[0].source").value("CARD_INVOICE"))
                .andExpect(jsonPath("$.events[0].date").value(today.toString()))
                .andExpect(jsonPath("$.closingBalance").value(910.00));
    }

    @Test
    void aFutureCardOccurrencePulledToThePastUsesItsEffectiveDate() throws Exception {
        LocalDate effective = today.minusDays(1);
        Card card = card(today.plusDays(5), today.plusDays(12));
        long id = cardBill("Streaming", "90.00", today.plusDays(20), card, 1);
        reschedule(id, today.plusDays(20), effective);

        assertSingleEvent(dueDates(card, effective, 1).get(0), 910.00);
    }

    @Test
    void aCardOccurrenceOutsideTheLookBackIsNotProjected() throws Exception {
        Card card = card(today.plusDays(5), today.plusDays(12));
        cardBill("Streaming", "90.00", today.minusDays(LOOKBACK_DAYS + 1), card, 12);

        assertNoEvents(1000.00);
    }

    // ── consumers of the forecast ────────────────────────────────────────────

    @Test
    void theCashRiskEventAndTheDashboardSeeTheOverdueBillOnce() throws Exception {
        accountBill("Aluguel", "1200.00", today.minusDays(3));

        MvcResult result = mockMvc.perform(get("/api/events/due").cookie(user.session()))
                .andExpect(status().isOk())
                .andReturn();
        JsonNode events = objectMapper
                .readTree(result.getResponse().getContentAsString(StandardCharsets.UTF_8))
                .get("events");
        List<JsonNode> risks = new ArrayList<>();
        for (JsonNode event : events) {
            if (event.get("type").asString().equals("INSUFFICIENT_CASH_PROJECTED")) {
                risks.add(event);
            }
        }
        assertThat(risks).hasSize(1);
        assertThat(risks.get(0).get("date").asString()).isEqualTo(today.toString());
        assertThat(risks.get(0).get("amount").decimalValue())
                .isEqualByComparingTo(new BigDecimal("-200.00"));

        mockMvc.perform(get("/api/dashboard").cookie(user.session()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.futureCash.projections[0].balance").value(-200.00))
                .andExpect(jsonPath("$.futureCash.projections[0].firstNegativeDate")
                        .value(today.toString()))
                .andExpect(jsonPath("$.futureCash.nextRecurringEvent.date")
                        .value(today.toString()));
    }

    // ── fixtures ─────────────────────────────────────────────────────────────

    private record Card(long id, int closingDay, int dueDay) {
    }

    private long createAccount(String name, String openingBalance, String currency)
            throws Exception {
        return idOf(mockMvc.perform(post("/api/accounts")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name": "%s", "type": "CHECKING", "openingBalance": %s,
                                 "currency": "%s"}
                                """.formatted(name, openingBalance, currency)))
                .andExpect(status().isCreated())
                .andReturn());
    }

    private void archiveAccount(boolean archived) throws Exception {
        mockMvc.perform(put("/api/accounts/" + accountId)
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name": "Conta", "type": "CHECKING", "openingBalance": 1000.00,
                                 "archived": %s}
                                """.formatted(archived)))
                .andExpect(status().isOk());
    }

    private long commitment(String description, String amount, Long category, LocalDate date,
                            String target) throws Exception {
        return idOf(mockMvc.perform(post("/api/commitments")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"description": "%s", "amount": %s, "categoryId": %d,
                                 "cadence": "YEARLY", "startDate": "%s"%s}
                                """.formatted(description, amount, category, date, target)))
                .andExpect(status().isCreated())
                .andReturn());
    }

    private long accountBill(String description, String amount, LocalDate date) throws Exception {
        return commitment(description, amount, expenseCategory, date,
                ", \"targetKind\": \"ACCOUNT_TRANSACTION\", \"accountId\": " + accountId);
    }

    private long planningBill(String description, String amount, LocalDate date) throws Exception {
        return commitment(description, amount, expenseCategory, date, "");
    }

    private long cardBill(String description, String amount, LocalDate date, Card card,
                          int installments) throws Exception {
        return commitment(description, amount, expenseCategory, date,
                ", \"targetKind\": \"CREDIT_CARD_PURCHASE\", \"creditCardId\": %d, "
                        .formatted(card.id())
                        + "\"installmentCount\": " + installments);
    }

    private Card card(LocalDate closing, LocalDate due) throws Exception {
        long id = idOf(mockMvc.perform(post("/api/credit-cards")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name": "Cartão", "brand": "VISA", "creditLimit": 5000.00,
                                 "closingDay": %d, "dueDay": %d,
                                 "defaultPaymentAccountId": %d}
                                """.formatted(closing.getDayOfMonth(), due.getDayOfMonth(),
                                accountId)))
                .andExpect(status().isCreated())
                .andReturn());
        return new Card(id, closing.getDayOfMonth(), due.getDayOfMonth());
    }

    private static List<LocalDate> dueDates(Card card, LocalDate purchase, int installments) {
        var first = InvoiceCycleCalculator.cycleForPurchase(
                card.closingDay(), card.dueDay(), purchase);
        List<LocalDate> dates = new ArrayList<>();
        for (int i = 0; i < installments; i++) {
            dates.add(InvoiceCycleCalculator.cycleFor(card.closingDay(), card.dueDay(),
                    first.referenceMonth().plusMonths(i)).dueDate());
        }
        return dates;
    }

    private long idOf(MvcResult result) throws Exception {
        return objectMapper.readTree(result.getResponse().getContentAsString(StandardCharsets.UTF_8))
                .get("id").asLong();
    }

    private ResultActions action(long id, LocalDate date, String action) throws Exception {
        return mockMvc.perform(post("/api/commitments/%d/occurrences/%s/%s"
                        .formatted(id, date, action))
                .cookie(user.session()).with(csrf()));
    }

    private void reschedule(long id, LocalDate date, LocalDate newDate) throws Exception {
        mockMvc.perform(post("/api/commitments/%d/occurrences/%s/reschedule".formatted(id, date))
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"newDate\": \"%s\"}".formatted(newDate)))
                .andExpect(status().isOk());
    }

    private ResultActions forecast(int days) throws Exception {
        return mockMvc.perform(get("/api/forecast?days=" + days).cookie(user.session()))
                .andExpect(status().isOk());
    }

    private void assertSingleEvent(LocalDate date, double closingBalance) throws Exception {
        forecast(60)
                .andExpect(jsonPath("$.events.length()").value(1))
                .andExpect(jsonPath("$.events[0].date").value(date.toString()))
                .andExpect(jsonPath("$.closingBalance").value(closingBalance));
    }

    private void assertNoEvents(double closingBalance) throws Exception {
        forecast(60)
                .andExpect(jsonPath("$.events.length()").value(0))
                .andExpect(jsonPath("$.closingBalance").value(closingBalance));
    }
}
