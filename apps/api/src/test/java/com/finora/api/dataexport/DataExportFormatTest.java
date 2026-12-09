package com.finora.api.dataexport;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.finora.api.account.Account;
import com.finora.api.account.AccountType;
import com.finora.api.category.Category;
import com.finora.api.category.CategoryType;
import com.finora.api.common.money.CurrencyCode;
import com.finora.api.transaction.Transaction;
import com.finora.api.transaction.TransactionType;
import java.math.BigDecimal;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.test.web.servlet.MvcResult;
import tools.jackson.databind.JsonNode;

/** Wire format of the export: headers, money places, formula protection, errors. */
class DataExportFormatTest extends DataExportTestSupport {

    private TestUser owner;

    @BeforeEach
    void registerOwner() throws Exception {
        owner = registerUser("Titular");
    }

    @Test
    void csvResponseIsAnAttachmentThatIsNeverCached() throws Exception {
        MvcResult result = exportResult("/api/exports/accounts.csv", owner);

        assertThat(result.getResponse().getStatus()).isEqualTo(200);
        assertThat(result.getResponse().getHeader("Content-Disposition"))
                .startsWith("attachment").contains("accounts").endsWith(".csv\"");
        assertThat(result.getResponse().getHeader("Cache-Control")).contains("no-store");
        assertThat(result.getResponse().getContentType()).startsWith("text/csv");
        assertThat(result.getResponse().getCharacterEncoding()).isEqualToIgnoringCase("UTF-8");
    }

    @Test
    void jsonResponseIsAnAttachmentThatIsNeverCached() throws Exception {
        MvcResult result = exportResult("/api/exports/all.json", owner);

        assertThat(result.getResponse().getHeader("Content-Disposition"))
                .startsWith("attachment").endsWith(".json\"");
        assertThat(result.getResponse().getHeader("Cache-Control")).contains("no-store");
        assertThat(result.getResponse().getContentType()).startsWith("application/json");
    }

    @Test
    void amountsUseTheDecimalPlacesOfTheirOwnCurrency() throws Exception {
        accounts.save(new Account(owner.id(), "Reais", AccountType.CHECKING,
                new BigDecimal("1234.5"), 1, CurrencyCode.BRL));
        accounts.save(new Account(owner.id(), "Ienes", AccountType.CASH,
                new BigDecimal("1500.00"), 2, CurrencyCode.JPY));

        String body = exportBody("/api/exports/accounts.csv", owner);

        assertThat(dataLines(body)).anyMatch(line -> line.contains(",Reais,CHECKING,1234.50,BRL,false,"));
        assertThat(dataLines(body)).anyMatch(line -> line.contains(",Ienes,CASH,1500,JPY,false,"));
    }

    @Test
    void textCellsThatCouldBeFormulasLeavePrefixedAndNumbersDoNot() throws Exception {
        Category category = categoryRepository.save(
                new Category(owner.id(), "=cat", CategoryType.EXPENSE));
        Transaction tx = new Transaction(owner.id(), TransactionType.EXPENSE, new BigDecimal("9.90"),
                "=HYPERLINK(\"http://x\")", today(), category);
        tx.setNotes("-leading, comma");
        transactions.save(tx);

        String body = exportBody("/api/exports/transactions.csv", owner);

        assertThat(body).contains(",9.90,BRL,\"'=HYPERLINK(\"\"http://x\"\")\",");
        assertThat(body).contains(",'=cat,");
        assertThat(body).contains("\"'-leading, comma\"");
    }

    @Test
    void jsonKeepsMoneyAsNumbersWithTheCurrencyPlacesAndRateAsString() throws Exception {
        accounts.save(new Account(owner.id(), "Ienes", AccountType.CASH,
                new BigDecimal("1500.00"), 1, CurrencyCode.JPY));
        accounts.save(new Account(owner.id(), "Reais", AccountType.CHECKING,
                new BigDecimal("10.5"), 2, CurrencyCode.BRL));
        seedRate();

        String body = exportBody("/api/exports/all.json", owner);
        JsonNode root = objectMapper.readTree(body);

        assertThat(body).contains("\"openingBalance\":1500,").contains("\"openingBalance\":10.50,");
        assertThat(root.get("accounts").get(0).get("openingBalance").isNumber()).isTrue();
        assertThat(root.at("/exchangeRates/0/rate").isString()).isTrue();
        assertThat(root.at("/exchangeRates/0/rate").asString()).isEqualTo("5.4321000000");
        assertThat(root.get("coveredSets")).extracting(JsonNode::asString)
                .containsExactlyInAnyOrder("transactions", "accounts", "categories", "creditCards",
                        "goals", "wishlist", "exchangeRates", "settings");
    }

    private void seedRate() {
        exchangeRates.save(new com.finora.api.exchangerate.ExchangeRate(owner.id(),
                CurrencyCode.USD, CurrencyCode.BRL, today(), new BigDecimal("5.4321"),
                com.finora.api.exchangerate.RateSource.MANUAL));
    }

    @Test
    void unknownDatasetIsAProblemDetailsNotFound() throws Exception {
        mockMvc.perform(post("/api/exports/budgets.csv").cookie(owner.session()).with(csrf()))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.status").value(404));
        mockMvc.perform(post("/api/exports/all.csv").cookie(owner.session()).with(csrf()))
                .andExpect(status().isNotFound());
    }

    @Test
    void getIsNotAllowedBecauseTheExportIsAPost() throws Exception {
        mockMvc.perform(get("/api/exports/accounts.csv").cookie(owner.session()))
                .andExpect(status().isMethodNotAllowed());
    }

    @Test
    void anonymousCallerGets401() throws Exception {
        mockMvc.perform(post("/api/exports/accounts.csv").with(csrf()))
                .andExpect(status().isUnauthorized());
    }

    @Test
    void ownerComesFromTheSessionNeverFromTheQuery() throws Exception {
        TestUser other = registerUser("Outro");
        accounts.save(new Account(other.id(), "conta-do-outro", AccountType.CHECKING,
                BigDecimal.TEN, 1, CurrencyCode.BRL));

        MvcResult result = mockMvc.perform(post("/api/exports/accounts.csv")
                        .param("userId", String.valueOf(other.id()))
                        .cookie(owner.session()).with(csrf()))
                .andReturn();
        result.getAsyncResult(30_000);
        String body = mockMvc.perform(
                        org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                                .asyncDispatch(result))
                .andReturn().getResponse().getContentAsString();

        assertThat(body).doesNotContain("conta-do-outro");
    }
}
