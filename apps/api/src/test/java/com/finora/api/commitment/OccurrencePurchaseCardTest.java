package com.finora.api.commitment;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.tuple;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;

import com.finora.api.AbstractIntegrationTest;
import com.finora.api.category.CategoryType;
import com.finora.api.creditcard.purchase.CardPurchaseRepository;
import jakarta.persistence.EntityManagerFactory;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.LocalDate;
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
 * An occurrence names the card that holds its purchase, which is not always the
 * card the bill points to now.
 */
@Transactional(propagation = Propagation.NOT_SUPPORTED)
class OccurrencePurchaseCardTest extends AbstractIntegrationTest {

    @Autowired
    private Clock clock;

    @Autowired
    private EntityManagerFactory entityManagerFactory;

    @Autowired
    private CardPurchaseRepository purchases;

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
    void aGeneratedPurchaseKeepsNamingItsCardAfterTheBillMovedToAnotherOne() throws Exception {
        long cardA = card();
        long cardB = card();
        long bill = bill(onCard(cardA));

        assertNamesCard(materialize(bill, today), cardA);
        change(bill, onCard(cardB));

        assertNamesCard(preview(bill, today), cardA);
        assertNamesCard(history(bill), cardA);
        assertNamesCard(materialize(bill, today.plusMonths(1)), cardB);
        assertNamesCard(act(bill, today, "reverse"), cardA);
        assertNamesCard(preview(bill, today), cardA);
    }

    @Test
    void aLinkedPurchaseKeepsNamingItsCardAfterTheBillMovedToAnotherOne() throws Exception {
        long cardA = card();
        long cardB = card();
        long bill = bill(onCard(cardA));
        long purchase = purchase(cardA);

        JsonNode linked = send(user, post(occurrence(bill, today, "link")),
                "{\"cardPurchaseId\": %d}".formatted(purchase), 200);
        assertNamesCard(linked, cardA);
        change(bill, onCard(cardB));

        assertNamesCard(preview(bill, today), cardA);
        assertNamesCard(history(bill), cardA);
        assertNamesNoCard(act(bill, today, "unlink"));
    }

    @Test
    void thePurchaseCardIsStillNamedAfterTheBillMovedToAnAccount() throws Exception {
        long card = card();
        long bill = bill(onCard(card));
        materialize(bill, today);
        change(bill, onAccount(account()));

        assertNamesCard(preview(bill, today), card);
        assertNamesCard(history(bill), card);
    }

    @Test
    void anOccurrenceWithoutAPurchaseNamesNoCard() throws Exception {
        long bill = bill(onAccount(account()));
        assertNamesNoCard(preview(bill, today));

        JsonNode posted = materialize(bill, today);
        assertThat(posted.get("transactionId").isNull()).isFalse();
        assertNamesNoCard(posted);
        assertNamesNoCard(preview(bill, today));
        assertNamesNoCard(history(bill));

        LocalDate next = today.plusMonths(1);
        assertNamesNoCard(act(bill, next, "skip"));
        assertNamesNoCard(act(bill, next, "unskip"));
        assertNamesNoCard(send(user, post(occurrence(bill, next, "reschedule")),
                "{\"newDate\": \"%s\"}".formatted(next.plusDays(1)), 200));
    }

    /**
     * Twelve rows with a purchase cost one statement more than twelve rows
     * without one. The dates are far enough ahead that nothing else differs.
     */
    @Test
    void aListOfTwelvePostedDatesReadsTheCardsOnce() throws Exception {
        long card = card();
        long posted = bill(onCard(card));
        long skipped = bill(onCard(card));
        List<LocalDate> dates = new ArrayList<>();
        for (int month = 2; month < 14; month++) {
            LocalDate date = today.plusMonths(month);
            dates.add(date);
            materialize(posted, date);
            act(skipped, date, "skip");
        }
        String window = "?from=%s&to=%s".formatted(dates.getFirst(), dates.getLast());

        for (String list : List.of("/occurrences" + window, "/occurrences/history?size=50")) {
            long without = statements("/api/commitments/" + skipped + list);
            long with = statements("/api/commitments/" + posted + list);

            assertThat(with).as(list).isEqualTo(without + 1);
        }
        JsonNode items = read("/api/commitments/%d/occurrences%s".formatted(posted, window))
                .get("occurrences");
        assertThat(items).hasSize(12);
        items.forEach(item -> assertNamesCard(item, card));
    }

    @Test
    void anotherUsersPurchaseIsNeverNamed() throws Exception {
        long card = card();
        long mine = purchase(card);
        TestUser other = registerUser();
        long theirCard = send(other, post("/api/credit-cards"), """
                {"name": "Alheio", "brand": "VISA", "creditLimit": 500.00,
                 "closingDay": 10, "dueDay": 17}
                """, 201).get("id").asLong();
        long theirs = send(other, post("/api/credit-cards/%d/purchases".formatted(theirCard)), """
                {"description": "Alheia", "categoryId": %d, "purchaseDate": "%s",
                 "totalAmount": 39.90, "installmentCount": 1}
                """.formatted(categoryId(other, "Assinaturas", CategoryType.EXPENSE), today), 201)
                .get("id").asLong();

        assertThat(purchases.findCardIds(List.of(mine, theirs), user.id()))
                .extracting(CardPurchaseRepository.PurchaseCard::getPurchaseId,
                        CardPurchaseRepository.PurchaseCard::getCardId)
                .containsExactly(tuple(mine, card));
    }

    private long statements(String url) throws Exception {
        Statistics statistics = entityManagerFactory.unwrap(SessionFactory.class).getStatistics();
        statistics.setStatisticsEnabled(true);
        try {
            statistics.clear();
            read(url);
            return statistics.getPrepareStatementCount();
        } finally {
            statistics.setStatisticsEnabled(false);
        }
    }

    private static void assertNamesCard(JsonNode occurrence, long card) {
        assertThat(occurrence.has("purchaseCardId")).as(occurrence.toString()).isTrue();
        assertThat(occurrence.get("purchaseCardId").asLong()).isEqualTo(card);
    }

    private static void assertNamesNoCard(JsonNode occurrence) {
        assertThat(occurrence.has("purchaseCardId")).as(occurrence.toString()).isTrue();
        assertThat(occurrence.get("purchaseCardId").isNull()).isTrue();
    }

    private JsonNode preview(long bill, LocalDate date) throws Exception {
        return read("/api/commitments/%d/occurrences?from=%s&to=%s".formatted(bill, date, date))
                .get("occurrences").get(0);
    }

    /** The one persisted row a bill has at this point, or the earliest of them. */
    private JsonNode history(long bill) throws Exception {
        JsonNode rows = read("/api/commitments/%d/occurrences/history".formatted(bill))
                .get("content");
        return rows.get(rows.size() - 1);
    }

    private long card() throws Exception {
        return create("/api/credit-cards", """
                {"name": "Cartão %d", "brand": "VISA", "creditLimit": 5000.00,
                 "closingDay": 10, "dueDay": 17}
                """.formatted(++names));
    }

    private long account() throws Exception {
        return create("/api/accounts", """
                {"name": "Conta %d", "type": "CHECKING", "openingBalance": 1000.00}
                """.formatted(++names));
    }

    private long purchase(long card) throws Exception {
        return create("/api/credit-cards/%d/purchases".formatted(card), """
                {"description": "Assinatura", "categoryId": %d, "purchaseDate": "%s",
                 "totalAmount": 90.00, "installmentCount": 1}
                """.formatted(expense, today));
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

    private JsonNode act(long bill, LocalDate date, String action) throws Exception {
        return send(user, post(occurrence(bill, date, action)), null, 200);
    }

    private JsonNode materialize(long bill, LocalDate date) throws Exception {
        return act(bill, date, "materialize");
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
