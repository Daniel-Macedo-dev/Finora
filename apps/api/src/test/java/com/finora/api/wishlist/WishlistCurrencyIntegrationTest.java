package com.finora.api.wishlist;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.finora.api.AbstractIntegrationTest;
import com.finora.api.category.CategoryType;
import java.nio.charset.StandardCharsets;
import org.junit.jupiter.api.Test;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.ResultActions;

/**
 * A wishlist item is priced in one currency, and everything hanging off it --
 * options, the card that would finance them, the account that would pay --
 * has to agree, because Finora cannot convert between them.
 */
class WishlistCurrencyIntegrationTest extends AbstractIntegrationTest {

    @Test
    void itemWithoutCurrencyUsesBaseCurrency() throws Exception {
        TestUser user = registerUser();

        createItem(user, "Notebook", null)
                .andExpect(jsonPath("$.currency").value("BRL"));
    }

    @Test
    void itemKeepsAnExplicitForeignCurrency() throws Exception {
        TestUser user = registerUser();

        createItem(user, "Notebook", "USD")
                .andExpect(jsonPath("$.currency").value("USD"));
    }

    @Test
    void itemCurrencyCannotBeChanged() throws Exception {
        TestUser user = registerUser();
        long item = idOf(createItem(user, "Notebook", "USD").andReturn());

        mockMvc.perform(put("/api/wishlist/{id}", item)
                        .cookie(user.session())
                        .with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(itemBody("Notebook", "BRL", categoryFor(user))))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("CURRENCY_IMMUTABLE"));
    }

    @Test
    void optionsAreReadInTheItemCurrency() throws Exception {
        TestUser user = registerUser();
        long item = idOf(createItem(user, "Notebook", "USD").andReturn());

        addCashOption(user, item, "1200.00").andExpect(status().isCreated());

        mockMvc.perform(get("/api/wishlist/{id}", item).cookie(user.session()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.currency").value("USD"));
    }

    @Test
    void anInstallmentOptionCannotUseACardInAnotherCurrency() throws Exception {
        TestUser user = registerUser();
        long item = idOf(createItem(user, "Notebook", "USD").andReturn());
        long brlCard = createCard(user, "Cartão BRL", "BRL");

        mockMvc.perform(post("/api/wishlist/{id}/options", item)
                        .cookie(user.session())
                        .with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"merchant": "Loja", "kind": "INSTALLMENT", "basePrice": 1200.00,
                                 "installmentCount": 12, "installmentAmount": 100.00,
                                 "creditCardId": %d}
                                """.formatted(brlCard)))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("WISHLIST_CURRENCY_MISMATCH"));
    }

    @Test
    void anInstallmentOptionAcceptsACardOfTheSameCurrency() throws Exception {
        TestUser user = registerUser();
        long item = idOf(createItem(user, "Notebook", "USD").andReturn());
        long usdCard = createCard(user, "Cartão USD", "USD");

        mockMvc.perform(post("/api/wishlist/{id}/options", item)
                        .cookie(user.session())
                        .with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"merchant": "Loja", "kind": "INSTALLMENT", "basePrice": 1200.00,
                                 "installmentCount": 12, "installmentAmount": 100.00,
                                 "creditCardId": %d}
                                """.formatted(usdCard)))
                .andExpect(status().isCreated());
    }

    @Test
    void cashPurchaseCannotBePaidFromAnAccountInAnotherCurrency() throws Exception {
        TestUser user = registerUser();
        long item = idOf(createItem(user, "Notebook", "USD").andReturn());
        long option = idOf(addCashOption(user, item, "1200.00").andReturn());
        long brlAccount = createAccount(user, "Conta BRL", "BRL");

        mockMvc.perform(post("/api/wishlist/{id}/purchase", item)
                        .cookie(user.session())
                        .with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"optionId": %d, "accountId": %d, "purchasedOn": "2026-07-01"}
                                """.formatted(option, brlAccount)))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("WISHLIST_CURRENCY_MISMATCH"));
    }

    @Test
    void cashPurchaseWithoutAnAccountKeepsTheItemCurrency() throws Exception {
        TestUser user = registerUser();
        long item = idOf(createItem(user, "Notebook", "EUR").andReturn());
        long option = idOf(addCashOption(user, item, "1200.00").andReturn());

        MvcResult result = mockMvc.perform(post("/api/wishlist/{id}/purchase", item)
                        .cookie(user.session())
                        .with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"optionId": %d, "purchasedOn": "2026-07-01"}
                                """.formatted(option)))
                .andExpect(status().isCreated())
                .andReturn();

        long transactionId = objectMapper
                .readTree(result.getResponse().getContentAsString(StandardCharsets.UTF_8))
                .get("transactionId").asLong();
        mockMvc.perform(get("/api/transactions/{id}", transactionId).cookie(user.session()))
                .andExpect(jsonPath("$.currency").value("EUR"));
    }

    @Test
    void cashPurchaseIsAcceptedFromAnAccountOfTheSameCurrency() throws Exception {
        TestUser user = registerUser();
        long item = idOf(createItem(user, "Notebook", "USD").andReturn());
        long option = idOf(addCashOption(user, item, "1200.00").andReturn());
        long usdAccount = createAccount(user, "Conta USD", "USD");

        mockMvc.perform(post("/api/wishlist/{id}/purchase", item)
                        .cookie(user.session())
                        .with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"optionId": %d, "accountId": %d, "purchasedOn": "2026-07-01"}
                                """.formatted(option, usdAccount)))
                .andExpect(status().isCreated());
    }

    @Test
    void anotherUsersCardStaysInvisibleToAnOption() throws Exception {
        TestUser owner = registerUser("Dono");
        long foreignCard = createCard(owner, "Cartão do dono", "USD");

        TestUser user = registerUser("Outro");
        long item = idOf(createItem(user, "Notebook", "USD").andReturn());

        mockMvc.perform(post("/api/wishlist/{id}/options", item)
                        .cookie(user.session())
                        .with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"merchant": "Loja", "kind": "INSTALLMENT", "basePrice": 1200.00,
                                 "installmentCount": 12, "installmentAmount": 100.00,
                                 "creditCardId": %d}
                                """.formatted(foreignCard)))
                .andExpect(status().isNotFound());
    }

    // --- fraction digits on option writes --------------------------------

    @Test
    void creatingAnOptionRefusesYenWithDecimalsInEveryMoneyField() throws Exception {
        TestUser user = registerUser();
        long item = idOf(createItem(user, "Câmera", "JPY").andReturn());

        postOption(user, item, cashBody("100.5", "0", "0"))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("CURRENCY_FRACTION_INVALID"));
        postOption(user, item, cashBody("100", "5.5", "0"))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("CURRENCY_FRACTION_INVALID"));
        postOption(user, item, cashBody("100", "0", "5.5"))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("CURRENCY_FRACTION_INVALID"));
    }

    @Test
    void creatingAnInstallmentOptionRefusesAYenInstallmentWithDecimals() throws Exception {
        TestUser user = registerUser();
        long item = idOf(createItem(user, "Câmera", "JPY").andReturn());

        postOption(user, item, installmentBody("1001", 2, "500.5"))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("CURRENCY_FRACTION_INVALID"));
    }

    @Test
    void updatingAnOptionRefusesYenWithDecimalsInEveryMoneyField() throws Exception {
        TestUser user = registerUser();
        long item = idOf(createItem(user, "Câmera", "JPY").andReturn());
        long option = idOf(addCashOption(user, item, "1000").andReturn());

        putOption(user, item, option, cashBody("100.5", "0", "0"))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("CURRENCY_FRACTION_INVALID"));
        putOption(user, item, option, cashBody("100", "5.5", "0"))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("CURRENCY_FRACTION_INVALID"));
        putOption(user, item, option, cashBody("100", "0", "5.5"))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("CURRENCY_FRACTION_INVALID"));

        mockMvc.perform(get("/api/wishlist/{id}", item).cookie(user.session()))
                .andExpect(jsonPath("$.options[0].basePrice").value(1000.00));
    }

    @Test
    void updatingAnInstallmentOptionRefusesAYenInstallmentWithDecimals() throws Exception {
        TestUser user = registerUser();
        long item = idOf(createItem(user, "Câmera", "JPY").andReturn());
        long option = idOf(postOption(user, item, installmentBody("1000", 2, "500"))
                .andExpect(status().isCreated()).andReturn());

        putOption(user, item, option, installmentBody("1001", 2, "500.5"))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("CURRENCY_FRACTION_INVALID"));

        mockMvc.perform(get("/api/wishlist/{id}", item).cookie(user.session()))
                .andExpect(jsonPath("$.options[0].installmentAmount").value(500.00));
    }

    @Test
    void updatingAnOptionRefusesAThirdDecimalInBrlLikeCreating() throws Exception {
        TestUser user = registerUser();
        long item = idOf(createItem(user, "Câmera", "BRL").andReturn());
        long option = idOf(addCashOption(user, item, "1000.00").andReturn());

        postOption(user, item, cashBody("10.001", "0", "0"))
                .andExpect(status().is4xxClientError());
        putOption(user, item, option, cashBody("10.001", "0", "0"))
                .andExpect(status().is4xxClientError());

        mockMvc.perform(get("/api/wishlist/{id}", item).cookie(user.session()))
                .andExpect(jsonPath("$.options[0].basePrice").value(1000.00));
    }

    @Test
    void updatingAnOptionWithWholeYenStillWorks() throws Exception {
        TestUser user = registerUser();
        long item = idOf(createItem(user, "Câmera", "JPY").andReturn());
        long option = idOf(addCashOption(user, item, "1000").andReturn());

        putOption(user, item, option, cashBody("900", "50", "10"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.basePrice").value(900.00));
    }

    @Test
    void itemPricesRefuseYenWithDecimalsOnCreateAndUpdate() throws Exception {
        TestUser user = registerUser();
        Long category = categoryFor(user);

        for (String field : new String[] {"referencePrice", "targetPrice"}) {
            mockMvc.perform(post("/api/wishlist")
                            .cookie(user.session())
                            .with(csrf())
                            .contentType(MediaType.APPLICATION_JSON)
                            .content(priceBody("JPY", field, "100.5", category)))
                    .andExpect(status().isUnprocessableEntity())
                    .andExpect(jsonPath("$.code").value("CURRENCY_FRACTION_INVALID"));
        }

        long item = idOf(createItem(user, "Câmera", "JPY").andReturn());
        for (String field : new String[] {"referencePrice", "targetPrice"}) {
            mockMvc.perform(put("/api/wishlist/{id}", item)
                            .cookie(user.session())
                            .with(csrf())
                            .contentType(MediaType.APPLICATION_JSON)
                            .content(priceBody("JPY", field, "100.5", category)))
                    .andExpect(status().isUnprocessableEntity())
                    .andExpect(jsonPath("$.code").value("CURRENCY_FRACTION_INVALID"));
        }
        mockMvc.perform(put("/api/wishlist/{id}", item)
                        .cookie(user.session())
                        .with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(priceBody("JPY", "targetPrice", "900", category)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.targetPrice").value(900.00));
    }

    @Test
    void updatingACardPurchaseRefusesYenWithDecimalsLikeCreating() throws Exception {
        TestUser user = registerUser();
        long card = createCard(user, "Cartão JPY", "JPY");
        Long category = categoryFor(user);

        postPurchase(user, card, category, "100.5")
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("CURRENCY_FRACTION_INVALID"));

        long purchase = idOf(postPurchase(user, card, category, "1200")
                .andExpect(status().isCreated()).andReturn());
        mockMvc.perform(put("/api/credit-cards/{card}/purchases/{id}", card, purchase)
                        .cookie(user.session())
                        .with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(purchaseBody(category, "100.5")))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("CURRENCY_FRACTION_INVALID"));

        mockMvc.perform(put("/api/credit-cards/{card}/purchases/{id}", card, purchase)
                        .cookie(user.session())
                        .with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(purchaseBody(category, "900")))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.totalAmount").value(900.00));
    }

    // --- helpers ---------------------------------------------------------

    private ResultActions postPurchase(TestUser user, long cardId, Long categoryId, String total)
            throws Exception {
        return mockMvc.perform(post("/api/credit-cards/{card}/purchases", cardId)
                .cookie(user.session())
                .with(csrf())
                .contentType(MediaType.APPLICATION_JSON)
                .content(purchaseBody(categoryId, total)));
    }

    private static String purchaseBody(Long categoryId, String total) {
        return """
                {"description": "Compra", "categoryId": %d, "purchaseDate": "%s",
                 "totalAmount": %s, "installmentCount": 1}
                """.formatted(categoryId, java.time.LocalDate.now().minusDays(2), total);
    }

    private static String priceBody(String currency, String priceField, String price,
            Long categoryId) {
        return """
                {"name": "Câmera", "currency": "%s", "priority": "HIGH", "%s": %s,
                 "categoryId": %d}
                """.formatted(currency, priceField, price, categoryId);
    }

    private ResultActions postOption(TestUser user, long itemId, String body) throws Exception {
        return mockMvc.perform(post("/api/wishlist/{id}/options", itemId)
                .cookie(user.session())
                .with(csrf())
                .contentType(MediaType.APPLICATION_JSON)
                .content(body));
    }

    private ResultActions putOption(TestUser user, long itemId, long optionId, String body)
            throws Exception {
        return mockMvc.perform(put("/api/wishlist/{id}/options/{optionId}", itemId, optionId)
                .cookie(user.session())
                .with(csrf())
                .contentType(MediaType.APPLICATION_JSON)
                .content(body));
    }

    private static String cashBody(String basePrice, String shipping, String fees) {
        return """
                {"merchant": "Loja", "kind": "CASH", "basePrice": %s,
                 "shipping": %s, "fees": %s}
                """.formatted(basePrice, shipping, fees);
    }

    private static String installmentBody(String basePrice, int count, String installmentAmount) {
        return """
                {"merchant": "Loja", "kind": "INSTALLMENT", "basePrice": %s,
                 "installmentCount": %d, "installmentAmount": %s}
                """.formatted(basePrice, count, installmentAmount);
    }

    private ResultActions createItem(TestUser user, String name, String currency) throws Exception {
        return mockMvc.perform(post("/api/wishlist")
                        .cookie(user.session())
                        .with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(itemBody(name, currency, categoryFor(user))))
                .andExpect(status().isCreated());
    }

    /** Executing a purchase requires a category, so every fixture item has one. */
    private Long categoryFor(TestUser user) {
        return categoryId(user, "Compras", CategoryType.EXPENSE);
    }

    private static String itemBody(String name, String currency, Long categoryId) {
        String currencyField = currency == null ? "" : "\"currency\": \"%s\", ".formatted(currency);
        return """
                {"name": "%s", %s"priority": "HIGH", "referencePrice": 1500.00,
                 "categoryId": %d}
                """.formatted(name, currencyField, categoryId);
    }

    private ResultActions addCashOption(TestUser user, long itemId, String price) throws Exception {
        return mockMvc.perform(post("/api/wishlist/{id}/options", itemId)
                .cookie(user.session())
                .with(csrf())
                .contentType(MediaType.APPLICATION_JSON)
                .content("""
                        {"merchant": "Loja", "kind": "CASH", "basePrice": %s}
                        """.formatted(price)));
    }

    private long createCard(TestUser user, String name, String currency) throws Exception {
        return idOf(mockMvc.perform(post("/api/credit-cards")
                        .cookie(user.session())
                        .with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name": "%s", "brand": "VISA", "creditLimit": 20000.00,
                                 "closingDay": 5, "dueDay": 12, "currency": "%s"}
                                """.formatted(name, currency)))
                .andExpect(status().isCreated())
                .andReturn());
    }

    private long createAccount(TestUser user, String name, String currency) throws Exception {
        return idOf(mockMvc.perform(post("/api/accounts")
                        .cookie(user.session())
                        .with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name": "%s", "type": "CHECKING", "currency": "%s",
                                 "openingBalance": 5000.00}
                                """.formatted(name, currency)))
                .andExpect(status().isCreated())
                .andReturn());
    }

    private long idOf(MvcResult result) throws Exception {
        return objectMapper
                .readTree(result.getResponse().getContentAsString(StandardCharsets.UTF_8))
                .get("id").asLong();
    }
}
