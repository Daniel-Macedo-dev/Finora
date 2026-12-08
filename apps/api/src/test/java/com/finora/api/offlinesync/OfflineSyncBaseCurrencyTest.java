package com.finora.api.offlinesync;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.finora.api.category.CategoryType;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import tools.jackson.databind.JsonNode;

/**
 * A mutation queued under one base currency must never be replayed under
 * another.
 *
 * <p>Every test moves the base to USD while the ledger is still empty (the only
 * moment the API allows it), then replays mutations that claim to have been
 * queued under BRL -- or that claim nothing, which a pre-multi-currency client
 * does and which is read as BRL.
 */
class OfflineSyncBaseCurrencyTest extends OfflineSyncTestSupport {

    private static final String BUDGET_PAYLOAD = """
            {"month":"2026-07","categoryId":%d,"limitAmount":800.00}
            """;

    @Autowired
    private MutationReceiptRepository receipts;

    private TestUser user;
    private Long foodCategory;

    @BeforeEach
    void setUp() throws Exception {
        user = registerUser();
        foodCategory = categoryId(user, "Alimentação", CategoryType.EXPENSE);
    }

    // ---- budgets ---------------------------------------------------------

    @Test
    void aBudgetCreateQueuedUnderBrlIsRefusedOnceTheBaseMovedToUsd() throws Exception {
        changeBaseTo("USD");
        UUID mutationId = UUID.randomUUID();
        UUID resourceId = UUID.randomUUID();
        String payload = BUDGET_PAYLOAD.formatted(foodCategory);

        JsonNode result = syncResults(user,
                withBase(create(mutationId, "BUDGET", resourceId, payload), "BRL")).get(0);

        assertConflictBaseChanged(result);
        assertThat(budgetCount()).as("nothing written").isZero();
        assertThat(receipts.findByUserIdAndClientMutationId(user.id(), mutationId))
                .as("no receipt: the refusal is not a decision to remember").isEmpty();

        // The same mutation re-queued under the base the client now sees applies.
        JsonNode retried = syncResults(user, withBase(
                create(UUID.randomUUID(), "BUDGET", resourceId, payload), "USD")).get(0);
        assertThat(retried.get("status").stringValue()).isEqualTo("APPLIED");
        assertThat(budgetCount()).isEqualTo(1);
    }

    @Test
    void aBrlQueuedBudgetIsAConflictUnderJpyNeverAFractionRejectionAndOnlyWholeYenApply()
            throws Exception {
        changeBaseTo("JPY");
        UUID resourceId = UUID.randomUUID();
        UUID mutationId = UUID.randomUUID();
        String cents = BUDGET_PAYLOAD.formatted(foodCategory).replace("800.00", "800.50");

        // Queued under BRL, 800.50 is a valid amount: the base is what moved.
        JsonNode stale = syncResults(user,
                withBase(create(mutationId, "BUDGET", resourceId, cents), "BRL")).get(0);
        assertConflictBaseChanged(stale);
        assertThat(budgetCount()).as("nothing written").isZero();
        assertThat(receipts.findByUserIdAndClientMutationId(user.id(), mutationId)).isEmpty();

        // Re-queued under JPY with the same fractional amount: now it is invalid.
        JsonNode fractional = syncResults(user, withBase(
                create(UUID.randomUUID(), "BUDGET", resourceId, cents), "JPY")).get(0);
        assertThat(fractional.get("status").stringValue()).isEqualTo("REJECTED");
        assertThat(fractional.get("error").get("code").stringValue())
                .isEqualTo("CURRENCY_FRACTION_INVALID");
        assertThat(budgetCount()).as("nothing written").isZero();

        // Whole yen apply, denominated in JPY.
        JsonNode whole = syncResults(user, withBase(create(UUID.randomUUID(), "BUDGET", resourceId,
                BUDGET_PAYLOAD.formatted(foodCategory)), "JPY")).get(0);
        assertThat(whole.get("status").stringValue()).isEqualTo("APPLIED");
        mockMvc.perform(get("/api/budgets").cookie(user.session()).param("month", "2026-07"))
                .andExpect(jsonPath("$.budgets.length()").value(1))
                .andExpect(jsonPath("$.budgets[0].currency").value("JPY"))
                .andExpect(jsonPath("$.budgets[0].limitAmount").value(800));
    }

    @Test
    void anEnvelopeWithoutBaseCurrencyIsReadAsBrlAndConflictsUnderUsd() throws Exception {
        changeBaseTo("USD");

        JsonNode result = syncResults(user, create(UUID.randomUUID(), "BUDGET",
                UUID.randomUUID(), BUDGET_PAYLOAD.formatted(foodCategory))).get(0);

        assertConflictBaseChanged(result);
        assertThat(budgetCount()).isZero();
    }

    @Test
    void anEnvelopeWithoutBaseCurrencyStillAppliesUnderTheDefaultBrlBase() throws Exception {
        JsonNode result = syncResults(user, create(UUID.randomUUID(), "BUDGET",
                UUID.randomUUID(), BUDGET_PAYLOAD.formatted(foodCategory))).get(0);

        assertThat(result.get("status").stringValue()).isEqualTo("APPLIED");
        assertThat(budgetCount()).isEqualTo(1);
    }

    @Test
    void aBudgetUpdateQueuedUnderBrlIsRefusedUnderUsd() throws Exception {
        changeBaseTo("USD");
        JsonNode created = createBudgetOnline("800.00");
        long id = created.get("id").asLong();
        long version = created.get("version").asLong();
        String payload = """
                {"month":"2026-07","categoryId":%d,"limitAmount":900.00}
                """.formatted(foodCategory);

        JsonNode stale = syncResults(user, withBase(
                update(UUID.randomUUID(), "BUDGET", id, version, payload), "BRL")).get(0);
        assertConflictBaseChanged(stale);
        mockMvc.perform(get("/api/budgets").cookie(user.session()).param("month", "2026-07"))
                .andExpect(jsonPath("$.budgets[0].limitAmount").value(800.00));

        JsonNode current = syncResults(user, withBase(
                update(UUID.randomUUID(), "BUDGET", id, version, payload), "USD")).get(0);
        assertThat(current.get("status").stringValue()).isEqualTo("APPLIED");
    }

    @Test
    void aBudgetDeleteIsNotBaseSensitive() throws Exception {
        changeBaseTo("USD");
        JsonNode created = createBudgetOnline("800.00");

        JsonNode result = syncResults(user, withBase(deleteMutation(UUID.randomUUID(), "BUDGET",
                created.get("id").asLong(), created.get("version").asLong()), "BRL")).get(0);

        assertThat(result.get("status").stringValue()).isEqualTo("APPLIED");
        assertThat(budgetCount()).isZero();
    }

    // ---- transactions ----------------------------------------------------

    @Test
    void aTransactionCreateWithNoAccountAndNoCurrencyIsBaseSensitive() throws Exception {
        changeBaseTo("USD");

        JsonNode result = syncResults(user, withBase(create(UUID.randomUUID(), "TRANSACTION",
                UUID.randomUUID(), transactionPayload(foodCategory, "10.00", "Sem moeda")),
                "BRL")).get(0);

        assertConflictBaseChanged(result);
        mockMvc.perform(get("/api/transactions").cookie(user.session()).param("month", "2026-07"))
                .andExpect(jsonPath("$.totalElements").value(0));
    }

    @Test
    void aTransactionCreateWithAnExplicitCurrencyIsNeverBaseSensitive() throws Exception {
        changeBaseTo("USD");

        JsonNode result = syncResults(user, withBase(create(UUID.randomUUID(), "TRANSACTION",
                UUID.randomUUID(), """
                {"type":"EXPENSE","amount":10.00,"description":"Em reais","date":"2026-07-15",
                 "categoryId":%d,"currency":"BRL"}
                """.formatted(foodCategory)), "BRL")).get(0);

        assertThat(result.get("status").stringValue()).isEqualTo("APPLIED");
        assertThat(result.get("result").get("currency").stringValue()).isEqualTo("BRL");
    }

    @Test
    void aTransactionCreateWithAnAccountIsNeverBaseSensitive() throws Exception {
        changeBaseTo("USD");
        long accountId = createAccountOnline("BRL");

        JsonNode result = syncResults(user, withBase(create(UUID.randomUUID(), "TRANSACTION",
                UUID.randomUUID(), """
                {"type":"EXPENSE","amount":10.00,"description":"Na conta","date":"2026-07-15",
                 "categoryId":%d,"accountId":%d}
                """.formatted(foodCategory, accountId)), "BRL")).get(0);

        assertThat(result.get("status").stringValue()).isEqualTo("APPLIED");
        assertThat(result.get("result").get("currency").stringValue()).isEqualTo("BRL");
    }

    @Test
    void transactionUpdateAndDeleteAreNotBaseSensitive() throws Exception {
        changeBaseTo("USD");
        long id = createTransactionOnline(user, foodCategory, "10.00", "Original");

        JsonNode update = syncResults(user, withBase(update(UUID.randomUUID(), "TRANSACTION", id,
                0, transactionPayload(foodCategory, "11.00", "Editada")), "BRL")).get(0);
        assertThat(update.get("status").stringValue()).isEqualTo("APPLIED");

        long version = update.get("version").asLong();
        JsonNode removal = syncResults(user, withBase(
                deleteMutation(UUID.randomUUID(), "TRANSACTION", id, version), "BRL")).get(0);
        assertThat(removal.get("status").stringValue()).isEqualTo("APPLIED");
    }

    // ---- goals and wishlist ---------------------------------------------

    @Test
    void aGoalCreateWithoutCurrencyIsBaseSensitive() throws Exception {
        changeBaseTo("USD");

        JsonNode result = syncResults(user, withBase(create(UUID.randomUUID(), "GOAL",
                UUID.randomUUID(), """
                {"name":"Viagem","targetAmount":1000.00}
                """), "BRL")).get(0);

        assertConflictBaseChanged(result);
    }

    @Test
    void aGoalCreateWithAnExplicitCurrencyIsNotBaseSensitive() throws Exception {
        changeBaseTo("USD");

        JsonNode result = syncResults(user, withBase(create(UUID.randomUUID(), "GOAL",
                UUID.randomUUID(), """
                {"name":"Viagem","targetAmount":1000.00,"currency":"BRL"}
                """), "BRL")).get(0);

        assertThat(result.get("status").stringValue()).isEqualTo("APPLIED");
    }

    @Test
    void aGoalUpdateIsNotBaseSensitive() throws Exception {
        changeBaseTo("USD");
        String body = mockMvc.perform(post("/api/goals").cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"Viagem\",\"targetAmount\":1000.00}"))
                .andExpect(status().isCreated())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        JsonNode goal = objectMapper.readTree(body);

        JsonNode result = syncResults(user, withBase(update(UUID.randomUUID(), "GOAL",
                goal.get("id").asLong(), goal.get("version").asLong(),
                "{\"name\":\"Viagem longa\",\"targetAmount\":1200.00}"), "BRL")).get(0);

        assertThat(result.get("status").stringValue()).isEqualTo("APPLIED");
    }

    @Test
    void aWishlistItemCreateWithoutCurrencyIsBaseSensitive() throws Exception {
        changeBaseTo("USD");

        JsonNode result = syncResults(user, withBase(create(UUID.randomUUID(), "WISHLIST_ITEM",
                UUID.randomUUID(), "{\"name\":\"Notebook\",\"priority\":\"HIGH\"}"),
                "BRL")).get(0);

        assertConflictBaseChanged(result);
    }

    @Test
    void aWishlistItemCreateWithAnExplicitCurrencyIsNotBaseSensitive() throws Exception {
        changeBaseTo("USD");

        JsonNode result = syncResults(user, withBase(create(UUID.randomUUID(), "WISHLIST_ITEM",
                UUID.randomUUID(),
                "{\"name\":\"Notebook\",\"priority\":\"HIGH\",\"currency\":\"BRL\"}"),
                "BRL")).get(0);

        assertThat(result.get("status").stringValue()).isEqualTo("APPLIED");
    }

    // ---- idempotency and wording ----------------------------------------

    @Test
    void aLostResponseRetryOfAnAppliedMutationStillReturnsAlreadyApplied() throws Exception {
        changeBaseTo("USD");
        String envelope = withBase(create(UUID.randomUUID(), "BUDGET", UUID.randomUUID(),
                BUDGET_PAYLOAD.formatted(foodCategory)), "USD");

        JsonNode first = syncResults(user, envelope).get(0);
        JsonNode retry = syncResults(user, envelope).get(0);

        assertThat(first.get("status").stringValue()).isEqualTo("APPLIED");
        assertThat(retry.get("status").stringValue()).isEqualTo("ALREADY_APPLIED");
        assertThat(retry.get("resourceId").asLong()).isEqualTo(first.get("resourceId").asLong());
        assertThat(budgetCount()).isEqualTo(1);
    }

    @Test
    void aLegacyEnvelopeRetryStillReturnsAlreadyApplied() throws Exception {
        String envelope = create(UUID.randomUUID(), "BUDGET", UUID.randomUUID(),
                BUDGET_PAYLOAD.formatted(foodCategory));

        assertThat(syncResults(user, envelope).get(0).get("status").stringValue())
                .isEqualTo("APPLIED");
        assertThat(syncResults(user, envelope).get(0).get("status").stringValue())
                .isEqualTo("ALREADY_APPLIED");
    }

    @Test
    void theConflictOffersOnlyEditAndRetryAndDiscardLocalAndNamesBothCurrencies()
            throws Exception {
        changeBaseTo("EUR");

        JsonNode result = syncResults(user, withBase(create(UUID.randomUUID(), "BUDGET",
                UUID.randomUUID(), BUDGET_PAYLOAD.formatted(foodCategory)), "BRL")).get(0);

        JsonNode conflict = result.get("conflict");
        assertThat(conflict.get("conflictType").stringValue()).isEqualTo("BASE_CURRENCY_CHANGED");
        List<String> options = conflict.get("resolutionOptions").valueStream()
                .map(JsonNode::stringValue).toList();
        assertThat(options).containsExactlyInAnyOrder("EDIT_AND_RETRY", "DISCARD_LOCAL");
        assertThat(conflict.get("detail").stringValue()).contains("BRL").contains("EUR");
    }

    // ---- helpers ---------------------------------------------------------

    private void assertConflictBaseChanged(JsonNode result) {
        assertThat(result.get("status").stringValue()).isEqualTo("CONFLICT");
        assertThat(result.get("conflict").get("conflictType").stringValue())
                .isEqualTo("BASE_CURRENCY_CHANGED");
    }

    /** Only possible while the ledger is empty, which is how every test starts. */
    private void changeBaseTo(String currency) throws Exception {
        changeBaseTo(user, currency);
    }

    private JsonNode createBudgetOnline(String limit) throws Exception {
        String body = mockMvc.perform(post("/api/budgets").cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"month\":\"2026-07\",\"categoryId\":%d,\"limitAmount\":%s}"
                                .formatted(foodCategory, limit)))
                .andExpect(status().isCreated())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        return objectMapper.readTree(body);
    }

    private long createAccountOnline(String currency) throws Exception {
        String body = mockMvc.perform(post("/api/accounts").cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name":"Conta","type":"CHECKING","openingBalance":0,
                                 "currency":"%s"}
                                """.formatted(currency)))
                .andExpect(status().isCreated())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        return objectMapper.readTree(body).get("id").asLong();
    }

    private int budgetCount() throws Exception {
        String body = mockMvc.perform(get("/api/budgets").cookie(user.session())
                        .param("month", "2026-07"))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        return objectMapper.readTree(body).get("budgets").size();
    }
}
