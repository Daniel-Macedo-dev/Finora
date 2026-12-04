package com.finora.api.legacyconversion;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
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
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MvcResult;
import tools.jackson.databind.JsonNode;

/**
 * Currency contract of the legacy conversion API (decision FIN3-D5: Finora has
 * no exchange rates). Every conversion response says which currency it speaks,
 * the inventory summary never sums across currencies without saying so, and a
 * source can only be converted into a card of its own currency.
 *
 * <p>Legacy CREDIT rows predate the card domain, so tests forge them like
 * migration V7 did: a transaction created through the API is flagged legacy via
 * SQL. The engine commits in its own transaction (REQUIRES_NEW), so the test
 * transaction is suppressed and data is committed for real, isolated per
 * registered user. Dates derive from the injected clock.
 */
@org.springframework.transaction.annotation.Transactional(
        propagation = org.springframework.transaction.annotation.Propagation.NOT_SUPPORTED)
class LegacyConversionCurrencyIntegrationTest extends AbstractIntegrationTest {

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private EntityManager entityManager;

    @Autowired
    private Clock clock;

    private TestUser user;
    private Long categoryId;
    private long brlCardId;
    private String sourceDate;

    @BeforeEach
    void setUp() throws Exception {
        user = registerUser();
        categoryId = categoryId(user, "Compras", CategoryType.EXPENSE);
        brlCardId = createCard("Cartão Real", "10000", "BRL");
        sourceDate = LocalDate.now(clock).minusDays(40).toString();
    }

    private long createCard(String name, String limit, String currency) throws Exception {
        return createCard(user, name, limit, currency);
    }

    private long createCard(TestUser owner, String name, String limit, String currency)
            throws Exception {
        MvcResult result = mockMvc.perform(post("/api/credit-cards")
                        .cookie(owner.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name": "%s", "brand": "VISA", "creditLimit": %s,
                                 "closingDay": 10, "dueDay": 17, "currency": "%s"}
                                """.formatted(name, limit, currency)))
                .andExpect(status().isCreated())
                .andReturn();
        return json(result).get("id").asLong();
    }

    /** A pre-card-era CREDIT expense in the given currency, forged like migration V7. */
    private long createLegacyTransaction(String amount, String currency) throws Exception {
        return createLegacyTransaction(user, amount, currency);
    }

    private long createLegacyTransaction(TestUser owner, String amount, String currency)
            throws Exception {
        MvcResult result = mockMvc.perform(post("/api/transactions")
                        .cookie(owner.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"type": "EXPENSE", "amount": %s, "currency": "%s",
                                 "description": "Compra antiga no crédito",
                                 "date": "%s", "categoryId": %d}
                                """.formatted(amount, currency, sourceDate,
                                categoryId(owner, "Compras", CategoryType.EXPENSE))))
                .andExpect(status().isCreated())
                .andReturn();
        long id = json(result).get("id").asLong();
        jdbc.update("UPDATE transactions SET payment_method = 'CREDIT', legacy_credit = TRUE "
                + "WHERE id = ?", id);
        entityManager.clear();
        return id;
    }

    private String previewBody(long transactionId, long cardId) {
        return """
                {"transactionId": %d, "cardId": %d, "effectivePurchaseDate": "%s",
                 "installmentCount": 1}
                """.formatted(transactionId, cardId, sourceDate);
    }

    private JsonNode preview(long transactionId, long cardId) throws Exception {
        return json(mockMvc.perform(post("/api/legacy-conversions/preview")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(previewBody(transactionId, cardId)))
                .andExpect(status().isOk())
                .andReturn());
    }

    /** The confirmed first invoice always comes from the preview, never hand-computed. */
    private String convertBody(long transactionId, long cardId) throws Exception {
        String firstInvoiceMonth = preview(transactionId, cardId).get("firstInvoiceMonth").asText();
        return """
                {"transactionId": %d, "cardId": %d, "effectivePurchaseDate": "%s",
                 "installmentCount": 1, "firstInvoiceMonth": "%s"}
                """.formatted(transactionId, cardId, sourceDate, firstInvoiceMonth);
    }

    private JsonNode json(MvcResult result) throws Exception {
        return objectMapper.readTree(
                result.getResponse().getContentAsString(StandardCharsets.UTF_8));
    }

    private long conversionCount() {
        return conversionCount(user);
    }

    private long conversionCount(TestUser owner) {
        return jdbc.queryForObject(
                "SELECT count(*) FROM legacy_credit_conversions WHERE user_id = ?",
                Long.class, owner.id());
    }

    // ── currency on the responses ────────────────────────────────────────────

    @Test
    void inventoryPreviewAndConversionCarryTheSourceCurrency() throws Exception {
        long sourceId = createLegacyTransaction("300.00", "BRL");

        mockMvc.perform(get("/api/legacy-conversions").cookie(user.session()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.page.content[0].currency").value("BRL"));

        mockMvc.perform(post("/api/legacy-conversions/preview")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(previewBody(sourceId, brlCardId)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.currency").value("BRL"))
                // Source currency and card currency coincide here, and the
                // card-side figures say which currency they are in.
                .andExpect(jsonPath("$.card.currency").value("BRL"))
                .andExpect(jsonPath("$.limit.currency").value("BRL"))
                .andExpect(jsonPath("$.limit.availableAfter").value(9700.00))
                .andExpect(jsonPath("$.limit.sufficient").value(true))
                .andExpect(jsonPath("$.convertible").value(true));

        MvcResult converted = mockMvc.perform(post("/api/legacy-conversions")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(convertBody(sourceId, brlCardId)))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.currency").value("BRL"))
                .andReturn();

        // The detail endpoint speaks the same currency as the creation response.
        mockMvc.perform(get("/api/legacy-conversions/" + json(converted).get("id").asLong())
                        .cookie(user.session()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.currency").value("BRL"));
    }

    @Test
    void aForeignSourceReportsItsOwnCurrencyEverywhere() throws Exception {
        long usdSource = createLegacyTransaction("200.00", "USD");
        long usdCard = createCard("Card USD", "10000", "USD");

        mockMvc.perform(get("/api/legacy-conversions").cookie(user.session()))
                .andExpect(jsonPath("$.page.content[0].currency").value("USD"));
        mockMvc.perform(post("/api/legacy-conversions/preview")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(previewBody(usdSource, usdCard)))
                .andExpect(jsonPath("$.currency").value("USD"))
                .andExpect(jsonPath("$.card.currency").value("USD"))
                .andExpect(jsonPath("$.limit.currency").value("USD"))
                .andExpect(jsonPath("$.limit.availableAfter").value(9800.00))
                .andExpect(jsonPath("$.convertible").value(true));
        mockMvc.perform(post("/api/legacy-conversions")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(convertBody(usdSource, usdCard)))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.currency").value("USD"));
    }

    // ── per-currency inventory summary ───────────────────────────────────────

    @Test
    void summaryGroupsThePendingAmountPerCurrencyAndKeepsTheLegacyField() throws Exception {
        createLegacyTransaction("300.00", "BRL");
        createLegacyTransaction("200.00", "USD");

        mockMvc.perform(get("/api/legacy-conversions").cookie(user.session()))
                .andExpect(status().isOk())
                // Old clients keep reading the same number they always read.
                .andExpect(jsonPath("$.summary.pendingAmount").value(500.00))
                .andExpect(jsonPath("$.summary.pendingTotals.baseCurrency").value("BRL"))
                .andExpect(jsonPath("$.summary.pendingTotals.byCurrency.length()").value(2))
                .andExpect(jsonPath("$.summary.pendingTotals.byCurrency[0].currency").value("BRL"))
                .andExpect(jsonPath("$.summary.pendingTotals.byCurrency[0].amount").value(300.00))
                .andExpect(jsonPath("$.summary.pendingTotals.byCurrency[1].currency").value("USD"))
                .andExpect(jsonPath("$.summary.pendingTotals.byCurrency[1].amount").value(200.00))
                .andExpect(jsonPath("$.summary.pendingTotals.homogeneous").value(false))
                .andExpect(jsonPath("$.summary.pendingTotals.nativeTotal").doesNotExist())
                .andExpect(jsonPath("$.summary.pendingTotals.baseComplete").value(false))
                .andExpect(jsonPath("$.summary.pendingTotals.baseTotal").doesNotExist())
                .andExpect(jsonPath("$.summary.pendingTotals.unconvertedCurrencies[0]")
                        .value("USD"));
    }

    @Test
    void summaryOfASingleCurrencyHasANativeTotal() throws Exception {
        createLegacyTransaction("300.00", "BRL");
        createLegacyTransaction("120.50", "BRL");

        mockMvc.perform(get("/api/legacy-conversions").cookie(user.session()))
                .andExpect(jsonPath("$.summary.pendingAmount").value(420.50))
                .andExpect(jsonPath("$.summary.pendingTotals.byCurrency.length()").value(1))
                .andExpect(jsonPath("$.summary.pendingTotals.homogeneous").value(true))
                .andExpect(jsonPath("$.summary.pendingTotals.nativeTotal").value(420.50))
                .andExpect(jsonPath("$.summary.pendingTotals.baseComplete").value(true))
                .andExpect(jsonPath("$.summary.pendingTotals.baseTotal").value(420.50));
    }

    @Test
    void summaryWithNothingPendingIsAnEmptyHomogeneousZero() throws Exception {
        mockMvc.perform(get("/api/legacy-conversions").cookie(user.session()))
                .andExpect(jsonPath("$.summary.pendingAmount").value(0.00))
                .andExpect(jsonPath("$.summary.pendingTotals.byCurrency.length()").value(0))
                .andExpect(jsonPath("$.summary.pendingTotals.homogeneous").value(true))
                .andExpect(jsonPath("$.summary.pendingTotals.baseTotal").value(0.00));
    }

    @Test
    void convertedSourcesLeaveThePendingTotals() throws Exception {
        long brlSource = createLegacyTransaction("300.00", "BRL");
        createLegacyTransaction("200.00", "USD");
        mockMvc.perform(post("/api/legacy-conversions")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(convertBody(brlSource, brlCardId)))
                .andExpect(status().isCreated());

        // Same set as pendingAmount: only what is still convertible.
        mockMvc.perform(get("/api/legacy-conversions").cookie(user.session()))
                .andExpect(jsonPath("$.summary.pendingAmount").value(200.00))
                .andExpect(jsonPath("$.summary.pendingTotals.byCurrency.length()").value(1))
                .andExpect(jsonPath("$.summary.pendingTotals.byCurrency[0].currency").value("USD"))
                .andExpect(jsonPath("$.summary.pendingTotals.byCurrency[0].amount").value(200.00))
                // What remains is all USD under a BRL base: a real native
                // total, but never a base-currency conclusion.
                .andExpect(jsonPath("$.summary.pendingTotals.homogeneous").value(true))
                .andExpect(jsonPath("$.summary.pendingTotals.homogeneousCurrency").value("USD"))
                .andExpect(jsonPath("$.summary.pendingTotals.nativeTotal").value(200.00))
                .andExpect(jsonPath("$.summary.pendingTotals.baseComplete").value(false))
                .andExpect(jsonPath("$.summary.pendingTotals.baseTotal").doesNotExist());
    }

    // ── source and card must share a currency ────────────────────────────────

    @Test
    void previewBlocksAForeignSourceAgainstABrlCard() throws Exception {
        long usdSource = createLegacyTransaction("200.00", "USD");

        mockMvc.perform(post("/api/legacy-conversions/preview")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(previewBody(usdSource, brlCardId)))
                .andExpect(status().isOk())
                // `currency` is the source's; the limit and card figures are the
                // card's, and nothing is computed across the two.
                .andExpect(jsonPath("$.currency").value("USD"))
                .andExpect(jsonPath("$.card.currency").value("BRL"))
                .andExpect(jsonPath("$.limit.currency").value("BRL"))
                .andExpect(jsonPath("$.limit.creditLimit").value(10000.00))
                .andExpect(jsonPath("$.limit.availableBefore").value(10000.00))
                .andExpect(jsonPath("$.limit.availableAfter").doesNotExist())
                .andExpect(jsonPath("$.limit.sufficient").value(false))
                .andExpect(jsonPath("$.convertible").value(false))
                .andExpect(jsonPath("$.blockers[?(@.code == 'LEGACY_CONVERSION_CURRENCY_MISMATCH')]")
                        .exists())
                .andExpect(jsonPath("$.blockers[0].code").value("LEGACY_CONVERSION_CURRENCY_MISMATCH"))
                .andExpect(jsonPath("$.blockers[0].message").value(
                        "A transação está em USD e o cartão em BRL: a conversão exige a mesma moeda."));
    }

    @Test
    void conversionOfAMismatchedCurrencyIsRefusedAndCreatesNothing() throws Exception {
        long usdSource = createLegacyTransaction("200.00", "USD");

        mockMvc.perform(post("/api/legacy-conversions")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(convertBody(usdSource, brlCardId)))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("LEGACY_CONVERSION_CURRENCY_MISMATCH"));

        mockMvc.perform(get("/api/transactions/" + usdSource).cookie(user.session()))
                .andExpect(jsonPath("$.financiallyActive").value(true))
                .andExpect(jsonPath("$.legacyConversionStatus").isEmpty());
        mockMvc.perform(get("/api/credit-cards/%d/purchases".formatted(brlCardId))
                        .cookie(user.session()))
                .andExpect(jsonPath("$.totalElements").value(0));
        assertThat(conversionCount()).isZero();
    }

    @Test
    void aBrlSourceAgainstAForeignCardIsRefusedToo() throws Exception {
        long brlSource = createLegacyTransaction("200.00", "BRL");
        long usdCard = createCard("Card USD", "10000", "USD");

        mockMvc.perform(post("/api/legacy-conversions/preview")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(previewBody(brlSource, usdCard)))
                .andExpect(jsonPath("$.currency").value("BRL"))
                .andExpect(jsonPath("$.blockers[0].code").value("LEGACY_CONVERSION_CURRENCY_MISMATCH"))
                .andExpect(jsonPath("$.blockers[0].message").value(
                        "A transação está em BRL e o cartão em USD: a conversão exige a mesma moeda."));
        mockMvc.perform(post("/api/legacy-conversions")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(convertBody(brlSource, usdCard)))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("LEGACY_CONVERSION_CURRENCY_MISMATCH"));
        assertThat(conversionCount()).isZero();
    }

    @Test
    void theMismatchIsNotAlsoReportedAsALimitProblem() throws Exception {
        // 200 USD against a 100 BRL limit: the amounts cannot be compared, so
        // the only honest blocker is the currency one.
        long usdSource = createLegacyTransaction("200.00", "USD");
        long smallBrlCard = createCard("Cartão Pequeno", "100", "BRL");

        mockMvc.perform(post("/api/legacy-conversions/preview")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(previewBody(usdSource, smallBrlCard)))
                .andExpect(jsonPath("$.blockers.length()").value(1))
                .andExpect(jsonPath("$.blockers[0].code").value("LEGACY_CONVERSION_CURRENCY_MISMATCH"))
                // 100 - 200 would be a subtraction across currencies: never made.
                .andExpect(jsonPath("$.limit.currency").value("BRL"))
                .andExpect(jsonPath("$.limit.availableAfter").doesNotExist())
                .andExpect(jsonPath("$.limit.sufficient").value(false));
    }

    @Test
    void noCrossCurrencySubtractionEvenWhenItWouldLookComfortable() throws Exception {
        // 200 USD against a 10000 BRL limit: the difference would be a plausible
        // positive number, which is exactly why it must not be offered.
        long usdSource = createLegacyTransaction("200.00", "USD");

        mockMvc.perform(post("/api/legacy-conversions/preview")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(previewBody(usdSource, brlCardId)))
                .andExpect(jsonPath("$.limit.availableBefore").value(10000.00))
                .andExpect(jsonPath("$.limit.availableAfter").doesNotExist())
                .andExpect(jsonPath("$.limit.sufficient").value(false));
    }

    @Test
    void aBrlSourceAgainstAYenCardComputesNothingAcrossCurrencies() throws Exception {
        long brlSource = createLegacyTransaction("200.00", "BRL");
        long jpyCard = createCard("Card JPY", "100000", "JPY");

        mockMvc.perform(post("/api/legacy-conversions/preview")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(previewBody(brlSource, jpyCard)))
                .andExpect(jsonPath("$.currency").value("BRL"))
                .andExpect(jsonPath("$.card.currency").value("JPY"))
                .andExpect(jsonPath("$.limit.currency").value("JPY"))
                .andExpect(jsonPath("$.limit.availableBefore").value(100000.00))
                .andExpect(jsonPath("$.limit.availableAfter").doesNotExist())
                .andExpect(jsonPath("$.limit.sufficient").value(false))
                .andExpect(jsonPath("$.blockers.length()").value(1))
                .andExpect(jsonPath("$.blockers[0].code").value("LEGACY_CONVERSION_CURRENCY_MISMATCH"));
    }

    // ── zero-decimal currency (JPY), single installment ──────────────────────

    @Test
    void aYenSourceOnAYenCardCarriesYenEverywhere() throws Exception {
        long jpySource = createLegacyTransaction("30000", "JPY");
        long jpyCard = createCard("Card JPY", "100000", "JPY");

        mockMvc.perform(get("/api/legacy-conversions").cookie(user.session()))
                .andExpect(jsonPath("$.page.content[0].currency").value("JPY"))
                .andExpect(jsonPath("$.summary.pendingTotals.byCurrency.length()").value(1))
                .andExpect(jsonPath("$.summary.pendingTotals.byCurrency[0].currency").value("JPY"))
                .andExpect(jsonPath("$.summary.pendingTotals.byCurrency[0].amount").value(30000.00))
                .andExpect(jsonPath("$.summary.pendingTotals.homogeneous").value(true))
                .andExpect(jsonPath("$.summary.pendingTotals.homogeneousCurrency").value("JPY"))
                .andExpect(jsonPath("$.summary.pendingTotals.nativeTotal").value(30000.00))
                .andExpect(jsonPath("$.summary.pendingTotals.baseComplete").value(false))
                .andExpect(jsonPath("$.summary.pendingTotals.baseTotal").doesNotExist());

        mockMvc.perform(post("/api/legacy-conversions/preview")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(previewBody(jpySource, jpyCard)))
                .andExpect(jsonPath("$.currency").value("JPY"))
                .andExpect(jsonPath("$.card.currency").value("JPY"))
                .andExpect(jsonPath("$.limit.currency").value("JPY"))
                .andExpect(jsonPath("$.limit.availableAfter").value(70000.00))
                .andExpect(jsonPath("$.limit.sufficient").value(true))
                .andExpect(jsonPath("$.convertible").value(true));

        MvcResult converted = mockMvc.perform(post("/api/legacy-conversions")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(convertBody(jpySource, jpyCard)))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.currency").value("JPY"))
                .andReturn();
        mockMvc.perform(get("/api/legacy-conversions/" + json(converted).get("id").asLong())
                        .cookie(user.session()))
                .andExpect(jsonPath("$.currency").value("JPY"));
    }

    @Test
    void theYenLimitMessageHasNoDecimalsAndNoReais() throws Exception {
        long jpySource = createLegacyTransaction("30000", "JPY");
        long smallJpyCard = createCard("Card JPY", "10000", "JPY");

        MvcResult result = mockMvc.perform(post("/api/legacy-conversions/preview")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(previewBody(jpySource, smallJpyCard)))
                .andExpect(jsonPath("$.convertible").value(false))
                .andExpect(jsonPath("$.limit.sufficient").value(false))
                .andReturn();

        String message = json(result).get("blockers").get(0).get("message").asText();
        assertThat(json(result).get("blockers").get(0).get("code").asText())
                .isEqualTo("INSUFFICIENT_CARD_LIMIT");
        assertThat(message).isEqualTo(
                "Limite disponível insuficiente: a conversão de %s excede o limite livre de %s."
                        .formatted(MoneyRules.format(new BigDecimal("30000"), CurrencyCode.JPY),
                                MoneyRules.format(new BigDecimal("10000"), CurrencyCode.JPY)));
        assertThat(message).doesNotContain(",00").doesNotContain("R$");
    }

    @Test
    void aYenSourceAgainstABrlCardIsBlockedOnlyByTheCurrency() throws Exception {
        // 30000 JPY would not "fit" a 10000 BRL limit if compared as bare numbers.
        long jpySource = createLegacyTransaction("30000", "JPY");

        mockMvc.perform(post("/api/legacy-conversions/preview")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(previewBody(jpySource, brlCardId)))
                .andExpect(jsonPath("$.currency").value("JPY"))
                .andExpect(jsonPath("$.card.currency").value("BRL"))
                .andExpect(jsonPath("$.limit.currency").value("BRL"))
                .andExpect(jsonPath("$.limit.availableAfter").doesNotExist())
                .andExpect(jsonPath("$.limit.sufficient").value(false))
                .andExpect(jsonPath("$.blockers.length()").value(1))
                .andExpect(jsonPath("$.blockers[0].code").value("LEGACY_CONVERSION_CURRENCY_MISMATCH"))
                .andExpect(jsonPath("$.blockers[0].message").value(
                        "A transação está em JPY e o cartão em BRL: a conversão exige a mesma moeda."));
        mockMvc.perform(post("/api/legacy-conversions")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(convertBody(jpySource, brlCardId)))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("LEGACY_CONVERSION_CURRENCY_MISMATCH"));
        assertThat(conversionCount()).isZero();
    }

    // ── another owner's rows are absent, whatever their currencies ───────────

    @Test
    void anotherOwnersMismatchedSourceAndCardAreAbsentNot422() throws Exception {
        long usdSource = createLegacyTransaction("200.00", "USD");
        long usdCard = createCard("Card USD A", "10000", "USD");
        TestUser other = registerUser("Vizinho");
        long otherBrlCard = createCard(other, "Cartão B", "10000", "BRL");
        long otherUsdCard = createCard(other, "Card USD B", "10000", "USD");
        long otherSource = createLegacyTransaction(other, "300.00", "BRL");
        String month = java.time.YearMonth.from(LocalDate.now(clock)).toString();

        // B reaching for A's source, with B's own card in a currency that would
        // mismatch (BRL) or match (USD): both answer 404, never the currency code.
        for (long ownCard : new long[] {otherBrlCard, otherUsdCard}) {
            mockMvc.perform(post("/api/legacy-conversions/preview")
                            .cookie(other.session()).with(csrf())
                            .contentType(MediaType.APPLICATION_JSON)
                            .content(previewBody(usdSource, ownCard)))
                    .andExpect(status().isNotFound());
            mockMvc.perform(post("/api/legacy-conversions")
                            .cookie(other.session()).with(csrf())
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("""
                                    {"transactionId": %d, "cardId": %d,
                                     "effectivePurchaseDate": "%s", "installmentCount": 1,
                                     "firstInvoiceMonth": "%s"}
                                    """.formatted(usdSource, ownCard, sourceDate, month)))
                    .andExpect(status().isNotFound());
        }

        // B's own source against A's card (a different currency): 404 as well.
        mockMvc.perform(post("/api/legacy-conversions/preview")
                        .cookie(other.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(previewBody(otherSource, usdCard)))
                .andExpect(status().isNotFound());
        mockMvc.perform(post("/api/legacy-conversions")
                        .cookie(other.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"transactionId": %d, "cardId": %d,
                                 "effectivePurchaseDate": "%s", "installmentCount": 1,
                                 "firstInvoiceMonth": "%s"}
                                """.formatted(otherSource, usdCard, sourceDate, month)))
                .andExpect(status().isNotFound());

        assertThat(conversionCount(user)).isZero();
        assertThat(conversionCount(other)).isZero();
        mockMvc.perform(get("/api/transactions/" + usdSource).cookie(user.session()))
                .andExpect(jsonPath("$.financiallyActive").value(true));
    }

    @Test
    void anotherOwnersCurrenciesNeverEnterThePendingTotals() throws Exception {
        createLegacyTransaction("300.00", "BRL");
        createLegacyTransaction("200.00", "USD");
        TestUser other = registerUser("Vizinho");

        // B has nothing: A's BRL and USD rows are not B's pending money.
        mockMvc.perform(get("/api/legacy-conversions").cookie(other.session()))
                .andExpect(jsonPath("$.summary.pendingAmount").value(0.00))
                .andExpect(jsonPath("$.summary.pendingTotals.byCurrency.length()").value(0))
                .andExpect(jsonPath("$.summary.pendingTotals.homogeneous").value(true))
                .andExpect(jsonPath("$.page.totalElements").value(0));

        // With a row of their own, B sees exactly that one and its currency.
        createLegacyTransaction(other, "50.00", "BRL");
        mockMvc.perform(get("/api/legacy-conversions").cookie(other.session()))
                .andExpect(jsonPath("$.summary.pendingAmount").value(50.00))
                .andExpect(jsonPath("$.summary.pendingTotals.byCurrency.length()").value(1))
                .andExpect(jsonPath("$.summary.pendingTotals.byCurrency[0].currency").value("BRL"))
                .andExpect(jsonPath("$.summary.pendingTotals.byCurrency[0].amount").value(50.00))
                .andExpect(jsonPath("$.summary.pendingTotals.baseTotal").value(50.00));

        // And A is unaffected by B.
        mockMvc.perform(get("/api/legacy-conversions").cookie(user.session()))
                .andExpect(jsonPath("$.summary.pendingTotals.byCurrency.length()").value(2));
    }

    @Test
    void batchReportsTheMismatchPerItemAndStillConvertsTheRest() throws Exception {
        long usdSource = createLegacyTransaction("200.00", "USD");
        long brlSource = createLegacyTransaction("300.00", "BRL");
        String batch = """
                {"items": [%s, %s]}
                """.formatted(
                convertBody(brlSource, brlCardId).trim(),
                // The mismatched item is built by hand: its preview is a blocked one.
                previewBody(usdSource, brlCardId).replace("\"installmentCount\": 1",
                        "\"installmentCount\": 1, \"firstInvoiceMonth\": \""
                                + preview(usdSource, brlCardId).get("firstInvoiceMonth").asText()
                                + "\"").trim());

        mockMvc.perform(post("/api/legacy-conversions/batch")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(batch))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.succeeded").value(1))
                .andExpect(jsonPath("$.failed").value(1))
                .andExpect(jsonPath("$.results[0].status").value("SUCCESS"))
                .andExpect(jsonPath("$.results[1].status").value("FAILED"))
                .andExpect(jsonPath("$.results[1].errorCode")
                        .value("LEGACY_CONVERSION_CURRENCY_MISMATCH"));
        assertThat(conversionCount()).isEqualTo(1);
    }

    // ── limit message speaks the card's currency ─────────────────────────────

    @Test
    void insufficientLimitMessageUsesTheCardCurrencyFormat() throws Exception {
        long usdSource = createLegacyTransaction("300.00", "USD");
        long smallUsdCard = createCard("Card USD", "100", "USD");

        MvcResult result = mockMvc.perform(post("/api/legacy-conversions/preview")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(previewBody(usdSource, smallUsdCard)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.convertible").value(false))
                .andExpect(jsonPath("$.blockers[?(@.code == 'INSUFFICIENT_CARD_LIMIT')]").exists())
                .andReturn();

        String message = json(result).get("blockers").get(0).get("message").asText();
        assertThat(message).contains("US$").doesNotContain("R$");
    }

    @Test
    void insufficientLimitMessageOnABrlCardStillUsesReais() throws Exception {
        long brlSource = createLegacyTransaction("300.00", "BRL");
        long smallBrlCard = createCard("Cartão Pequeno", "100", "BRL");

        MvcResult result = mockMvc.perform(post("/api/legacy-conversions/preview")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(previewBody(brlSource, smallBrlCard)))
                .andReturn();

        String message = json(result).get("blockers").get(0).get("message").asText();
        assertThat(message).contains("R$");
    }
}
