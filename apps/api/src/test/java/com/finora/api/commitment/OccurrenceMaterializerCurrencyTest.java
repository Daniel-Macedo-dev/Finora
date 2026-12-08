package com.finora.api.commitment;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.finora.api.AbstractIntegrationTest;
import com.finora.api.category.CategoryType;
import java.nio.charset.StandardCharsets;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/**
 * A materialized occurrence becomes a real transaction in the commitment's own
 * currency, which is the currency of the destination account. The transaction
 * row is bound to its account by a composite (account, currency) foreign key,
 * so a transaction left at the default currency would be rejected for any
 * non-BRL account. Runs without the test transaction because each attempt
 * commits in its own transaction (REQUIRES_NEW).
 */
@Transactional(propagation = Propagation.NOT_SUPPORTED)
class OccurrenceMaterializerCurrencyTest extends AbstractIntegrationTest {

    private TestUser user;
    private Long expenseCategory;

    @BeforeEach
    void setUp() throws Exception {
        user = registerUser();
        expenseCategory = categoryId(user, "Assinaturas", CategoryType.EXPENSE);
    }

    private long createAccount(String name, String currency, String openingBalance)
            throws Exception {
        MvcResult result = mockMvc.perform(post("/api/accounts")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name": "%s", "type": "CHECKING", "openingBalance": %s,
                                 "currency": "%s"}
                                """.formatted(name, openingBalance, currency)))
                .andExpect(status().isCreated())
                .andReturn();
        return json(result).get("id").asLong();
    }

    private long createAccountCommitment(String amount, String currency, long accountId)
            throws Exception {
        MvcResult result = mockMvc.perform(post("/api/commitments")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"description": "Assinatura %s", "amount": %s, "categoryId": %d,
                                 "cadence": "MONTHLY", "dueDay": 10, "startDate": "2026-01-01",
                                 "targetKind": "ACCOUNT_TRANSACTION", "accountId": %d,
                                 "paymentMethod": "PIX"}
                                """.formatted(currency, amount, expenseCategory, accountId)))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.currency").value(currency))
                .andReturn();
        return json(result).get("id").asLong();
    }

    private long materialize(long commitmentId) throws Exception {
        MvcResult result = mockMvc.perform(
                        post("/api/commitments/%d/occurrences/2026-03-10/materialize"
                                .formatted(commitmentId))
                                .cookie(user.session()).with(csrf()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("MATERIALIZED"))
                .andExpect(jsonPath("$.transactionId").isNumber())
                .andReturn();
        return json(result).get("transactionId").asLong();
    }

    private tools.jackson.databind.JsonNode json(MvcResult result) throws Exception {
        return objectMapper.readTree(
                result.getResponse().getContentAsString(StandardCharsets.UTF_8));
    }

    @Test
    void usdCommitmentOnUsdAccountMaterializesAUsdTransaction() throws Exception {
        long accountId = createAccount("Conta Dólar", "USD", "1000.00");
        long commitmentId = createAccountCommitment("12.50", "USD", accountId);

        long transactionId = materialize(commitmentId);

        mockMvc.perform(get("/api/transactions/" + transactionId).cookie(user.session()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.type").value("EXPENSE"))
                .andExpect(jsonPath("$.currency").value("USD"))
                .andExpect(jsonPath("$.amount").value(12.50))
                .andExpect(jsonPath("$.account.id").value(accountId));
        mockMvc.perform(get("/api/accounts/" + accountId).cookie(user.session()))
                .andExpect(jsonPath("$.currentBalance").value(987.50));
    }

    @Test
    void jpyCommitmentOnJpyAccountMaterializesAWholeYenTransaction() throws Exception {
        long accountId = createAccount("Conta Iene", "JPY", "200000");
        long commitmentId = createAccountCommitment("85000", "JPY", accountId);

        long transactionId = materialize(commitmentId);

        mockMvc.perform(get("/api/transactions/" + transactionId).cookie(user.session()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.type").value("EXPENSE"))
                .andExpect(jsonPath("$.currency").value("JPY"))
                .andExpect(jsonPath("$.amount").value(85000))
                .andExpect(jsonPath("$.account.id").value(accountId));
        mockMvc.perform(get("/api/accounts/" + accountId).cookie(user.session()))
                .andExpect(jsonPath("$.currentBalance").value(115000));
    }

    @Test
    void brlCommitmentOnBrlAccountStillMaterializesABrlTransaction() throws Exception {
        long accountId = createAccount("Conta Real", "BRL", "2500.00");
        long commitmentId = createAccountCommitment("99.90", "BRL", accountId);

        long transactionId = materialize(commitmentId);

        mockMvc.perform(get("/api/transactions/" + transactionId).cookie(user.session()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.currency").value("BRL"))
                .andExpect(jsonPath("$.amount").value(99.90));
        mockMvc.perform(get("/api/accounts/" + accountId).cookie(user.session()))
                .andExpect(jsonPath("$.currentBalance").value(2400.10));
    }
}
