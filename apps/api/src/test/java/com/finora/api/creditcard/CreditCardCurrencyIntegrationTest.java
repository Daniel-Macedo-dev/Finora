package com.finora.api.creditcard;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.finora.api.AbstractIntegrationTest;
import com.finora.api.category.CategoryType;
import com.finora.api.common.money.CurrencyCode;
import com.finora.api.common.money.MoneyRules;
import jakarta.persistence.EntityManager;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.LocalDate;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MvcResult;
import tools.jackson.databind.JsonNode;

/**
 * Cards bill in one immutable currency, and every charge, invoice and
 * settlement stays inside it. Finora has no exchange rates, so a mismatch is
 * refused rather than converted at some invented rate.
 */
class CreditCardCurrencyIntegrationTest extends AbstractIntegrationTest {

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private EntityManager entityManager;

    @Autowired
    private Clock clock;

    @Test
    void cardWithoutCurrencyUsesBaseCurrency() throws Exception {
        TestUser user = registerUser();
        long card = createCard(user, "Cartão", null, null);

        mockMvc.perform(get("/api/credit-cards/{id}", card).cookie(user.session()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.currency").value("BRL"))
                .andExpect(jsonPath("$.limit.currency").value("BRL"));
    }

    @Test
    void cardKeepsAnExplicitForeignCurrency() throws Exception {
        TestUser user = registerUser();
        long card = createCard(user, "Cartão USD", "USD", null);

        mockMvc.perform(get("/api/credit-cards/{id}", card).cookie(user.session()))
                .andExpect(jsonPath("$.currency").value("USD"))
                .andExpect(jsonPath("$.limit.currency").value("USD"));
    }

    @Test
    void unsupportedCardCurrencyIsRejected() throws Exception {
        TestUser user = registerUser();

        createCardExpecting(user, "Cartão", "BTC", null)
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("CURRENCY_UNSUPPORTED"));
    }

    @Test
    void defaultPaymentAccountMustShareTheCardCurrency() throws Exception {
        TestUser user = registerUser();
        long brlAccount = createAccount(user, "Conta BRL", "BRL");

        createCardExpecting(user, "Cartão USD", "USD", brlAccount)
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("CARD_CURRENCY_MISMATCH"));
    }

    @Test
    void matchingDefaultPaymentAccountIsAccepted() throws Exception {
        TestUser user = registerUser();
        long usdAccount = createAccount(user, "Conta USD", "USD");

        long card = createCard(user, "Cartão USD", "USD", usdAccount);
        mockMvc.perform(get("/api/credit-cards/{id}", card).cookie(user.session()))
                .andExpect(jsonPath("$.currency").value("USD"))
                .andExpect(jsonPath("$.defaultPaymentAccountId").value((int) usdAccount));
    }

    @Test
    void cardCurrencyCannotBeChanged() throws Exception {
        TestUser user = registerUser();
        long card = createCard(user, "Cartão USD", "USD", null);

        mockMvc.perform(put("/api/credit-cards/{id}", card)
                        .cookie(user.session())
                        .with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(cardBody("Cartão USD", "BRL", null)))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("CURRENCY_IMMUTABLE"));
    }

    @Test
    void updateWithoutCurrencyKeepsTheCardCurrency() throws Exception {
        TestUser user = registerUser();
        long card = createCard(user, "Cartão USD", "USD", null);

        mockMvc.perform(put("/api/credit-cards/{id}", card)
                        .cookie(user.session())
                        .with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(cardBody("Cartão USD renomeado", null, null)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.currency").value("USD"));
    }

    @Test
    void purchaseAndInvoiceStayInTheCardCurrency() throws Exception {
        TestUser user = registerUser();
        long card = createCard(user, "Cartão USD", "USD", null);
        createPurchase(user, card, "1200.00", 3).andExpect(status().isCreated());

        mockMvc.perform(get("/api/credit-cards/{id}/invoices", card).cookie(user.session()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].currency").value("USD"));
    }

    @Test
    void jpyCardRejectsFractionalPurchase() throws Exception {
        TestUser user = registerUser();
        long card = createCard(user, "Cartão JPY", "JPY", null);

        createPurchase(user, card, "1200.50", 1)
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("CURRENCY_FRACTION_INVALID"));
    }

    @Test
    void jpyPurchaseIsSplitInWholeYen() throws Exception {
        TestUser user = registerUser();
        long card = createCard(user, "Cartão JPY", "JPY", null);

        createPurchase(user, card, "1000", 3)
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.installments.length()").value(3))
                .andExpect(jsonPath("$.installments[0].amount").value(333.00))
                .andExpect(jsonPath("$.installments[1].amount").value(333.00))
                .andExpect(jsonPath("$.installments[2].amount").value(334.00));
    }

    @Test
    void jpyPurchaseTooSmallForItsInstallmentsNamesTheMinimumInYen() throws Exception {
        TestUser user = registerUser();
        long card = createCard(user, "Cartão JPY", "JPY", null);
        String minimum = MoneyRules.format(BigDecimal.ONE, CurrencyCode.JPY);

        createPurchase(user, card, "99", 100)
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("PURCHASE_INSTALLMENTS_TOO_SMALL"))
                .andExpect(jsonPath("$.detail").value(tooSmallDetail(minimum)));
    }

    @Test
    void usdPurchaseTooSmallForItsInstallmentsNamesOneCentInUsd() throws Exception {
        TestUser user = registerUser();
        long card = createCard(user, "Cartão USD", "USD", null);
        String minimum = MoneyRules.format(new BigDecimal("0.01"), CurrencyCode.USD);

        createPurchase(user, card, "0.01", 2)
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("PURCHASE_INSTALLMENTS_TOO_SMALL"))
                .andExpect(jsonPath("$.detail").value(tooSmallDetail(minimum)));
    }

    // --- purchase update keeps the card currency's rules --------------------

    @Test
    void jpyUpdateWithFractionalTotalIsRefusedAndKeepsThePurchase() throws Exception {
        TestUser user = registerUser();
        long card = createCard(user, "Cartão JPY", "JPY", null);
        long purchase = purchaseIdOf(createFuturePurchase(user, card, "1000", 3)
                .andExpect(status().isCreated()));

        updatePurchase(user, card, purchase, "1000.50", 3)
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("CURRENCY_FRACTION_INVALID"));

        mockMvc.perform(get("/api/credit-cards/{c}/purchases/{p}", card, purchase)
                        .cookie(user.session()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.totalAmount").value(1000.00))
                .andExpect(jsonPath("$.installments[0].amount").value(333.00))
                .andExpect(jsonPath("$.installments[1].amount").value(333.00))
                .andExpect(jsonPath("$.installments[2].amount").value(334.00));
    }

    @Test
    void jpyUpdateWithWholeYenTotalResplitsInWholeYen() throws Exception {
        TestUser user = registerUser();
        long card = createCard(user, "Cartão JPY", "JPY", null);
        long purchase = purchaseIdOf(createFuturePurchase(user, card, "1000", 3)
                .andExpect(status().isCreated()));

        updatePurchase(user, card, purchase, "2000", 3)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.totalAmount").value(2000.00))
                .andExpect(jsonPath("$.installments.length()").value(3))
                .andExpect(jsonPath("$.installments[0].amount").value(666.00))
                .andExpect(jsonPath("$.installments[1].amount").value(667.00))
                .andExpect(jsonPath("$.installments[2].amount").value(667.00));
    }

    // --- legacy preview never reads the source in the card's currency --------

    @Test
    void brlSourceAgainstJpyCardReportsOnlyTheMismatchForASubYenTotal() throws Exception {
        assertOnlyCurrencyMismatch("0.40", 1);
    }

    @Test
    void brlSourceAgainstJpyCardReportsOnlyTheMismatchForTwoReaisInThree() throws Exception {
        assertOnlyCurrencyMismatch("2.00", 3);
    }

    @Test
    void brlSourceAgainstJpyCardShowsNoPhantomExpenseShift() throws Exception {
        // 100.50 in 3 would round to 101 yen under the card's currency and
        // leave a phantom +0.50 in the expense shift.
        JsonNode preview = assertOnlyCurrencyMismatch("100.50", 3);

        BigDecimal net = BigDecimal.ZERO;
        for (JsonNode month : preview.get("monthlyExpenseShift")) {
            net = net.add(month.get("delta").decimalValue());
        }
        assertThat(net).isEqualByComparingTo(BigDecimal.ZERO);
        BigDecimal scheduled = BigDecimal.ZERO;
        for (JsonNode installment : preview.get("installments")) {
            scheduled = scheduled.add(installment.get("amount").decimalValue());
        }
        assertThat(scheduled).isEqualByComparingTo(new BigDecimal("100.50"));
    }

    @Test
    void jpySourceAgainstJpyCardStillSplitsInWholeYen() throws Exception {
        TestUser user = registerUser();
        long card = createCard(user, "Cartão JPY", "JPY", null);
        long source = createLegacyTransaction(user, "1000", "JPY");

        JsonNode preview = legacyPreview(user, source, card, 3);

        assertThat(preview.get("blockers")).isEmpty();
        assertThat(preview.get("installments").get(0).get("amount").decimalValue())
                .isEqualByComparingTo("333");
        assertThat(preview.get("installments").get(2).get("amount").decimalValue())
                .isEqualByComparingTo("334");
    }

    @Test
    void brlPurchaseTooSmallForItsInstallmentsStillNamesOneCentavo() throws Exception {
        TestUser user = registerUser();
        long card = createCard(user, "Cartão", null, null);

        createPurchase(user, card, "0.01", 2)
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("PURCHASE_INSTALLMENTS_TOO_SMALL"))
                .andExpect(jsonPath("$.detail").value(tooSmallDetail("R$\u00a00,01")));
    }

    @Test
    void invoiceCannotBePaidFromAnAccountInAnotherCurrency() throws Exception {
        TestUser user = registerUser();
        long card = createCard(user, "Cartão USD", "USD", null);
        long brlAccount = createAccount(user, "Conta BRL", "BRL");
        createPurchase(user, card, "300.00", 1).andExpect(status().isCreated());
        long invoice = firstInvoiceId(user, card);

        mockMvc.perform(post("/api/credit-cards/{c}/invoices/{i}/payments", card, invoice)
                        .cookie(user.session())
                        .with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"accountId": %d, "amount": 100.00, "paidOn": "2026-07-12"}
                                """.formatted(brlAccount)))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("INVOICE_PAYMENT_CURRENCY_MISMATCH"));

        // Atomicity: the rejection happened before anything financial moved.
        mockMvc.perform(get("/api/credit-cards/{c}/invoices/{i}", card, invoice)
                        .cookie(user.session()))
                .andExpect(jsonPath("$.invoice.amountPaid").value(0))
                .andExpect(jsonPath("$.invoice.outstandingAmount").value(300.00))
                .andExpect(jsonPath("$.payments").isEmpty());
        mockMvc.perform(get("/api/accounts/{id}", brlAccount).cookie(user.session()))
                .andExpect(jsonPath("$.currentBalance").value(1000.00));
    }

    @Test
    void invoiceIsPaidFromAnAccountOfTheSameCurrency() throws Exception {
        TestUser user = registerUser();
        long usdAccount = createAccount(user, "Conta USD", "USD");
        long card = createCard(user, "Cartão USD", "USD", usdAccount);
        createPurchase(user, card, "300.00", 1).andExpect(status().isCreated());
        long invoice = firstInvoiceId(user, card);

        mockMvc.perform(post("/api/credit-cards/{c}/invoices/{i}/payments", card, invoice)
                        .cookie(user.session())
                        .with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"accountId": %d, "amount": 100.00, "paidOn": "2026-07-12"}
                                """.formatted(usdAccount)))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.currency").value("USD"))
                .andExpect(jsonPath("$.invoiceOutstandingAmount").value(200.00));
    }

    @Test
    void anotherUsersAccountCannotSettleThisUsersInvoice() throws Exception {
        TestUser owner = registerUser("Dono");
        long foreignAccount = createAccount(owner, "Conta do dono", "USD");

        TestUser user = registerUser("Outro");
        long card = createCard(user, "Cartão USD", "USD", null);
        createPurchase(user, card, "300.00", 1).andExpect(status().isCreated());
        long invoice = firstInvoiceId(user, card);

        // Same currency, but not this user's account: it must look absent.
        mockMvc.perform(post("/api/credit-cards/{c}/invoices/{i}/payments", card, invoice)
                        .cookie(user.session())
                        .with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"accountId": %d, "amount": 100.00, "paidOn": "2026-07-12"}
                                """.formatted(foreignAccount)))
                .andExpect(status().isNotFound());
    }

    @Test
    void anotherUsersAccountCannotBecomeADefaultPaymentAccount() throws Exception {
        TestUser owner = registerUser("Dono");
        long foreignAccount = createAccount(owner, "Conta do dono", "USD");

        TestUser user = registerUser("Outro");
        createCardExpecting(user, "Cartão USD", "USD", foreignAccount)
                .andExpect(status().isNotFound());
    }

    // --- helpers ---------------------------------------------------------

    private long createAccount(TestUser user, String name, String currency) throws Exception {
        MvcResult result = mockMvc.perform(post("/api/accounts")
                        .cookie(user.session())
                        .with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name": "%s", "type": "CHECKING", "currency": "%s",
                                 "openingBalance": 1000.00}
                                """.formatted(name, currency)))
                .andExpect(status().isCreated())
                .andReturn();
        return idOf(result);
    }

    private long createCard(TestUser user, String name, String currency, Long accountId)
            throws Exception {
        MvcResult result = createCardExpecting(user, name, currency, accountId)
                .andExpect(status().isCreated())
                .andReturn();
        return idOf(result);
    }

    private org.springframework.test.web.servlet.ResultActions createCardExpecting(
            TestUser user, String name, String currency, Long accountId) throws Exception {
        return mockMvc.perform(post("/api/credit-cards")
                .cookie(user.session())
                .with(csrf())
                .contentType(MediaType.APPLICATION_JSON)
                .content(cardBody(name, currency, accountId)));
    }

    private static String cardBody(String name, String currency, Long accountId) {
        String currencyField = currency == null ? "" : "\"currency\": \"%s\", ".formatted(currency);
        String accountField = accountId == null
                ? ""
                : "\"defaultPaymentAccountId\": %d, ".formatted(accountId);
        return """
                {"name": "%s", "brand": "VISA", "creditLimit": 10000.00,
                 "closingDay": 5, "dueDay": 12, %s%s"lastFourDigits": "1234"}
                """.formatted(name, currencyField, accountField);
    }

    private org.springframework.test.web.servlet.ResultActions createPurchase(
            TestUser user, long cardId, String amount, int installments) throws Exception {
        return mockMvc.perform(post("/api/credit-cards/{id}/purchases", cardId)
                .cookie(user.session())
                .with(csrf())
                .contentType(MediaType.APPLICATION_JSON)
                .content("""
                        {"description": "Compra", "categoryId": %d, "purchaseDate": "2026-07-01",
                         "totalAmount": %s, "installmentCount": %d}
                        """.formatted(categoryId(user, "Compras", CategoryType.EXPENSE),
                        amount, installments)));
    }

    private static String tooSmallDetail(String minimum) {
        return "O valor da compra não permite parcelas de pelo menos %s.".formatted(minimum);
    }

    /** A purchase far enough ahead that every invoice it touches is still open. */
    private org.springframework.test.web.servlet.ResultActions createFuturePurchase(
            TestUser user, long cardId, String amount, int installments) throws Exception {
        return mockMvc.perform(post("/api/credit-cards/{id}/purchases", cardId)
                .cookie(user.session())
                .with(csrf())
                .contentType(MediaType.APPLICATION_JSON)
                .content(purchaseBody(user, amount, installments)));
    }

    private org.springframework.test.web.servlet.ResultActions updatePurchase(
            TestUser user, long cardId, long purchaseId, String amount, int installments)
            throws Exception {
        return mockMvc.perform(put("/api/credit-cards/{c}/purchases/{p}", cardId, purchaseId)
                .cookie(user.session())
                .with(csrf())
                .contentType(MediaType.APPLICATION_JSON)
                .content(purchaseBody(user, amount, installments)));
    }

    private String purchaseBody(TestUser user, String amount, int installments) {
        return """
                {"description": "Compra", "categoryId": %d, "purchaseDate": "%s",
                 "totalAmount": %s, "installmentCount": %d}
                """.formatted(categoryId(user, "Compras", CategoryType.EXPENSE),
                LocalDate.now(clock).plusYears(2), amount, installments);
    }

    private long purchaseIdOf(org.springframework.test.web.servlet.ResultActions actions)
            throws Exception {
        return idOf(actions.andReturn());
    }

    /** A pre-card-era CREDIT expense in the given currency, forged like migration V7. */
    private long createLegacyTransaction(TestUser user, String amount, String currency)
            throws Exception {
        MvcResult result = mockMvc.perform(post("/api/transactions")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"type": "EXPENSE", "amount": %s, "currency": "%s",
                                 "description": "Compra antiga no crédito",
                                 "date": "%s", "categoryId": %d}
                                """.formatted(amount, currency, LocalDate.now(clock).minusDays(40),
                                categoryId(user, "Compras", CategoryType.EXPENSE))))
                .andExpect(status().isCreated())
                .andReturn();
        long id = idOf(result);
        jdbc.update("UPDATE transactions SET payment_method = 'CREDIT', legacy_credit = TRUE "
                + "WHERE id = ?", id);
        entityManager.clear();
        return id;
    }

    private JsonNode legacyPreview(TestUser user, long transactionId, long cardId,
                                   int installments) throws Exception {
        MvcResult result = mockMvc.perform(post("/api/legacy-conversions/preview")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"transactionId": %d, "cardId": %d,
                                 "effectivePurchaseDate": "%s", "installmentCount": %d}
                                """.formatted(transactionId, cardId,
                                LocalDate.now(clock).minusDays(40), installments)))
                .andExpect(status().isOk())
                .andReturn();
        return objectMapper.readTree(result.getResponse().getContentAsString(StandardCharsets.UTF_8));
    }

    /**
     * A BRL legacy source previewed against a JPY card: the currency mismatch is
     * the only blocker, whatever the amount or installment count.
     */
    private JsonNode assertOnlyCurrencyMismatch(String brlAmount, int installments)
            throws Exception {
        TestUser user = registerUser();
        long jpyCard = createCard(user, "Cartão JPY", "JPY", null);
        long source = createLegacyTransaction(user, brlAmount, "BRL");

        JsonNode preview = legacyPreview(user, source, jpyCard, installments);

        assertThat(preview.get("blockers")).hasSize(1);
        assertThat(preview.get("blockers").get(0).get("code").asText())
                .isEqualTo("LEGACY_CONVERSION_CURRENCY_MISMATCH");
        return preview;
    }

    private long firstInvoiceId(TestUser user, long cardId) throws Exception {
        MvcResult result = mockMvc.perform(
                        get("/api/credit-cards/{id}/invoices", cardId).cookie(user.session()))
                .andExpect(status().isOk())
                .andReturn();
        return objectMapper
                .readTree(result.getResponse().getContentAsString(StandardCharsets.UTF_8))
                .get(0).get("id").asLong();
    }

    private long idOf(MvcResult result) throws Exception {
        return objectMapper
                .readTree(result.getResponse().getContentAsString(StandardCharsets.UTF_8))
                .get("id").asLong();
    }
}
