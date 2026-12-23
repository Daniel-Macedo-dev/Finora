package com.finora.api.commitment;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;

import com.finora.api.AbstractIntegrationTest;
import com.finora.api.category.CategoryType;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.LocalDate;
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
 * Reversal undoes what was posted, wherever it was posted: the bill may point
 * somewhere else by then.
 */
@Transactional(propagation = Propagation.NOT_SUPPORTED)
class OccurrenceDestinationChangeTest extends AbstractIntegrationTest {

    @Autowired
    private Clock clock;

    private TestUser user;
    private Long expense;
    private LocalDate today;
    private int names;

    @BeforeEach
    void setUp() throws Exception {
        today = LocalDate.now(clock);
        user = registerUser();
        expense = categoryId(user, "Assinaturas", CategoryType.EXPENSE);
    }

    @Test
    void reversingAfterTheBillMovedToAnotherCardCancelsThePurchaseOnTheOldOne() throws Exception {
        long cardA = card();
        long cardB = card();
        long bill = bill(onCard(cardA));
        long purchase = materialize(bill, today).get("cardPurchaseId").asLong();
        change(bill, onCard(cardB));
        long later = materialize(bill, today.plusMonths(1)).get("cardPurchaseId").asLong();

        assertReversedOnCard(bill, cardA, purchase);

        assertThat(purchase(cardB, later).get("status").asString()).isEqualTo("ACTIVE");
        assertThat(usedLimit(cardB)).isEqualTo(90.0);
    }

    @Test
    void reversingAfterTheBillMovedToAnAccountCancelsTheCardPurchase() throws Exception {
        long card = card();
        long bill = bill(onCard(card));
        long purchase = materialize(bill, today).get("cardPurchaseId").asLong();
        change(bill, onAccount(account()));

        assertReversedOnCard(bill, card, purchase);
    }

    @Test
    void reversingAfterTheBillBecamePlanningOnlyCancelsTheCardPurchase() throws Exception {
        long card = card();
        long bill = bill(onCard(card));
        long purchase = materialize(bill, today).get("cardPurchaseId").asLong();
        change(bill, "\"targetKind\": \"PROJECTION_ONLY\"");

        assertReversedOnCard(bill, card, purchase);
    }

    @Test
    void reversingAfterTheBillMovedToAnotherAccountRemovesTheEntryOfTheOldOne() throws Exception {
        long bill = bill(onAccount(account()));
        materialize(bill, today);
        change(bill, onAccount(account()));

        send(user, post(occurrence(bill, today, "reverse")), null, 200);

        assertThat(read("/api/transactions").get("content")).isEmpty();
    }

    @Test
    void reversalStillRefusesALinkedEntry() throws Exception {
        long account = account();
        long bill = bill(onAccount(account));
        long entry = create("/api/transactions", """
                {"type": "EXPENSE", "amount": 90.00, "description": "Digitado",
                 "date": "%s", "categoryId": %d, "accountId": %d}
                """.formatted(today, expense, account));
        send(user, post(occurrence(bill, today, "link")),
                "{\"transactionId\": %d}".formatted(entry), 200);

        JsonNode refusal = send(user, post(occurrence(bill, today, "reverse")), null, 422);

        assertThat(refusal.get("code").asString()).isEqualTo("OCCURRENCE_LINKED");
        assertThat(read("/api/transactions").get("content")).hasSize(1);
    }

    @Test
    void anotherAccountsOccurrenceAnswersNotFound() throws Exception {
        long card = card();
        long bill = bill(onCard(card));
        long purchase = materialize(bill, today).get("cardPurchaseId").asLong();

        send(registerUser(), post(occurrence(bill, today, "reverse")), null, 404);
        send(registerUser(), post(occurrence(bill, today, "materialize")), null, 404);

        assertThat(purchase(card, purchase).get("status").asString()).isEqualTo("ACTIVE");
    }

    private void assertReversedOnCard(long bill, long card, long purchase) throws Exception {
        JsonNode reversed = send(user, post(occurrence(bill, today, "reverse")), null, 200);

        assertThat(reversed.get("status").asString()).isEqualTo("REVERSED");
        assertThat(purchase(card, purchase).get("status").asString()).isEqualTo("CANCELLED");
        assertThat(usedLimit(card)).isZero();
    }

    private long card() throws Exception {
        return create("/api/credit-cards", """
                {"name": "Cartão %d", "brand": "VISA", "creditLimit": 500.00,
                 "closingDay": 10, "dueDay": 17}
                """.formatted(++names));
    }

    private long account() throws Exception {
        return create("/api/accounts", """
                {"name": "Conta %d", "type": "CHECKING", "openingBalance": 1000.00}
                """.formatted(++names));
    }

    private static String onCard(long card) {
        return "\"targetKind\": \"CREDIT_CARD_PURCHASE\", \"creditCardId\": " + card;
    }

    private static String onAccount(long account) {
        return "\"targetKind\": \"ACCOUNT_TRANSACTION\", \"accountId\": " + account;
    }

    private String body(String target) {
        return """
                {"description": "Assinatura", "amount": 90.00, "categoryId": %d,
                 "cadence": "MONTHLY", "dueDay": %d, "startDate": "%s", %s}
                """.formatted(expense, today.getDayOfMonth(), today.minusDays(6), target);
    }

    private long bill(String target) throws Exception {
        return create("/api/commitments", body(target));
    }

    private void change(long bill, String target) throws Exception {
        send(user, put("/api/commitments/" + bill), body(target), 200);
    }

    private static String occurrence(long bill, LocalDate date, String action) {
        return "/api/commitments/%d/occurrences/%s/%s".formatted(bill, date, action);
    }

    private JsonNode materialize(long bill, LocalDate date) throws Exception {
        return send(user, post(occurrence(bill, date, "materialize")), null, 200);
    }

    private JsonNode purchase(long card, long purchase) throws Exception {
        return read("/api/credit-cards/%d/purchases/%d".formatted(card, purchase));
    }

    private double usedLimit(long card) throws Exception {
        return read("/api/credit-cards/" + card).get("limit").get("usedLimit").asDouble();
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

    private JsonNode read(String url) throws Exception {
        return send(user, get(url), null, 200);
    }

    private long create(String url, String json) throws Exception {
        return send(user, post(url), json, 201).get("id").asLong();
    }
}
