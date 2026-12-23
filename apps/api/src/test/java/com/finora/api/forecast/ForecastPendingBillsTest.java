package com.finora.api.forecast;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;

import com.finora.api.AbstractIntegrationTest;
import com.finora.api.category.CategoryType;
import com.finora.api.creditcard.CreditCardRepository;
import com.finora.api.creditcard.InvoiceCycleCalculator;
import com.finora.api.creditcard.invoice.CardInvoice;
import com.finora.api.creditcard.invoice.CardInvoiceRepository;
import jakarta.persistence.EntityManagerFactory;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.LocalDate;
import java.time.YearMonth;
import java.util.ArrayList;
import java.util.List;
import org.hibernate.SessionFactory;
import org.hibernate.stat.Statistics;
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
 * One forecast answer says what each pending bill is: when it was really due,
 * which occurrence to act on, and whether the balance is provisional because an
 * equal entry may already exist. Every date comes from the injected
 * {@link Clock}.
 */
@Transactional(propagation = Propagation.NOT_SUPPORTED)
class ForecastPendingBillsTest extends AbstractIntegrationTest {

    @Autowired
    private Clock clock;

    @Autowired
    private CardInvoiceRepository invoices;

    @Autowired
    private CreditCardRepository creditCards;

    @Autowired
    private EntityManagerFactory entityManagerFactory;

    private TestUser user;
    private Long expense;
    private long accountId;
    private LocalDate today;

    @BeforeEach
    void setUp() throws Exception {
        today = LocalDate.now(clock);
        user = registerUser();
        expense = categoryId(user, "Assinaturas", CategoryType.EXPENSE);
        accountId = account(user, "Conta", "BRL");
    }

    @Test
    void lateDueTodayAndAheadKeepTheirRealDueDate() throws Exception {
        long late = bill("Atrasada", "10.00", today.minusDays(10));
        long now = bill("De hoje", "20.00", today);
        long ahead = bill("Futura", "30.00", today.plusDays(8));

        JsonNode forecast = forecast("days=60");

        assertPending(only(forecast, late), today, today.minusDays(10), "LATE");
        assertPending(only(forecast, now), today, today, "DUE_TODAY");
        assertPending(only(forecast, ahead), today.plusDays(8), today.plusDays(8), "AHEAD");
        assertProvisional(summary(forecast, "BRL"), false, 0, "0.00");
        assertThat(summary(forecast, "BRL").get("closingBalance").decimalValue())
                .isEqualByComparingTo("940.00");
    }

    @Test
    void anActualFutureTransactionIsDueWhenItOccurred() throws Exception {
        entry(user, accountId, expense, "15.00", today.plusDays(3));

        JsonNode event = forecast("days=30").get("events").get(0);

        assertThat(event.get("source").asString()).isEqualTo("ACTUAL_TRANSACTION");
        assertThat(event.get("dueDate").asString()).isEqualTo(today.plusDays(3).toString());
        assertThat(event.get("dueStatus").asString()).isEqualTo("AHEAD");
        assertThat(event.get("scheduledDate").isNull()).isTrue();
        assertThat(event.get("likelyRecorded").asBoolean()).isFalse();
    }

    @Test
    void twoLateMonthsOfOneBillAreToldApart() throws Exception {
        LocalDate first = today.plusDays(5);
        LocalDate second = first.plusMonths(1);
        long bill = create(user, "/api/commitments", """
                {"description": "Aluguel", "amount": 100.00, "categoryId": %d,
                 "cadence": "MONTHLY", "dueDay": %d, "startDate": "%s",
                 "targetKind": "ACCOUNT_TRANSACTION", "accountId": %d}
                """.formatted(expense, first.getDayOfMonth(), first, accountId));
        reschedule(bill, first, today.minusDays(3));
        reschedule(bill, second, today.minusDays(2));

        List<JsonNode> events = eventsOf(forecast("days=60"), bill);

        assertThat(events).hasSize(2);
        assertThat(events).extracting(e -> e.get("scheduledDate").asString())
                .containsExactly(first.toString(), second.toString());
        assertThat(events).extracting(e -> e.get("dueDate").asString())
                .containsExactly(today.minusDays(3).toString(), today.minusDays(2).toString());
        assertThat(events).allSatisfy(e -> {
            assertThat(e.get("date").asString()).isEqualTo(today.toString());
            assertThat(e.get("dueStatus").asString()).isEqualTo("LATE");
        });

        // One equal entry is a question for both months: two bills, not one.
        entry(user, accountId, expense, "100.00", today.minusDays(2));
        assertProvisional(summary(forecast("days=60"), "BRL"), true, 2, "-200.00");
    }

    @Test
    void anOverdueInvoiceCarriesItsRealDueDate() throws Exception {
        Card card = card(today.minusDays(5), today.minusDays(2));
        LocalDate purchase = today.minusDays(10);
        purchase(card, "45.00", purchase);
        LocalDate due = InvoiceCycleCalculator
                .cycleForPurchase(card.closingDay(), card.dueDay(), purchase).dueDate();
        assertThat(due).isBefore(today);

        JsonNode event = forecast("days=30").get("events").get(0);

        assertThat(event.get("source").asString()).isEqualTo("CARD_INVOICE");
        assertPending(event, today, due, "LATE", true);
        assertThat(event.get("likelyRecorded").asBoolean()).isFalse();
    }

    @Test
    void aLikelyEntryMakesTheBalanceProvisionalUntilTheBillIsSettled() throws Exception {
        LocalDate due = today.minusDays(2);
        long bill = bill("Internet", "99.90", due);
        long entry = entry(user, accountId, expense, "99.90", due);

        assertQuestion(bill, "800.20");

        act(bill, due, "link", "{\"transactionId\": %d}".formatted(entry));
        assertSettled("900.10");

        act(bill, due, "unlink", null);
        assertQuestion(bill, "800.20");

        act(bill, due, "skip", null);
        assertSettled("900.10");

        act(bill, due, "unskip", null);
        assertQuestion(bill, "800.20");

        act(bill, due, "materialize", null);
        assertSettled("800.20");
    }

    @Test
    void theNetTotalIsSignedLikeTheEvents() throws Exception {
        Long income = categoryId(user, "Salário", CategoryType.INCOME);
        bill("Internet", "99.90", today);
        create(user, "/api/commitments", """
                {"description": "Salário", "amount": 500.00, "categoryId": %d,
                 "cadence": "YEARLY", "startDate": "%s",
                 "targetKind": "ACCOUNT_TRANSACTION", "accountId": %d}
                """.formatted(income, today, accountId));
        entry(user, accountId, expense, "99.90", today);
        create(user, "/api/transactions", """
                {"type": "INCOME", "amount": 500.00, "description": "Pago", "date": "%s",
                 "categoryId": %d, "accountId": %d}
                """.formatted(today, income, accountId));

        assertProvisional(summary(forecast("days=30"), "BRL"), true, 2, "400.10");
    }

    @Test
    void aCardBillInInstallmentsCountsOnce() throws Exception {
        Card card = card(today.plusDays(5), today.plusDays(12));
        LocalDate date = today.minusDays(2);
        long bill = create(user, "/api/commitments", """
                {"description": "Curso", "amount": 90.00, "categoryId": %d,
                 "cadence": "YEARLY", "startDate": "%s", "targetKind": "CREDIT_CARD_PURCHASE",
                 "creditCardId": %d, "installmentCount": 3}
                """.formatted(expense, date, card.id()));
        purchase(card, "90.00", date);

        JsonNode forecast = forecast("days=180");
        List<JsonNode> events = eventsOf(forecast, bill);

        var first = InvoiceCycleCalculator
                .cycleForPurchase(card.closingDay(), card.dueDay(), date);
        assertThat(events).hasSize(3);
        for (int i = 0; i < events.size(); i++) {
            LocalDate due = InvoiceCycleCalculator.cycleFor(card.closingDay(), card.dueDay(),
                    first.referenceMonth().plusMonths(i)).dueDate();
            assertThat(events.get(i).get("dueDate").asString()).isEqualTo(due.toString());
            assertThat(events.get(i).get("scheduledDate").asString()).isEqualTo(date.toString());
            assertThat(events.get(i).get("likelyRecorded").asBoolean()).isTrue();
        }
        assertProvisional(summary(forecast, "BRL"), true, 1, "-90.00");
        assertProvisionalFrom(summary(forecast, "BRL"), first.dueDate());
    }

    @Test
    void aLateBillMakesTheBalanceProvisionalFromToday() throws Exception {
        bill("Internet", "99.90", today.minusDays(2));
        entry(user, accountId, expense, "99.90", today.minusDays(2));

        assertProvisionalFrom(summary(forecast("days=30"), "BRL"), today);
    }

    @Test
    void aBillAheadMakesTheBalanceProvisionalFromItsDateNotFromToday() throws Exception {
        bill("Internet", "99.90", today.plusDays(3));
        entry(user, accountId, expense, "99.90", today);

        JsonNode summary = summary(forecast("days=30"), "BRL");

        assertProvisional(summary, true, 1, "-99.90");
        assertProvisionalFrom(summary, today.plusDays(3));
    }

    @Test
    void theEarliestLikelyBillDatesTheProvisionalBalance() throws Exception {
        bill("Depois", "50.00", today.plusDays(5));
        bill("Antes", "60.00", today.plusDays(2));
        bill("Sem lançamento", "70.00", today);
        entry(user, accountId, expense, "50.00", today);
        entry(user, accountId, expense, "60.00", today);

        JsonNode summary = summary(forecast("days=30"), "BRL");

        assertProvisional(summary, true, 2, "-110.00");
        assertProvisionalFrom(summary, today.plusDays(2));
    }

    @Test
    void anUnassignedBillNeverMakesABalanceProvisional() throws Exception {
        long bill = create(user, "/api/commitments", """
                {"description": "Estimativa", "amount": 70.00, "categoryId": %d,
                 "cadence": "YEARLY", "startDate": "%s"}
                """.formatted(expense, today));
        entry(user, accountId, expense, "70.00", today);

        JsonNode forecast = forecast("days=30");

        assertThat(only(forecast, bill).get("likelyRecorded").asBoolean()).isTrue();
        assertProvisional(summary(forecast, "BRL"), false, 0, "0.00");

        // The unassigned event of today never dates a balance it does not move.
        bill("Internet", "99.90", today.plusDays(3));
        entry(user, accountId, expense, "99.90", today);
        assertProvisionalFrom(summary(forecast("days=30"), "BRL"), today.plusDays(3));
    }

    @Test
    void oneCurrencyBeingProvisionalDoesNotMarkAnother() throws Exception {
        long dollars = account(user, "Checking", "USD");
        bill("Internet", "99.90", today);
        create(user, "/api/commitments", """
                {"description": "Hosting", "amount": 40.00, "categoryId": %d,
                 "cadence": "YEARLY", "startDate": "%s",
                 "targetKind": "ACCOUNT_TRANSACTION", "accountId": %d}
                """.formatted(expense, today, dollars));
        entry(user, accountId, expense, "99.90", today);

        JsonNode forecast = forecast("days=30");

        assertProvisional(summary(forecast, "BRL"), true, 1, "-99.90");
        assertProvisionalFrom(summary(forecast, "BRL"), today);
        assertProvisional(summary(forecast, "USD"), false, 0, "0.00");
        assertThat(summary(forecast, "USD").get("closingBalance").decimalValue())
                .isEqualByComparingTo("960.00");

        JsonNode filtered = forecast("days=30&accountId=" + dollars);
        assertThat(filtered.get("byCurrency")).hasSize(1);
        assertProvisional(summary(filtered, "USD"), false, 0, "0.00");
    }

    @Test
    void anotherUsersBillsAndEntriesNeverAppear() throws Exception {
        long mine = bill("Internet", "99.90", today);
        TestUser other = registerUser();
        Long theirCategory = categoryId(other, "Assinaturas", CategoryType.EXPENSE);
        long theirAccount = account(other, "Outra", "BRL");
        create(other, "/api/commitments", """
                {"description": "Alheia", "amount": 99.90, "categoryId": %d,
                 "cadence": "YEARLY", "startDate": "%s",
                 "targetKind": "ACCOUNT_TRANSACTION", "accountId": %d}
                """.formatted(theirCategory, today, theirAccount));
        entry(other, theirAccount, theirCategory, "99.90", today);

        JsonNode forecast = forecast("days=30");

        assertThat(forecast.get("events")).hasSize(1);
        assertThat(only(forecast, mine).get("likelyRecorded").asBoolean()).isFalse();
        assertProvisional(summary(forecast, "BRL"), false, 0, "0.00");
    }

    @Test
    void reconfiguringTheCardKeepsTheSavedInvoiceDueDate() throws Exception {
        Card card = card(5, 10);
        long bill = cardBill(card, expense, "30.00", today, 1);
        purchase(card, "45.00", today);
        send(user, put("/api/credit-cards/" + card.id()), cardJson(5, 15, accountId), 200);
        var month = InvoiceCycleCalculator.cycleForPurchase(5, 10, today).referenceMonth();
        LocalDate saved = InvoiceCycleCalculator.cycleFor(5, 10, month).dueDate();

        JsonNode forecast = forecast("days=120");

        assertPending(only(forecast, bill), saved, saved, "AHEAD", false);
        assertPending(invoiceEvent(forecast), saved, saved, "AHEAD", true);
        JsonNode summary = summary(forecast, "BRL");
        assertThat(summary.get("closingBalance").decimalValue()).isEqualByComparingTo("925.00");
        assertThat(summary.get("lowestBalanceDate").asString()).isEqualTo(saved.toString());
    }

    @Test
    void aSavedDueDateAlreadyPassedMakesTheInstallmentLateToday() throws Exception {
        // The invoice kept the old due day; the card's current one is still ahead.
        LocalDate date = today.minusDays(14);
        Card card = card(today.minusDays(10), today.plusDays(5));
        long bill = cardBill(card, expense, "30.00", date, 1);
        var cycle = InvoiceCycleCalculator
                .cycleForPurchase(card.closingDay(), card.dueDay(), date);
        assertThat(cycle.dueDate()).isAfter(today);
        LocalDate saved = today.minusDays(5);
        saveInvoice(user, card, cycle.referenceMonth(), saved);
        purchase(card, "45.00", date);

        JsonNode forecast = forecast("days=60");

        assertPending(only(forecast, bill), today, saved, "LATE", false);
        assertPending(invoiceEvent(forecast), today, saved, "LATE", true);
        // Both leave today: the lowest balance is reached today, not on the due day ahead.
        JsonNode summary = summary(forecast, "BRL");
        assertThat(summary.get("lowestBalance").decimalValue()).isEqualByComparingTo("925.00");
        assertThat(summary.get("lowestBalanceDate").asString()).isEqualTo(today.toString());
    }

    @Test
    void onlyTheFirstInstallmentFollowsTheOnlySavedInvoice() throws Exception {
        LocalDate date = today.minusDays(14);
        Card card = card(today.minusDays(10), today.plusDays(5));
        long bill = cardBill(card, expense, "90.00", date, 3);
        var month = InvoiceCycleCalculator
                .cycleForPurchase(card.closingDay(), card.dueDay(), date).referenceMonth();
        LocalDate saved = today.minusDays(5);
        saveInvoice(user, card, month, saved);
        String second = InvoiceCycleCalculator.cycleFor(
                card.closingDay(), card.dueDay(), month.plusMonths(1)).dueDate().toString();
        String third = InvoiceCycleCalculator.cycleFor(
                card.closingDay(), card.dueDay(), month.plusMonths(2)).dueDate().toString();

        List<JsonNode> events = eventsOf(forecast("days=120"), bill);

        assertThat(events).extracting(e -> e.get("date").asString())
                .containsExactly(today.toString(), second, third);
        assertThat(events).extracting(e -> e.get("dueDate").asString())
                .containsExactly(saved.toString(), second, third);
        assertThat(events).extracting(e -> e.get("dueStatus").asString())
                .containsExactly("LATE", "AHEAD", "AHEAD");
        assertThat(events).extracting(e -> e.get("amount").asDouble())
                .containsExactly(-30.0, -30.0, -30.0);
        assertThat(events).extracting(e -> e.get("balanceAfter").asDouble())
                .containsExactly(970.0, 940.0, 910.0);
    }

    @Test
    void aSavedDueDateAfterTheHorizonLeavesTheInstallmentOut() throws Exception {
        Card card = card(today.plusDays(5), today.plusDays(12));
        long bill = cardBill(card, expense, "30.00", today, 1);
        var cycle = InvoiceCycleCalculator
                .cycleForPurchase(card.closingDay(), card.dueDay(), today);
        assertThat(cycle.dueDate()).isBeforeOrEqualTo(today.plusDays(45));
        saveInvoice(user, card, cycle.referenceMonth(), today.plusDays(46));

        JsonNode forecast = forecast("days=45");

        assertThat(eventsOf(forecast, bill)).isEmpty();
        assertThat(summary(forecast, "BRL").get("closingBalance").decimalValue())
                .isEqualByComparingTo("1000.00");
    }

    @Test
    void aSavedDueDateInsideTheHorizonBringsTheInstallmentIn() throws Exception {
        Card card = card(today.plusDays(5), today.plusDays(12));
        long bill = cardBill(card, expense, "30.00", today, 1);
        var cycle = InvoiceCycleCalculator
                .cycleForPurchase(card.closingDay(), card.dueDay(), today);
        LocalDate saved = today.plusDays(3);
        assertThat(cycle.dueDate()).isAfter(saved);
        saveInvoice(user, card, cycle.referenceMonth(), saved);

        JsonNode forecast = forecast("days=3");

        assertPending(only(forecast, bill), saved, saved, "AHEAD", false);
        assertThat(summary(forecast, "BRL").get("closingBalance").decimalValue())
                .isEqualByComparingTo("970.00");
    }

    @Test
    void onlyInstallmentsWithASavedInvoiceTakeItsDueDate() throws Exception {
        Card card = card(today.plusDays(5), today.plusDays(12));
        long bill = cardBill(card, expense, "90.00", today, 3);
        var month = InvoiceCycleCalculator
                .cycleForPurchase(card.closingDay(), card.dueDay(), today).referenceMonth();
        List<String> calculated = new ArrayList<>();
        for (int i = 0; i < 3; i++) {
            calculated.add(InvoiceCycleCalculator.cycleFor(
                    card.closingDay(), card.dueDay(), month.plusMonths(i)).dueDate().toString());
        }
        String saved = LocalDate.parse(calculated.get(1)).minusDays(3).toString();
        saveInvoice(user, card, month.plusMonths(1), LocalDate.parse(saved));

        List<JsonNode> events = eventsOf(forecast("days=180"), bill);

        assertThat(events).extracting(e -> e.get("date").asString())
                .containsExactly(calculated.get(0), saved, calculated.get(2));
        assertThat(events).extracting(e -> e.get("dueDate").asString())
                .containsExactly(calculated.get(0), saved, calculated.get(2));
    }

    @Test
    void anotherUsersInvoiceNeverDatesAnInstallment() throws Exception {
        Card card = card(today.plusDays(5), today.plusDays(12));
        long bill = cardBill(card, expense, "30.00", today, 1);
        var cycle = InvoiceCycleCalculator
                .cycleForPurchase(card.closingDay(), card.dueDay(), today);
        JsonNode before = forecast("days=60");
        TestUser other = registerUser();
        long theirCard = create(other, "/api/credit-cards",
                cardJson(card.closingDay(), card.dueDay(), account(other, "Outra", "BRL")));
        saveInvoice(other, new Card(theirCard, card.closingDay(), card.dueDay()),
                cycle.referenceMonth(), today.minusDays(5));

        JsonNode forecast = forecast("days=60");

        // Dates and balances alike: nothing in the answer moved.
        assertThat(forecast).isEqualTo(before);
        assertPending(only(forecast, bill), cycle.dueDate(), cycle.dueDate(), "AHEAD", false);
    }

    @Test
    void anInstallmentNeverLeavesBeforeItsPurchaseExists() throws Exception {
        LocalDate saved = today.plusDays(3);
        LocalDate date = saved.plusDays(2);
        // The card's current days put the purchase on the invoice saved earlier.
        Card card = card(date, date.plusDays(5));
        saveInvoice(user, card, InvoiceCycleCalculator
                .cycleForPurchase(card.closingDay(), card.dueDay(), date).referenceMonth(), saved);
        purchase(card, "45.00", today);
        long bill = cardBill(card, expense, "30.00", date, 1);

        JsonNode reaching = forecast("days=5");
        JsonNode endingOnDue = forecast("days=3");

        assertPending(only(reaching, bill), date, saved, "AHEAD", false);
        assertPending(invoiceEvent(reaching), saved, saved, "AHEAD", true);
        assertThat(balanceAt(reaching, saved)).isEqualByComparingTo("955.00");
        assertThat(balanceAt(reaching, date)).isEqualByComparingTo("925.00");
        assertThat(eventsOf(endingOnDue, bill)).isEmpty();
        assertThat(balanceAt(endingOnDue, saved)).isEqualByComparingTo("955.00");
    }

    @Test
    void aPurchaseAheadOnAnOverdueInvoiceLeavesOnThePurchaseDate() throws Exception {
        LocalDate saved = today.minusDays(5);
        LocalDate date = today.plusDays(4);
        Card card = card(date, date.plusDays(5));
        saveInvoice(user, card, InvoiceCycleCalculator
                .cycleForPurchase(card.closingDay(), card.dueDay(), date).referenceMonth(), saved);
        long bill = cardBill(card, expense, "30.00", date, 1);

        assertPending(only(forecast("days=30"), bill), date, saved, "LATE", false);
    }

    @Test
    void aRescheduledPurchaseCarriesItsInstallmentToTheNewDay() throws Exception {
        LocalDate saved = today.plusDays(3);
        LocalDate date = saved.plusDays(2);
        LocalDate moved = date.plusDays(2);
        // Both days of the purchase fall on the invoice saved earlier.
        Card card = card(moved, moved.plusDays(5));
        saveInvoice(user, card, InvoiceCycleCalculator
                .cycleForPurchase(card.closingDay(), card.dueDay(), moved).referenceMonth(), saved);
        long bill = cardBill(card, expense, "30.00", date, 1);
        reschedule(bill, date, moved);

        JsonNode event = only(forecast("days=30"), bill);

        assertPending(event, moved, saved, "AHEAD", false);
        assertThat(event.get("scheduledDate").asString()).isEqualTo(date.toString());
    }

    @Test
    void aPastUnpostedPurchaseLeavesOnTheSavedDueDateAhead() throws Exception {
        LocalDate date = today.minusDays(3);
        LocalDate saved = today.plusDays(4);
        Card card = card(today.plusDays(5), today.plusDays(12));
        saveInvoice(user, card, InvoiceCycleCalculator
                .cycleForPurchase(card.closingDay(), card.dueDay(), date).referenceMonth(), saved);
        long bill = cardBill(card, expense, "30.00", date, 1);

        assertPending(only(forecast("days=30"), bill), saved, saved, "AHEAD", false);
    }

    @Test
    void theHorizonNeverChangesTheBalanceOfADayItCovers() throws Exception {
        LocalDate saved = today.plusDays(3);
        LocalDate date = saved.plusDays(2);
        entry(user, accountId, expense, "15.00", today.plusDays(2));
        bill("Pendente", "10.00", today.plusDays(8));
        bill("Atrasada", "20.00", today.minusDays(10));
        // A saved outstanding invoice, due before a purchase that lands on it.
        Card card = card(date, date.plusDays(5));
        saveInvoice(user, card, InvoiceCycleCalculator
                .cycleForPurchase(card.closingDay(), card.dueDay(), date).referenceMonth(), saved);
        purchase(card, "45.00", today);
        long early = cardBill(card, expense, "30.00", date, 1);
        long otherId = create(user, "/api/credit-cards",
                cardJson(card.closingDay(), card.dueDay(), accountId)
                        .replace("Cartão", "Outro cartão"));
        long split = cardBill(new Card(otherId, card.closingDay(), card.dueDay()),
                expense, "90.00", today, 3);

        JsonNode longer = forecast("days=180");

        assertThat(longer.get("events")).extracting(e -> e.get("source").asString())
                .contains("ACTUAL_TRANSACTION", "RECURRING_ACCOUNT_OCCURRENCE",
                        "CARD_INVOICE", "PROJECTED_RECURRING_CARD_PURCHASE");
        assertThat(eventsOf(longer, early)).hasSize(1);
        assertThat(eventsOf(longer, split)).hasSize(3);
        // 3 ends on the saved due date, 4 before the purchase, 5 on it.
        for (int days : new int[] {1, 3, 4, 5, 8, 35, 70}) {
            JsonNode shorter = forecast("days=" + days);
            for (LocalDate day = today; !day.isAfter(today.plusDays(days)); day = day.plusDays(1)) {
                assertThat(balanceAt(shorter, day))
                        .as("horizon of %d days, balance on %s", days, day)
                        .isEqualByComparingTo(balanceAt(longer, day));
            }
        }
    }

    @Test
    void cardBillsWithDistinctCategoriesAndCardsAddNoQueries() throws Exception {
        Card card = card(today.plusDays(5), today.plusDays(12));
        cardBill(card, expense, "30.00", today, 1);
        purchase(card, "45.00", today);
        // Accounts cost queries of their own, so every one exists before counting.
        List<Card> others = new ArrayList<>();
        for (int i = 0; i < 3; i++) {
            long paying = account(user, "Pagadora " + i, "BRL");
            long id = create(user, "/api/credit-cards",
                    cardJson(card.closingDay(), card.dueDay(), paying)
                            .replace("Cartão", "Cartão " + i));
            others.add(new Card(id, card.closingDay(), card.dueDay()));
        }
        long withOne = forecastStatements();

        for (int i = 0; i < 3; i++) {
            long category = create(user, "/api/categories", """
                    {"name": "Própria %d", "type": "EXPENSE"}
                    """.formatted(i));
            // No saved invoice on these cards: nothing else loads them.
            cardBill(others.get(i), category, "30.00", today, 1);
        }

        assertThat(forecastStatements()).isEqualTo(withOne);
    }

    // ── late bills ───────────────────────────────────────────────────────────

    @Test
    void lateInvoiceAndLateRecurringBillsAreCountedAndTotalledIncludingLikelyRecorded()
            throws Exception {
        lateInvoice(card(today.plusDays(5), today.plusDays(12)), "45.00");
        bill("Atrasada", "10.00", today.minusDays(10));
        long likely = bill("Internet", "99.90", today.minusDays(2));
        entry(user, accountId, expense, "99.90", today.minusDays(2));

        JsonNode forecast = forecast("days=60");

        assertThat(only(forecast, likely).get("likelyRecorded").asBoolean()).isTrue();
        assertLate(summary(forecast, "BRL"), 3, "-154.90");
    }

    @Test
    void billsDueTodayOrAheadAndLateIncomeAreNotLate() throws Exception {
        Long income = categoryId(user, "Salário", CategoryType.INCOME);
        Card card = card(today.plusDays(5), today.plusDays(12));
        saveInvoice(user, card, InvoiceCycleCalculator
                .cycleForPurchase(card.closingDay(), card.dueDay(), today).referenceMonth(), today);
        purchase(card, "45.00", today);
        bill("De hoje", "20.00", today);
        bill("Futura", "30.00", today.plusDays(8));
        entry(user, accountId, expense, "15.00", today.plusDays(3));
        long salary = create(user, "/api/commitments", """
                {"description": "Salário", "amount": 500.00, "categoryId": %d,
                 "cadence": "YEARLY", "startDate": "%s",
                 "targetKind": "ACCOUNT_TRANSACTION", "accountId": %d}
                """.formatted(income, today.minusDays(3), accountId));

        JsonNode forecast = forecast("days=60");

        assertThat(only(forecast, salary).get("dueStatus").asString()).isEqualTo("LATE");
        assertLate(summary(forecast, "BRL"), 0, "0.00");
    }

    @Test
    void aLateBillWithTwoInstalmentsCountsOnce() throws Exception {
        LocalDate date = today.minusDays(14);
        Card card = card(today.minusDays(10), today.plusDays(5));
        long bill = cardBill(card, expense, "90.00", date, 2);
        var month = InvoiceCycleCalculator
                .cycleForPurchase(card.closingDay(), card.dueDay(), date).referenceMonth();
        saveInvoice(user, card, month, today.minusDays(5));
        saveInvoice(user, card, month.plusMonths(1), today.minusDays(2));

        JsonNode forecast = forecast("days=60");

        assertThat(eventsOf(forecast, bill)).extracting(e -> e.get("dueStatus").asString())
                .containsExactly("LATE", "LATE");
        assertLate(summary(forecast, "BRL"), 1, "-90.00");
    }

    @Test
    void onlyTheInstalmentsAlreadyLateEnterTheTotal() throws Exception {
        LocalDate date = today.minusDays(14);
        Card card = card(today.minusDays(10), today.plusDays(5));
        long bill = cardBill(card, expense, "90.00", date, 3);
        saveInvoice(user, card, InvoiceCycleCalculator
                .cycleForPurchase(card.closingDay(), card.dueDay(), date).referenceMonth(),
                today.minusDays(5));

        JsonNode forecast = forecast("days=120");

        assertThat(eventsOf(forecast, bill)).extracting(e -> e.get("dueStatus").asString())
                .containsExactly("LATE", "AHEAD", "AHEAD");
        assertLate(summary(forecast, "BRL"), 1, "-30.00");
    }

    @Test
    void twoLateMonthsOfOneDefinitionAreTwoLateBills() throws Exception {
        LocalDate first = today.plusDays(5);
        LocalDate second = first.plusMonths(1);
        long bill = create(user, "/api/commitments", """
                {"description": "Aluguel", "amount": 100.00, "categoryId": %d,
                 "cadence": "MONTHLY", "dueDay": %d, "startDate": "%s",
                 "targetKind": "ACCOUNT_TRANSACTION", "accountId": %d}
                """.formatted(expense, first.getDayOfMonth(), first, accountId));
        reschedule(bill, first, today.minusDays(3));
        reschedule(bill, second, today.minusDays(2));

        assertLate(summary(forecast("days=60"), "BRL"), 2, "-200.00");
    }

    @Test
    void aPartlyPaidLateInvoiceCountsOnlyWhatIsOpen() throws Exception {
        Card card = card(today.plusDays(5), today.plusDays(12));
        lateInvoice(card, "45.00");
        long invoice = invoiceEvent(forecast("days=60")).get("invoiceId").asLong();

        pay(card, invoice, "20.00");

        assertLate(summary(forecast("days=60"), "BRL"), 1, "-25.00");
    }

    @Test
    void lateBillsStayInTheirOwnCurrency() throws Exception {
        long yen = account(user, "Ienes", "JPY");
        bill("Internet", "99.90", today.minusDays(2));
        billOn(yen, "Aluguel em Tóquio", "8500", today.minusDays(4));

        JsonNode forecast = forecast("days=60");

        assertLate(summary(forecast, "BRL"), 1, "-99.90");
        assertLate(summary(forecast, "JPY"), 1, "-8500");
        // Whole yen, on the storage scale every amount of the answer uses.
        assertThat(summary(forecast, "JPY").get("lateTotal").decimalValue()
                .stripTrailingZeros().scale()).isLessThanOrEqualTo(0);
    }

    @Test
    void aLateBillThatIsPaidSkippedOrMovedAheadLeavesBothFields() throws Exception {
        Card card = card(today.plusDays(5), today.plusDays(12));
        lateInvoice(card, "45.00");
        LocalDate due = today.minusDays(2);
        long paid = bill("Paga", "10.00", due);
        long skipped = bill("Pulada", "20.00", due);
        long moved = bill("Adiada", "30.00", due);
        JsonNode before = forecast("days=60");
        assertLate(summary(before, "BRL"), 4, "-105.00");

        pay(card, invoiceEvent(before).get("invoiceId").asLong(), "45.00");
        assertLate(summary(forecast("days=60"), "BRL"), 3, "-60.00");

        act(paid, due, "materialize", null);
        assertLate(summary(forecast("days=60"), "BRL"), 2, "-50.00");

        act(skipped, due, "skip", null);
        assertLate(summary(forecast("days=60"), "BRL"), 1, "-30.00");

        reschedule(moved, due, today.plusDays(4));
        assertLate(summary(forecast("days=60"), "BRL"), 0, "0.00");
    }

    @Test
    void noLateBillsMeansZeroAndZero() throws Exception {
        assertLate(summary(forecast("days=60"), "BRL"), 0, "0.00");
    }

    @Test
    void lateBillsWithNoAccountCountToo() throws Exception {
        long id = create(user, "/api/credit-cards", """
                {"name": "Sem conta", "brand": "VISA", "creditLimit": 5000.00,
                 "closingDay": %d, "dueDay": %d}
                """.formatted(today.plusDays(5).getDayOfMonth(),
                today.plusDays(12).getDayOfMonth()));
        Card card = new Card(id, today.plusDays(5).getDayOfMonth(),
                today.plusDays(12).getDayOfMonth());
        lateInvoice(card, "45.00");
        // Same day as the invoice's purchase: it lands on that saved, overdue invoice.
        long projected = cardBill(card, expense, "30.00", today.minusDays(10), 1);

        JsonNode forecast = forecast("days=60");

        assertThat(only(forecast, projected).get("unassigned").asBoolean()).isTrue();
        assertThat(invoiceEvent(forecast).get("unassigned").asBoolean()).isTrue();
        assertLate(summary(forecast, "BRL"), 2, "-75.00");
    }

    @Test
    void theAccountFilterKeepsOnlyThatAccountsLateBills() throws Exception {
        long savings = account(user, "Poupança", "BRL");
        bill("Da conta", "10.00", today.minusDays(2));
        billOn(savings, "Da poupança", "20.00", today.minusDays(2));

        assertLate(summary(forecast("days=60"), "BRL"), 2, "-30.00");
        assertLate(summary(forecast("days=60&accountId=" + savings), "BRL"), 1, "-20.00");
    }

    @Test
    void anotherUsersLateBillsNeverCount() throws Exception {
        bill("Internet", "99.90", today.minusDays(2));
        TestUser other = registerUser();
        Long theirCategory = categoryId(other, "Assinaturas", CategoryType.EXPENSE);
        long theirAccount = account(other, "Outra", "BRL");
        create(other, "/api/commitments", """
                {"description": "Alheia", "amount": 50.00, "categoryId": %d,
                 "cadence": "YEARLY", "startDate": "%s",
                 "targetKind": "ACCOUNT_TRANSACTION", "accountId": %d}
                """.formatted(theirCategory, today.minusDays(2), theirAccount));

        assertLate(summary(forecast("days=60"), "BRL"), 1, "-99.90");
    }

    // ── assertions ───────────────────────────────────────────────────────────

    private static void assertLate(JsonNode summary, int count, String total) {
        assertThat(summary.has("lateCount")).as("lateCount is sent").isTrue();
        assertThat(summary.get("lateCount").asInt()).isEqualTo(count);
        assertThat(summary.get("lateTotal").decimalValue()).isEqualByComparingTo(total);
    }

    private static void assertPending(JsonNode event, LocalDate date, LocalDate due,
                                      String status) {
        assertPending(event, date, due, status, false);
        assertThat(event.get("scheduledDate").asString()).isEqualTo(due.toString());
        assertThat(event.get("likelyRecorded").asBoolean()).isFalse();
    }

    private static void assertPending(JsonNode event, LocalDate date, LocalDate due,
                                      String status, boolean noOccurrence) {
        assertThat(event.get("date").asString()).isEqualTo(date.toString());
        assertThat(event.get("dueDate").asString()).isEqualTo(due.toString());
        assertThat(event.get("dueStatus").asString()).isEqualTo(status);
        if (noOccurrence) {
            assertThat(event.get("scheduledDate").isNull()).isTrue();
        }
    }

    private static void assertProvisional(JsonNode summary, boolean provisional, int count,
                                          String total) {
        assertThat(summary.get("provisional").asBoolean()).isEqualTo(provisional);
        assertThat(summary.get("likelyRecordedCount").asInt()).isEqualTo(count);
        assertThat(summary.get("likelyRecordedTotal").decimalValue())
                .isEqualByComparingTo(total);
        if (!provisional) {
            assertThat(summary.get("provisionalFrom").isNull()).isTrue();
        }
    }

    private static void assertProvisionalFrom(JsonNode summary, LocalDate from) {
        assertThat(summary.get("provisionalFrom").asString()).isEqualTo(from.toString());
    }

    private void assertQuestion(long bill, String closing) throws Exception {
        JsonNode forecast = forecast("days=30");
        assertThat(only(forecast, bill).get("likelyRecorded").asBoolean()).isTrue();
        assertProvisional(summary(forecast, "BRL"), true, 1, "-99.90");
        assertThat(summary(forecast, "BRL").get("closingBalance").decimalValue())
                .isEqualByComparingTo(closing);
    }

    private void assertSettled(String closing) throws Exception {
        JsonNode forecast = forecast("days=30");
        assertThat(forecast.get("events")).isEmpty();
        assertProvisional(summary(forecast, "BRL"), false, 0, "0.00");
        assertThat(summary(forecast, "BRL").get("closingBalance").decimalValue())
                .isEqualByComparingTo(closing);
    }

    // ── fixtures ─────────────────────────────────────────────────────────────

    private record Card(long id, int closingDay, int dueDay) {
    }

    private JsonNode send(TestUser who, MockHttpServletRequestBuilder request, String json,
                          int expected) throws Exception {
        request.cookie(who.session()).with(csrf());
        if (json != null) {
            request.contentType(MediaType.APPLICATION_JSON).content(json);
        }
        MvcResult result = mockMvc.perform(request).andReturn();
        String text = result.getResponse().getContentAsString(StandardCharsets.UTF_8);
        assertThat(result.getResponse().getStatus()).as(text).isEqualTo(expected);
        return text.isBlank() ? null : objectMapper.readTree(text);
    }

    private long create(TestUser who, String url, String json) throws Exception {
        return send(who, post(url), json, 201).get("id").asLong();
    }

    private long account(TestUser who, String name, String currency) throws Exception {
        return create(who, "/api/accounts", """
                {"name": "%s", "type": "CHECKING", "openingBalance": 1000.00, "currency": "%s"}
                """.formatted(name, currency));
    }

    private long bill(String description, String amount, LocalDate date) throws Exception {
        return billOn(accountId, description, amount, date);
    }

    private long billOn(long account, String description, String amount, LocalDate date)
            throws Exception {
        return create(user, "/api/commitments", """
                {"description": "%s", "amount": %s, "categoryId": %d, "cadence": "YEARLY",
                 "startDate": "%s", "targetKind": "ACCOUNT_TRANSACTION", "accountId": %d}
                """.formatted(description, amount, expense, date, account));
    }

    /** One purchase on an invoice saved as due five days ago. */
    private void lateInvoice(Card card, String amount) throws Exception {
        LocalDate date = today.minusDays(10);
        saveInvoice(user, card, InvoiceCycleCalculator
                .cycleForPurchase(card.closingDay(), card.dueDay(), date).referenceMonth(),
                today.minusDays(5));
        purchase(card, amount, date);
    }

    private void pay(Card card, long invoice, String amount) throws Exception {
        send(user, post("/api/credit-cards/%d/invoices/%d/payments".formatted(card.id(), invoice)),
                """
                {"accountId": %d, "amount": %s, "paidOn": "%s"}
                """.formatted(accountId, amount, today), 201);
    }

    private long entry(TestUser who, long account, Long category, String amount, LocalDate date)
            throws Exception {
        return create(who, "/api/transactions", """
                {"type": "EXPENSE", "amount": %s, "description": "Pago", "date": "%s",
                 "categoryId": %d, "accountId": %d}
                """.formatted(amount, date, category, account));
    }

    private Card card(LocalDate closing, LocalDate due) throws Exception {
        return card(closing.getDayOfMonth(), due.getDayOfMonth());
    }

    private Card card(int closingDay, int dueDay) throws Exception {
        long id = create(user, "/api/credit-cards", cardJson(closingDay, dueDay, accountId));
        return new Card(id, closingDay, dueDay);
    }

    private static String cardJson(int closingDay, int dueDay, long payingAccount) {
        return """
                {"name": "Cartão", "brand": "VISA", "creditLimit": 5000.00,
                 "closingDay": %d, "dueDay": %d, "defaultPaymentAccountId": %d}
                """.formatted(closingDay, dueDay, payingAccount);
    }

    private long cardBill(Card card, long category, String amount, LocalDate date,
                          int installments) throws Exception {
        return create(user, "/api/commitments", """
                {"description": "No cartão", "amount": %s, "categoryId": %d, "cadence": "YEARLY",
                 "startDate": "%s", "targetKind": "CREDIT_CARD_PURCHASE",
                 "creditCardId": %d, "installmentCount": %d}
                """.formatted(amount, category, date, card.id(), installments));
    }

    /** An invoice row with chosen snapshot dates, as an earlier card setup left it. */
    private void saveInvoice(TestUser who, Card card, YearMonth month, LocalDate due) {
        invoices.save(new CardInvoice(who.id(), creditCards.getReferenceById(card.id()),
                month, due.minusDays(7), due));
    }

    private long forecastStatements() throws Exception {
        Statistics statistics = entityManagerFactory.unwrap(SessionFactory.class).getStatistics();
        statistics.setStatisticsEnabled(true);
        try {
            statistics.clear();
            forecast("days=30");
            return statistics.getPrepareStatementCount();
        } finally {
            statistics.setStatisticsEnabled(false);
        }
    }

    /** The one-currency balance at the close of {@code day}. */
    private static BigDecimal balanceAt(JsonNode forecast, LocalDate day) {
        BigDecimal balance = forecast.get("openingBalance").decimalValue();
        for (JsonNode event : forecast.get("events")) {
            if (!LocalDate.parse(event.get("date").asString()).isAfter(day)) {
                balance = event.get("balanceAfter").decimalValue();
            }
        }
        return balance;
    }

    private static JsonNode invoiceEvent(JsonNode forecast) {
        List<JsonNode> events = new ArrayList<>();
        for (JsonNode event : forecast.get("events")) {
            if (event.get("source").asString().equals("CARD_INVOICE")) {
                events.add(event);
            }
        }
        assertThat(events).hasSize(1);
        return events.getFirst();
    }

    private void purchase(Card card, String amount, LocalDate date) throws Exception {
        create(user, "/api/credit-cards/%d/purchases".formatted(card.id()), """
                {"description": "Compra", "categoryId": %d, "purchaseDate": "%s",
                 "totalAmount": %s, "installmentCount": 1}
                """.formatted(expense, date, amount));
    }

    private void act(long bill, LocalDate date, String action, String json) throws Exception {
        send(user, post("/api/commitments/%d/occurrences/%s/%s".formatted(bill, date, action)),
                json, 200);
    }

    private void reschedule(long bill, LocalDate date, LocalDate newDate) throws Exception {
        act(bill, date, "reschedule", "{\"newDate\": \"%s\"}".formatted(newDate));
    }

    private JsonNode forecast(String query) throws Exception {
        return send(user, get("/api/forecast?" + query), null, 200);
    }

    private static List<JsonNode> eventsOf(JsonNode forecast, long bill) {
        List<JsonNode> events = new ArrayList<>();
        for (JsonNode event : forecast.get("events")) {
            if (!event.get("commitmentId").isNull() && event.get("commitmentId").asLong() == bill) {
                events.add(event);
            }
        }
        return events;
    }

    private static JsonNode only(JsonNode forecast, long bill) {
        List<JsonNode> events = eventsOf(forecast, bill);
        assertThat(events).hasSize(1);
        return events.getFirst();
    }

    private static JsonNode summary(JsonNode forecast, String currency) {
        for (JsonNode summary : forecast.get("byCurrency")) {
            if (summary.get("currency").asString().equals(currency)) {
                return summary;
            }
        }
        throw new AssertionError("Sem resumo em " + currency);
    }
}
