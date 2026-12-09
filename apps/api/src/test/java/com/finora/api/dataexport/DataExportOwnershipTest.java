package com.finora.api.dataexport;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import tools.jackson.databind.JsonNode;

/**
 * RF-15: seven calls (six CSV sets and {@code all.json}) times two users, each
 * seeing only their own rows; and a POST without the CSRF token is refused.
 */
class DataExportOwnershipTest extends DataExportTestSupport {

    private static final Map<String, String> HEADERS = Map.of(
            "transactions", "id,type,amount,currency,description,date,categoryId,categoryName,"
                    + "accountId,accountName,paymentMethod,legacyCredit,financiallyActive,"
                    + "wishlistItemId,commitmentId,statementImportItemId,notes,version",
            "accounts", "id,name,type,openingBalance,currency,archived,displayOrder",
            "categories", "id,name,type,active,isDefault",
            "credit-cards", "id,name,issuer,brand,lastFourDigits,closingDay,dueDay,"
                    + "defaultPaymentAccountId,creditLimit,currency,archived",
            "goals", "id,name,targetAmount,currentAmount,currency,targetDate,archived,version",
            "wishlist", "id,name,notes,categoryId,categoryName,referencePrice,targetPrice,"
                    + "currency,priority,desiredDate,status,version");

    private static final Map<String, String> TABLES = Map.of(
            "transactions", "transactions",
            "accounts", "accounts",
            "categories", "categories",
            "credit-cards", "credit_cards",
            "goals", "goals",
            "wishlist", "wishlist_items");

    private TestUser alice;
    private TestUser bruno;

    @BeforeEach
    void twoUsersWithData() throws Exception {
        alice = registerUser("Alice");
        bruno = registerUser("Bruno");
        seedMarkerRows(alice, "alice" + alice.id());
        seedMarkerRows(bruno, "bruno" + bruno.id());
    }

    private String marker(TestUser user) {
        return (user == alice ? "alice" : "bruno") + user.id();
    }

    private TestUser other(TestUser user) {
        return user == alice ? bruno : alice;
    }

    @ParameterizedTest
    @ValueSource(strings = {"transactions", "accounts", "categories", "credit-cards", "goals", "wishlist"})
    void csvHasTheContractHeaderAndOnlyTheCallersRows(String dataset) throws Exception {
        for (TestUser caller : new TestUser[] {alice, bruno}) {
            String body = exportBody("/api/exports/" + dataset + ".csv", caller);

            assertThat(headerLine(body)).isEqualTo(HEADERS.get(dataset));
            assertThat(dataLines(body)).hasSize((int) count(TABLES.get(dataset), caller.id()));
            assertThat(body).contains(marker(caller));
            assertThat(body).doesNotContain(marker(other(caller)));
        }
    }

    @Test
    void transactionsCsvCarriesFinanciallyActive() throws Exception {
        String body = exportBody("/api/exports/transactions.csv", alice);

        assertThat(headerLine(body).split(",")).contains("financiallyActive", "amount", "currency");
        assertThat(dataLines(body)).singleElement().asString()
                .contains(",42.00,BRL,").contains(",false,true,");
    }

    @Test
    void allJsonHasTheCallersRowsOnlyInEverySet() throws Exception {
        for (TestUser caller : new TestUser[] {alice, bruno}) {
            String body = exportBody("/api/exports/all.json", caller);
            JsonNode root = objectMapper.readTree(body);

            assertThat(root.get("schemaVersion").asInt()).isEqualTo(1);
            assertThat(root.at("/settings/baseCurrency").asString()).isEqualTo("BRL");
            assertThat(root.get("transactions")).hasSize((int) count("transactions", caller.id()));
            assertThat(root.get("accounts")).hasSize((int) count("accounts", caller.id()));
            assertThat(root.get("categories")).hasSize((int) count("categories", caller.id()));
            assertThat(root.get("creditCards")).hasSize((int) count("credit_cards", caller.id()));
            assertThat(root.get("goals")).hasSize((int) count("goals", caller.id()));
            assertThat(root.get("wishlist")).hasSize((int) count("wishlist_items", caller.id()));
            assertThat(root.get("exchangeRates")).hasSize((int) count("exchange_rates", caller.id()));
            assertThat(body).contains(marker(caller));
            assertThat(body).doesNotContain(marker(other(caller)));
        }
    }

    @Test
    void postWithoutTheCsrfTokenIsRefusedForCsvAndJson() throws Exception {
        mockMvc.perform(post("/api/exports/transactions.csv").cookie(alice.session()))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("CSRF_INVALID"));
        mockMvc.perform(post("/api/exports/all.json").cookie(alice.session()))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("CSRF_INVALID"));
    }
}
