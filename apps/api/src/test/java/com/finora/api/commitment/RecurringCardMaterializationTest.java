package com.finora.api.commitment;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.finora.api.AbstractIntegrationTest;
import com.finora.api.category.CategoryType;
import java.nio.charset.StandardCharsets;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/**
 * Card-target occurrences reuse the whole credit-card domain: cycle
 * calculator, installment allocator, limit lock and invoices. Failures leave
 * no partial artifact and stay retryable.
 */
@Transactional(propagation = Propagation.NOT_SUPPORTED)
class RecurringCardMaterializationTest extends AbstractIntegrationTest {

    @Autowired
    private JdbcTemplate jdbc;

    private TestUser user;
    private Long expenseCategory;
    private long cardId;

    @BeforeEach
    void setUp() throws Exception {
        user = registerUser();
        expenseCategory = categoryId(user, "Assinaturas", CategoryType.EXPENSE);
        MvcResult card = mockMvc.perform(post("/api/credit-cards")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name": "Cartão Recorrente", "brand": "VISA",
                                 "creditLimit": 500.00, "closingDay": 10, "dueDay": 17}
                                """))
                .andExpect(status().isCreated())
                .andReturn();
        cardId = objectMapper.readTree(
                        card.getResponse().getContentAsString(StandardCharsets.UTF_8))
                .get("id").asLong();
    }

    private long cardCommitment(String amount, int installments) throws Exception {
        MvcResult result = mockMvc.perform(post("/api/commitments")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"description": "Streaming anual", "amount": %s, "categoryId": %d,
                                 "cadence": "MONTHLY", "dueDay": 5, "startDate": "2026-01-01",
                                 "targetKind": "CREDIT_CARD_PURCHASE", "creditCardId": %d,
                                 "installmentCount": %d}
                                """.formatted(amount, expenseCategory, cardId, installments)))
                .andExpect(status().isCreated())
                .andReturn();
        return objectMapper.readTree(result.getResponse().getContentAsString(StandardCharsets.UTF_8))
                .get("id").asLong();
    }

    @Test
    void cardOccurrenceCreatesRealPurchaseOnTheCorrectInvoice() throws Exception {
        long id = cardCommitment("120.00", 2);

        MvcResult result = mockMvc.perform(
                        post("/api/commitments/%d/occurrences/2026-03-05/materialize".formatted(id))
                                .cookie(user.session()).with(csrf()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("MATERIALIZED"))
                .andExpect(jsonPath("$.cardPurchaseId").isNumber())
                .andReturn();
        long purchaseId = objectMapper.readTree(
                        result.getResponse().getContentAsString(StandardCharsets.UTF_8))
                .get("cardPurchaseId").asLong();

        // A real purchase with the exact cent-split schedule on March/April.
        mockMvc.perform(get("/api/credit-cards/%d/purchases/%d".formatted(cardId, purchaseId))
                        .cookie(user.session()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.commitmentId").value(id))
                .andExpect(jsonPath("$.installments.length()").value(2))
                .andExpect(jsonPath("$.installments[0].invoiceMonth").value("2026-03"))
                .andExpect(jsonPath("$.installments[0].amount").value(60.00))
                .andExpect(jsonPath("$.installments[1].invoiceMonth").value("2026-04"));

        // Limit consumed like any purchase.
        mockMvc.perform(get("/api/credit-cards/" + cardId).cookie(user.session()))
                .andExpect(jsonPath("$.limit.usedLimit").value(120.00));

        // Idempotent.
        mockMvc.perform(post("/api/commitments/%d/occurrences/2026-03-05/materialize".formatted(id))
                        .cookie(user.session()).with(csrf()))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("OCCURRENCE_ALREADY_MATERIALIZED"));
    }

    private long createJpyCard() throws Exception {
        MvcResult card = mockMvc.perform(post("/api/credit-cards")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name": "Cartão Iene", "brand": "VISA", "creditLimit": 500000,
                                 "closingDay": 10, "dueDay": 17, "currency": "JPY"}
                                """))
                .andExpect(status().isCreated())
                .andReturn();
        return objectMapper.readTree(
                        card.getResponse().getContentAsString(StandardCharsets.UTF_8))
                .get("id").asLong();
    }

    /** A card commitment aimed at the given card; its currency is derived from the card. */
    private long cardCommitmentOn(long targetCardId, String amount, int installments)
            throws Exception {
        MvcResult result = mockMvc.perform(post("/api/commitments")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"description": "Streaming anual", "amount": %s, "categoryId": %d,
                                 "cadence": "MONTHLY", "dueDay": 5, "startDate": "2026-01-01",
                                 "targetKind": "CREDIT_CARD_PURCHASE", "creditCardId": %d,
                                 "installmentCount": %d}
                                """.formatted(amount, expenseCategory, targetCardId, installments)))
                .andExpect(status().isCreated())
                .andReturn();
        return objectMapper.readTree(result.getResponse().getContentAsString(StandardCharsets.UTF_8))
                .get("id").asLong();
    }

    /** Materializes the March occurrence and returns the generated purchase as stored. */
    private tools.jackson.databind.JsonNode materializeMarch(long commitmentId, long targetCardId)
            throws Exception {
        MvcResult result = mockMvc.perform(post(
                                "/api/commitments/%d/occurrences/2026-03-05/materialize"
                                        .formatted(commitmentId))
                        .cookie(user.session()).with(csrf()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("MATERIALIZED"))
                .andReturn();
        long purchaseId = objectMapper.readTree(
                        result.getResponse().getContentAsString(StandardCharsets.UTF_8))
                .get("cardPurchaseId").asLong();
        MvcResult purchase = mockMvc.perform(
                        get("/api/credit-cards/%d/purchases/%d".formatted(targetCardId, purchaseId))
                                .cookie(user.session()))
                .andExpect(status().isOk())
                .andReturn();
        return objectMapper.readTree(
                purchase.getResponse().getContentAsString(StandardCharsets.UTF_8));
    }

    private static void assertWholeYen(tools.jackson.databind.JsonNode amount) {
        assertThat(amount.decimalValue().stripTrailingZeros().scale())
                .as("a yen amount has no fractional part: %s", amount)
                .isLessThanOrEqualTo(0);
    }

    @Test
    void jpyCardOccurrenceWritesWholeYenInstallments() throws Exception {
        long jpyCard = createJpyCard();
        long id = cardCommitmentOn(jpyCard, "1000", 3);

        tools.jackson.databind.JsonNode purchase = materializeMarch(id, jpyCard);

        assertThat(purchase.get("totalAmount").decimalValue()).isEqualByComparingTo("1000");
        assertWholeYen(purchase.get("totalAmount"));
        java.math.BigDecimal sum = java.math.BigDecimal.ZERO;
        for (tools.jackson.databind.JsonNode installment : purchase.get("installments")) {
            assertWholeYen(installment.get("amount"));
            sum = sum.add(installment.get("amount").decimalValue());
        }
        assertThat(purchase.get("installments").size()).isEqualTo(3);
        // 1000 yen over 3 installments: no sen to hand out, the remainder is whole yen.
        assertThat(sum).isEqualByComparingTo("1000");
        assertThat(purchase.get("installments").get(0).get("amount").decimalValue())
                .isEqualByComparingTo("333");
        assertThat(purchase.get("installments").get(2).get("amount").decimalValue())
                .isEqualByComparingTo("334");
    }

    @Test
    void staleFractionalJpyDefinitionIsRoundedToWholeYenWhenMaterialized() throws Exception {
        long jpyCard = createJpyCard();
        long id = cardCommitmentOn(jpyCard, "1500", 1);
        // The API refuses sen on a yen commitment, so a stale row is the only
        // way to carry one. The materializer must still hand the card a whole
        // yen amount instead of the 2-digit BRL-style rounding.
        jdbc.update("UPDATE commitments SET amount = 1500.40 WHERE id = ?", id);

        tools.jackson.databind.JsonNode purchase = materializeMarch(id, jpyCard);

        assertThat(purchase.get("totalAmount").decimalValue()).isEqualByComparingTo("1500");
        assertWholeYen(purchase.get("totalAmount"));
        assertWholeYen(purchase.get("installments").get(0).get("amount"));
    }

    @Test
    void brlCardOccurrenceKeepsTwoDecimals() throws Exception {
        long id = cardCommitment("120.55", 1);

        tools.jackson.databind.JsonNode purchase = materializeMarch(id, cardId);

        assertThat(purchase.get("totalAmount").decimalValue()).isEqualByComparingTo("120.55");
        assertThat(purchase.get("installments").get(0).get("amount").decimalValue())
                .isEqualByComparingTo("120.55");
    }

    @Test
    void insufficientLimitFailsRetryablyWithoutPartialArtifacts() throws Exception {
        long id = cardCommitment("600.00", 1); // above the R$ 500,00 limit

        mockMvc.perform(post("/api/commitments/%d/occurrences/2026-03-05/materialize".formatted(id))
                        .cookie(user.session()).with(csrf()))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("INSUFFICIENT_CARD_LIMIT"));

        // The failure is recorded and visible; nothing was charged.
        mockMvc.perform(get("/api/commitments/%d/occurrences?from=2026-03-01&to=2026-03-31"
                        .formatted(id)).cookie(user.session()))
                .andExpect(jsonPath("$.occurrences[0].status").value("FAILED"))
                .andExpect(jsonPath("$.occurrences[0].failureCode").value("INSUFFICIENT_CARD_LIMIT"));
        mockMvc.perform(get("/api/credit-cards/" + cardId).cookie(user.session()))
                .andExpect(jsonPath("$.limit.usedLimit").value(0.00));
        mockMvc.perform(get("/api/credit-cards/%d/purchases".formatted(cardId))
                        .cookie(user.session()))
                .andExpect(jsonPath("$.content.length()").value(0));

        // After raising the limit, retry succeeds through the same identity.
        mockMvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                        .put("/api/credit-cards/" + cardId)
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name": "Cartão Recorrente", "brand": "VISA",
                                 "creditLimit": 1000.00, "closingDay": 10, "dueDay": 17}
                                """))
                .andExpect(status().isOk());
        mockMvc.perform(post("/api/commitments/%d/occurrences/2026-03-05/retry".formatted(id))
                        .cookie(user.session()).with(csrf()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("MATERIALIZED"));
    }

    @Test
    void reversalCancelsThePurchaseThroughTheCardDomain() throws Exception {
        long id = cardCommitment("90.00", 1);
        MvcResult result = mockMvc.perform(
                        post("/api/commitments/%d/occurrences/2026-03-05/materialize".formatted(id))
                                .cookie(user.session()).with(csrf()))
                .andExpect(status().isOk())
                .andReturn();
        long purchaseId = objectMapper.readTree(
                        result.getResponse().getContentAsString(StandardCharsets.UTF_8))
                .get("cardPurchaseId").asLong();

        // Direct cancellation through the card API is redirected to the occurrence.
        mockMvc.perform(post("/api/credit-cards/%d/purchases/%d/cancel".formatted(cardId, purchaseId))
                        .cookie(user.session()).with(csrf()))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("PURCHASE_FROM_RECURRING"));

        mockMvc.perform(post("/api/commitments/%d/occurrences/2026-03-05/reverse".formatted(id))
                        .cookie(user.session()).with(csrf()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("REVERSED"))
                .andExpect(jsonPath("$.cardPurchaseId").value(purchaseId));

        // The purchase remains in history as CANCELLED and the limit is free.
        mockMvc.perform(get("/api/credit-cards/%d/purchases/%d".formatted(cardId, purchaseId))
                        .cookie(user.session()))
                .andExpect(jsonPath("$.status").value("CANCELLED"));
        mockMvc.perform(get("/api/credit-cards/" + cardId).cookie(user.session()))
                .andExpect(jsonPath("$.limit.usedLimit").value(0.00));
    }
}
