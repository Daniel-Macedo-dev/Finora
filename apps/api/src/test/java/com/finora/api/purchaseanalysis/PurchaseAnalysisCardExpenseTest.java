package com.finora.api.purchaseanalysis;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.finora.api.common.money.CurrencyCode;
import com.finora.api.financialcontext.FinancialContextCardFixtures;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.MediaType;
import tools.jackson.databind.JsonNode;

/** "Posso comprar isso?" reads an average surplus that already paid for the card. */
class PurchaseAnalysisCardExpenseTest extends FinancialContextCardFixtures {

    /** 3 000 in and 1 000 out of the account a month: 2 000 to spare before the card. */
    @BeforeEach
    void ledgerHistory() throws Exception {
        mockMvc.perform(put("/api/settings")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"baseCurrency": "BRL", "minimumCashBuffer": 0,
                                 "maxInstallmentCommitmentRatio": 0.9,
                                 "monthlyOpportunityRate": 0, "budgetWarningThreshold": 0.8}
                                """))
                .andExpect(status().isOk());
        for (int back = 1; back <= 3; back++) {
            income("3000.00", back, CurrencyCode.BRL);
            expense("1000.00", back, CurrencyCode.BRL);
        }
        account("1000.00", CurrencyCode.BRL);
    }

    private void cardHistory(CurrencyCode currency, String amount) throws Exception {
        long card = card(currency);
        for (int back = 1; back <= 3; back++) {
            purchase(card, amount, back, 1);
        }
    }

    private long item(String option) throws Exception {
        String response = mockMvc.perform(post("/api/wishlist")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name": "Notebook", "priority": "MEDIUM"}
                                """))
                .andExpect(status().isCreated())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        long id = objectMapper.readTree(response).get("id").asLong();
        mockMvc.perform(post("/api/wishlist/{id}/options", id)
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(option))
                .andExpect(status().isCreated());
        return id;
    }

    private JsonNode installmentAnalysis() throws Exception {
        long id = item("""
                {"merchant": "Loja", "kind": "INSTALLMENT", "basePrice": 6000.00,
                 "shipping": 0, "fees": 0, "installmentCount": 6,
                 "installmentAmount": 1000.00}
                """);
        return read("/api/wishlist/" + id + "/analysis");
    }

    private static List<String> codes(JsonNode array) {
        List<String> codes = new ArrayList<>();
        array.forEach(node -> codes.add(node.get("code").asString()));
        return codes;
    }

    private static BigDecimal decimal(JsonNode body, String pointer) {
        JsonNode value = body.at(pointer);
        assertThat(value.isNumber()).as("%s in %s", pointer, body).isTrue();
        return value.decimalValue();
    }

    @Test
    void withoutACardTheInstallmentFits() throws Exception {
        JsonNode body = installmentAnalysis();

        assertThat(body.at("/options/0/safe").asBoolean()).isTrue();
        assertThat(body.at("/recommendation/type").asString()).isEqualTo("BUY_INSTALLMENT");
        assertThat(decimal(body, "/assumptions/avgMonthlySurplus")).isEqualByComparingTo("2000");
    }

    @Test
    void anInstallmentThatFitTheLedgerDoesNotFitOnceTheCardIsCounted() throws Exception {
        cardHistory(CurrencyCode.BRL, "1200.00");

        JsonNode body = installmentAnalysis();

        assertThat(decimal(body, "/assumptions/avgMonthlyExpense")).isEqualByComparingTo("2200");
        assertThat(decimal(body, "/assumptions/avgMonthlySurplus")).isEqualByComparingTo("800");
        assertThat(body.at("/options/0/safe").asBoolean()).isFalse();
        assertThat(codes(body.at("/options/0/issues")))
                .containsExactly("INSTALLMENT_EXCEEDS_SURPLUS");
        assertThat(body.at("/recommendation/type").asString()).isEqualTo("WAIT");
    }

    @Test
    void theWaitIsCountedInMonthsOfWhatTheCardLeaves() throws Exception {
        cardHistory(CurrencyCode.BRL, "1200.00");
        long id = item("""
                {"merchant": "Loja", "kind": "CASH", "basePrice": 5000.00,
                 "shipping": 0, "fees": 0}
                """);

        JsonNode body = read("/api/wishlist/" + id + "/analysis");

        // 4 000 short at 800 a month.
        assertThat(body.at("/recommendation/estimatedMonthsToAfford").asInt()).isEqualTo(5);
    }

    @Test
    void aForeignCardHistoryWithoutARateAsksForTheRate() throws Exception {
        cardHistory(CurrencyCode.USD, "100.00");

        JsonNode body = installmentAnalysis();

        assertThat(body.get("availability").asString()).isEqualTo("EXCHANGE_RATE_REQUIRED");
        assertThat(codes(body.get("unavailableReasons")))
                .contains("EXPENSE_HISTORY_INCOMPLETE");
    }

    @Test
    void aForeignCardHistoryWithRatesIsCountedInTheBaseCurrency() throws Exception {
        cardHistory(CurrencyCode.USD, "240.00");
        for (int back = 1; back <= 3; back++) {
            rate(CurrencyCode.USD, month.minusMonths(back).atEndOfMonth(), "5.00");
        }
        rate(CurrencyCode.USD, today, "5.00");

        JsonNode body = installmentAnalysis();

        assertThat(body.get("availability").asString()).isEqualTo("AVAILABLE");
        assertThat(decimal(body, "/assumptions/avgMonthlyExpense")).isEqualByComparingTo("2200");
        assertThat(decimal(body, "/assumptions/avgMonthlySurplus")).isEqualByComparingTo("800");
        assertThat(body.at("/options/0/safe").asBoolean()).isFalse();
    }
}
