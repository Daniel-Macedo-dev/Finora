package com.finora.api.purchaseanalysis;

import static org.assertj.core.api.Assertions.assertThat;
import static org.junit.jupiter.api.Assertions.assertAll;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.finora.api.AbstractIntegrationTest;
import com.finora.api.category.CategoryType;
import com.finora.api.common.money.CurrencyCode;
import com.finora.api.creditcard.CreditCardRepository;
import com.finora.api.creditcard.InvoiceCycleCalculator;
import com.finora.api.creditcard.invoice.CardInvoice;
import com.finora.api.creditcard.invoice.CardInvoiceRepository;
import com.finora.api.exchangerate.ExchangeRate;
import com.finora.api.exchangerate.ExchangeRateRepository;
import com.finora.api.exchangerate.RateSource;
import com.finora.api.forecast.ForecastService;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.LocalDate;
import java.time.YearMonth;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import tools.jackson.databind.JsonNode;

/**
 * "Posso comprar isso?" and "Compra viável" say which expected bills, card
 * invoices and entries without an account they leave out of the next 30 days.
 * Every date is derived from the injected business {@link Clock}.
 */
class PurchaseAnalysisUncountedBillsTest extends AbstractIntegrationTest {

    private static final DateTimeFormatter BR_DATE = DateTimeFormatter.ofPattern("dd/MM/yyyy");

    private static final String ANALYSIS_PREFIX = "O caixa desta análise não conta ";

    private static final String CASH_ONLY = "A análise usa apenas o caixa atual: ainda não há "
            + "meses anteriores com transações para estimar renda e sobra mensal.";

    private static final String VIABLE_TODAY = "Notebook pode ser comprado à vista por "
            + "R$\u00a0100,00 mantendo a reserva mínima de caixa. Veja a análise completa na lista "
            + "de desejos.";

    @Autowired
    private CardInvoiceRepository invoices;

    @Autowired
    private CreditCardRepository creditCards;

    @Autowired
    private ExchangeRateRepository rates;

    @Autowired
    private Clock clock;

    @MockitoSpyBean
    private ForecastService forecasts;

    private LocalDate today;
    private TestUser alice;
    private long checking;

    @BeforeEach
    void aThousandInTheAccountAndNoReserve() throws Exception {
        today = LocalDate.now(clock);
        alice = registerUser("Alice");
        settings("BRL");
        checking = account(alice, "Conta", "BRL", "1000.00");
    }

    // ── What is left out ─────────────────────────────────────────────────────

    @Test
    void billsInvoicesAndEntriesWithoutAnAccountAreSaidOnceEach() throws Exception {
        long item = cashItem("Notebook", "100.00");
        fourThingsLeftOut();

        String amounts = "R$\u00a01.470,88 em contas previstas e faturas com vencimento até "
                + day(30) + ".";
        assertThat(warnings(analysis(item))).containsExactly(CASH_ONLY, ANALYSIS_PREFIX + amounts);
        assertThat(viableMessage()).isEqualTo(VIABLE_TODAY + " Não conta " + amounts);
    }

    @Test
    void whatTheCalculationAlreadyCountsIsNotSaid() throws Exception {
        long item = cashItem("Notebook", "100.00");
        bill(alice, checking, "100.00", today.plusDays(5));
        record(alice, "EXPENSE", checking, "50.00", today.plusDays(2), null);
        long card = card(alice, checking);
        long invoice = invoice(alice, card, "400.00", today.plusDays(10));
        pay(card, invoice, "150.00", today.plusDays(3));

        // The bill and what the invoice still owes; not the entry, not the payment.
        assertThat(uncounted(analysis(item))).isEqualTo(ANALYSIS_PREFIX + "R$\u00a0350,00 em contas "
                + "previstas e faturas com vencimento até " + day(30) + ".");
    }

    @Test
    void theThirtiethDayCountsAndTheThirtyFirstDoesNot() throws Exception {
        long item = cashItem("Notebook", "100.00");
        bill(alice, checking, "20.00", today.plusDays(31));
        assertThat(warnings(analysis(item))).containsExactly(CASH_ONLY);
        assertThat(viableMessage()).isEqualTo(VIABLE_TODAY);

        bill(alice, checking, "10.00", today.plusDays(30));

        assertThat(uncounted(analysis(item))).isEqualTo(ANALYSIS_PREFIX + "R$\u00a010,00 em contas "
                + "previstas e faturas com vencimento até " + day(30) + ".");
    }

    @Test
    void expectedIncomeAloneSaysNothing() throws Exception {
        long item = cashItem("Notebook", "100.00");
        expectedIncome(checking, "5000.00", today.plusDays(5));
        record(alice, "INCOME", null, "300.00", today.plusDays(6), null);

        assertThat(warnings(analysis(item))).containsExactly(CASH_ONLY);
        assertThat(viableMessage()).isEqualTo(VIABLE_TODAY);
    }

    @Test
    void anAccountWithNothingExpectedKeepsTodaysTexts() throws Exception {
        long item = cashItem("Notebook", "100.00");

        assertThat(warnings(analysis(item))).containsExactly(CASH_ONLY);
        assertThat(viableMessage()).isEqualTo(VIABLE_TODAY);
    }

    // ── Recurring transfers between own accounts ─────────────────────────────

    @Test
    void aRecurringTransferBetweenOwnAccountsIsNotSaid() throws Exception {
        long item = cashItem("Notebook", "100.00");
        long savings = account(alice, "Reserva", "BRL", "0.00");
        recurring("EXPENSE", checking, "400.00", today.plusDays(5), "PIX");
        recurring("INCOME", savings, "400.00", today.plusDays(5), "BANK_TRANSFER");

        assertThat(warnings(analysis(item))).containsExactly(CASH_ONLY);
        assertThat(viableMessage()).isEqualTo(VIABLE_TODAY);
    }

    @ParameterizedTest
    @CsvSource({"DEBIT, DEBIT", "PIX, DEBIT", "DEBIT, BANK_TRANSFER", ","})
    void thePairPaidAnotherWayIsSaid(String paidBy, String receivedBy) throws Exception {
        long item = cashItem("Notebook", "100.00");
        long savings = account(alice, "Reserva", "BRL", "0.00");
        recurring("EXPENSE", checking, "400.00", today.plusDays(5), paidBy);
        recurring("INCOME", savings, "400.00", today.plusDays(5), receivedBy);

        assertBothSay(item, "R$\u00a0400,00");
    }

    @Test
    void oneLegAloneIsSaid() throws Exception {
        long item = cashItem("Notebook", "100.00");
        recurring("EXPENSE", checking, "400.00", today.plusDays(5), "PIX");

        assertBothSay(item, "R$\u00a0400,00");
    }

    @Test
    void anExpenseAndAnIncomeOnOneAccountAreNotATransfer() throws Exception {
        long item = cashItem("Notebook", "100.00");
        recurring("EXPENSE", checking, "400.00", today.plusDays(5), "PIX");
        recurring("INCOME", checking, "400.00", today.plusDays(5), "PIX");

        assertBothSay(item, "R$\u00a0400,00");
    }

    @Test
    void besideARealBillOnlyTheBillIsSaid() throws Exception {
        long item = cashItem("Notebook", "100.00");
        long savings = account(alice, "Reserva", "BRL", "0.00");
        recurring("EXPENSE", checking, "400.00", today.plusDays(5), "PIX");
        recurring("INCOME", savings, "400.00", today.plusDays(5), "BANK_TRANSFER");
        // The same day and amount as the transfer: one income cancels one expense only.
        bill(alice, checking, "400.00", today.plusDays(5));
        bill(alice, checking, "50.00", today.plusDays(5));

        assertBothSay(item, "R$\u00a0450,00");
    }

    @Test
    void anIncomingSideAlreadyRecordedDoesNotSilenceTheOutgoingOne() throws Exception {
        long item = cashItem("Notebook", "100.00");
        long savings = account(alice, "Reserva", "BRL", "0.00");
        recurring("EXPENSE", checking, "400.00", today.plusDays(5), "PIX");
        recorded("INCOME", savings, "400.00", today.plusDays(5), "BANK_TRANSFER");

        assertBothSay(item, "R$\u00a0400,00");
    }

    @Test
    void aRecordedIncomeDoesNotCancelASecondExpectedOutgoingSide() throws Exception {
        long item = cashItem("Notebook", "100.00");
        long savings = account(alice, "Reserva", "BRL", "0.00");
        recurring("EXPENSE", checking, "400.00", today.plusDays(5), "PIX");
        recurring("EXPENSE", checking, "400.00", today.plusDays(5), "PIX");
        recurring("INCOME", savings, "400.00", today.plusDays(5), "BANK_TRANSFER");
        recorded("INCOME", savings, "400.00", today.plusDays(5), "BANK_TRANSFER");

        // One pair is still expected on both sides; the other expense is not.
        assertBothSay(item, "R$\u00a0400,00");
    }

    @Test
    void anOutgoingSideAlreadyRecordedIsAlreadyCounted() throws Exception {
        long item = cashItem("Notebook", "100.00");
        long savings = account(alice, "Reserva", "BRL", "0.00");
        recorded("EXPENSE", checking, "400.00", today.plusDays(5), "PIX");
        recurring("INCOME", savings, "400.00", today.plusDays(5), "BANK_TRANSFER");

        assertThat(warnings(analysis(item))).containsExactly(CASH_ONLY);
        assertThat(viableMessage()).isEqualTo(VIABLE_TODAY);
    }

    // ── Currencies ───────────────────────────────────────────────────────────

    @Test
    void eachCurrencyHasItsOwnAmountWithTheBaseFirst() throws Exception {
        long item = cashItem("Notebook", "100.00");
        record(alice, "EXPENSE", null, "7.00", today.plusDays(3), "EUR");
        record(alice, "EXPENSE", null, "20.00", today.plusDays(4), "USD");
        bill(alice, checking, "10.00", today.plusDays(5));
        // A quotation exists and still nothing is converted into one total.
        rate("5.00", today);

        String amounts = "R$\u00a010,00, US$\u00a020,00 e €\u00a07,00 em contas previstas e faturas "
                + "com vencimento até " + day(30) + ".";
        assertThat(uncounted(analysis(item))).isEqualTo(ANALYSIS_PREFIX + amounts);
        assertThat(viableMessage()).endsWith(" Não conta " + amounts);
    }

    @Test
    void theBaseCurrencyComesBeforeTheCatalogueOrder() throws Exception {
        // A base currency can only be chosen before there is any account.
        alice = registerUser("Carla");
        settings("USD");
        account(alice, "Checking", "USD", "1000.00");
        rates.saveAndFlush(new ExchangeRate(alice.id(), CurrencyCode.BRL, CurrencyCode.USD, today,
                new BigDecimal("0.20"), RateSource.MANUAL));
        long item = item("Cable", "USD", """
                {"merchant": "Loja", "kind": "CASH", "basePrice": 10.00, "shipping": 0, "fees": 0}
                """);
        record(alice, "EXPENSE", null, "10.00", today.plusDays(3), "BRL");
        record(alice, "EXPENSE", null, "20.00", today.plusDays(4), "USD");

        assertThat(uncounted(analysis(item))).isEqualTo(ANALYSIS_PREFIX
                + "US$\u00a020,00 e R$\u00a010,00 em contas previstas e faturas com vencimento até "
                + day(30) + ".");
    }

    // ── The three recommendations ────────────────────────────────────────────

    @Test
    void anInstallmentRecommendationSaysItLast() throws Exception {
        long item = item("Notebook", "BRL", """
                {"merchant": "Loja", "kind": "INSTALLMENT", "basePrice": 300.00, "shipping": 0,
                 "fees": 0, "installmentCount": 3, "installmentAmount": 100.00}
                """);
        record(alice, "EXPENSE", null, "70.00", today.plusDays(7), null);

        JsonNode body = analysis(item);

        assertThat(body.at("/recommendation/type").asString()).isEqualTo("BUY_INSTALLMENT");
        // After the cash-only warning and the option's own two.
        assertThat(warnings(body)).hasSize(4).last().isEqualTo(ANALYSIS_PREFIX + "R$\u00a070,00 em "
                + "contas previstas e faturas com vencimento até " + day(30) + ".");
    }

    @Test
    void aWaitRecommendationSaysItLast() throws Exception {
        long item = cashItem("Notebook", "5000.00");
        record(alice, "EXPENSE", null, "70.00", today.plusDays(7), null);

        JsonNode body = analysis(item);

        assertThat(body.at("/recommendation/type").asString()).isEqualTo("WAIT");
        // After the cash-only warning and the one about the missing surplus.
        assertThat(warnings(body)).hasSize(3).last().isEqualTo(ANALYSIS_PREFIX + "R$\u00a070,00 em "
                + "contas previstas e faturas com vencimento até " + day(30) + ".");
    }

    // ── Nothing else changes ─────────────────────────────────────────────────

    @Test
    void theVerdictAndTheAmountsIgnoreTheExpectedBills() throws Exception {
        long cheap = cashItem("Notebook", "100.00");
        long dear = cashItem("Câmera", "5000.00");
        JsonNode cheapBefore = analysis(cheap);
        JsonNode dearBefore = analysis(dear);

        fourThingsLeftOut();

        JsonNode cheapAfter = analysis(cheap);
        JsonNode dearAfter = analysis(dear);
        assertThat(cheapAfter.at("/recommendation/type").asString()).isEqualTo("BUY_CASH");
        assertThat(dearAfter.at("/recommendation/type").asString()).isEqualTo("WAIT");
        for (String pointer : List.of("/recommendation/type", "/recommendation/explanation",
                "/recommendation/requiredAdditionalCash", "/assumptions/availableCash",
                "/options")) {
            assertThat(cheapAfter.at(pointer)).as(pointer).isEqualTo(cheapBefore.at(pointer));
            assertThat(dearAfter.at(pointer)).as(pointer).isEqualTo(dearBefore.at(pointer));
        }
        assertThat(dearAfter.at("/recommendation/requiredAdditionalCash").decimalValue())
                .isEqualByComparingTo("4000.00");
        assertThat(cheapAfter.at("/options/0/cashAfterPurchase").decimalValue())
                .isEqualByComparingTo("900.00");
    }

    @Test
    void anotherUsersBillsChangeNothing() throws Exception {
        long item = cashItem("Notebook", "100.00");
        JsonNode before = analysis(item);

        TestUser bruno = registerUser("Bruno");
        long his = account(bruno, "Conta dele", "BRL", "1000.00");
        bill(bruno, his, "800.00", today.plusDays(5));
        bill(bruno, his, "200.00", today.minusDays(3));
        invoice(bruno, card(bruno, null), "400.00", today.plusDays(10));
        record(bruno, "EXPENSE", null, "70.00", today.plusDays(7), null);

        assertThat(analysis(item)).isEqualTo(before);
        assertThat(viableMessage()).isEqualTo(VIABLE_TODAY);
    }

    @Test
    void theInsightAndTheAnalysisGiveTheSameAmountAndDate() throws Exception {
        long item = cashItem("Notebook", "100.00");
        bill(alice, checking, "33.33", today.plusDays(12));

        String analysed = uncounted(analysis(item));
        String insight = viableMessage();

        assertThat(analysed).startsWith(ANALYSIS_PREFIX + "R$\u00a033,33 ");
        assertThat(insight).endsWith(" Não conta " + analysed.substring(ANALYSIS_PREFIX.length()));
    }

    // ── When the forecast is read ────────────────────────────────────────────

    @Test
    void severalViableItemsReadTheForecastOnce() throws Exception {
        cashItem("Notebook", "100.00");
        cashItem("Câmera", "200.00");
        cashItem("Cadeira", "300.00");
        bill(alice, checking, "10.00", today.plusDays(5));

        JsonNode response = insights();

        assertThat(viableMessages(response)).hasSize(3)
                .allSatisfy(message -> assertThat(message).contains(" Não conta R$\u00a010,00 "));
        verify(forecasts, times(1)).externalMovements(any(), anyInt(), any());
    }

    @Test
    void theForecastIsNotReadWhenNoTextWouldUseIt() throws Exception {
        long withoutOptions = create(alice, "/api/wishlist", """
                {"name": "Sem opções", "priority": "MEDIUM"}
                """);
        cashItem("Câmera", "5000.00");

        assertThat(analysis(withoutOptions).at("/recommendation/type").asString())
                .isEqualTo("NO_OPTIONS");
        assertThat(viableMessages(insights())).isEmpty();

        verify(forecasts, never()).externalMovements(any(), anyInt(), any());
    }

    // ── Fixtures ─────────────────────────────────────────────────────────────

    /** 800 + 400.88 + 200 + 70 = 1 470.88. */
    private void fourThingsLeftOut() throws Exception {
        bill(alice, checking, "800.00", today.plusDays(5));
        invoice(alice, card(alice, null), "400.88", today.plusDays(10));
        bill(alice, checking, "200.00", today.minusDays(3));
        record(alice, "EXPENSE", null, "70.00", today.plusDays(7), null);
    }

    private String day(int ahead) {
        return today.plusDays(ahead).format(BR_DATE);
    }

    private void settings(String base) throws Exception {
        mockMvc.perform(put("/api/settings")
                        .cookie(alice.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"baseCurrency": "%s", "minimumCashBuffer": 0,
                                 "maxInstallmentCommitmentRatio": 0.3,
                                 "monthlyOpportunityRate": 0, "budgetWarningThreshold": 0.8}
                                """.formatted(base)))
                .andExpect(status().isOk());
    }

    private long account(TestUser owner, String name, String currency, String opening)
            throws Exception {
        return create(owner, "/api/accounts", """
                {"name": "%s", "type": "CHECKING", "openingBalance": %s, "currency": "%s"}
                """.formatted(name, opening, currency));
    }

    /** A recurring account bill whose first occurrence is {@code date}. */
    private void bill(TestUser owner, long account, String amount, LocalDate date)
            throws Exception {
        commitment(owner, categoryId(owner, "Assinaturas", CategoryType.EXPENSE), account, amount,
                date);
    }

    /** A recurring entry of Alice's with a payment method; null leaves it unsaid. */
    private void recurring(String type, long account, String amount, LocalDate date,
            String method) throws Exception {
        String category = type.equals("INCOME") ? "Salário" : "Assinaturas";
        create(alice, "/api/commitments", """
                {"description": "Recorrente", "amount": %s, "categoryId": %d,
                 "cadence": "YEARLY", "startDate": "%s", "targetKind": "ACCOUNT_TRANSACTION",
                 "accountId": %d, "paymentMethod": %s}
                """.formatted(amount,
                categoryId(alice, category, CategoryType.valueOf(type)), date, account,
                method == null ? "null" : "\"" + method + "\""));
    }

    private void assertBothSay(long item, String amounts) throws Exception {
        String rest = amounts + " em contas previstas e faturas com vencimento até " + day(30)
                + ".";
        JsonNode analysed = analysis(item);
        String insight = viableMessage();
        // Both are checked even when the first one fails.
        assertAll(
                () -> assertThat(uncounted(analysed)).isEqualTo(ANALYSIS_PREFIX + rest),
                () -> assertThat(insight).isEqualTo(VIABLE_TODAY + " Não conta " + rest));
    }

    /** An entry of Alice's already recorded on an account, with a payment method. */
    private void recorded(String type, long account, String amount, LocalDate date,
            String method) throws Exception {
        String category = type.equals("INCOME") ? "Salário" : "Assinaturas";
        create(alice, "/api/transactions", """
                {"type": "%s", "amount": %s, "description": "Lançamento", "date": "%s",
                 "categoryId": %d, "accountId": %d, "paymentMethod": "%s"}
                """.formatted(type, amount, date,
                categoryId(alice, category, CategoryType.valueOf(type)), account, method));
    }

    private void expectedIncome(long account, String amount, LocalDate date) throws Exception {
        commitment(alice, categoryId(alice, "Salário", CategoryType.INCOME), account, amount, date);
    }

    private void commitment(TestUser owner, long category, long account, String amount,
            LocalDate date) throws Exception {
        create(owner, "/api/commitments", """
                {"description": "Conta prevista", "amount": %s, "categoryId": %d,
                 "cadence": "YEARLY", "startDate": "%s", "targetKind": "ACCOUNT_TRANSACTION",
                 "accountId": %d}
                """.formatted(amount, category, date, account));
    }

    /** A null account is an entry without one; a null currency is the base one. */
    private void record(TestUser owner, String type, Long account, String amount, LocalDate date,
            String currency) throws Exception {
        String category = type.equals("INCOME") ? "Salário" : "Assinaturas";
        create(owner, "/api/transactions", """
                {"type": "%s", "amount": %s, "description": "Lançamento", "date": "%s",
                 "categoryId": %d, "accountId": %s, "currency": %s}
                """.formatted(type, amount, date,
                categoryId(owner, category, CategoryType.valueOf(type)), account,
                currency == null ? "null" : "\"" + currency + "\""));
    }

    private long card(TestUser owner, Long payingAccount) throws Exception {
        return create(owner, "/api/credit-cards", """
                {"name": "Cartão", "brand": "VISA", "creditLimit": 5000.00,
                 "closingDay": 10, "dueDay": 20, "defaultPaymentAccountId": %s}
                """.formatted(payingAccount));
    }

    /** One purchase today on an invoice saved as due on {@code due}. */
    private long invoice(TestUser owner, long card, String amount, LocalDate due)
            throws Exception {
        YearMonth month = InvoiceCycleCalculator.cycleForPurchase(10, 20, today).referenceMonth();
        long invoice = invoices.saveAndFlush(new CardInvoice(owner.id(),
                creditCards.getReferenceById(card), month, due.minusDays(7), due)).getId();
        create(owner, "/api/credit-cards/" + card + "/purchases", """
                {"description": "Compra", "categoryId": %d, "purchaseDate": "%s",
                 "totalAmount": %s, "installmentCount": 1}
                """.formatted(categoryId(owner, "Assinaturas", CategoryType.EXPENSE), today,
                amount));
        return invoice;
    }

    private void pay(long card, long invoice, String amount, LocalDate date) throws Exception {
        mockMvc.perform(post("/api/credit-cards/{card}/invoices/{invoice}/payments", card, invoice)
                        .cookie(alice.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"accountId": %d, "amount": %s, "paidOn": "%s"}
                                """.formatted(checking, amount, date)))
                .andExpect(status().isCreated());
    }

    private void rate(String value, LocalDate date) {
        rates.saveAndFlush(new ExchangeRate(alice.id(), CurrencyCode.USD, CurrencyCode.BRL, date,
                new BigDecimal(value), RateSource.MANUAL));
        rates.saveAndFlush(new ExchangeRate(alice.id(), CurrencyCode.EUR, CurrencyCode.BRL, date,
                new BigDecimal(value), RateSource.MANUAL));
    }

    private long cashItem(String name, String price) throws Exception {
        return item(name, "BRL", """
                {"merchant": "Loja", "kind": "CASH", "basePrice": %s, "shipping": 0, "fees": 0}
                """.formatted(price));
    }

    private long item(String name, String currency, String option) throws Exception {
        long item = create(alice, "/api/wishlist", """
                {"name": "%s", "priority": "MEDIUM", "currency": "%s"}
                """.formatted(name, currency));
        create(alice, "/api/wishlist/" + item + "/options", option);
        return item;
    }

    private long create(TestUser owner, String path, String body) throws Exception {
        String response = mockMvc.perform(post(path)
                        .cookie(owner.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isCreated())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        return objectMapper.readTree(response).get("id").asLong();
    }

    private JsonNode analysis(long item) throws Exception {
        return read(get("/api/wishlist/{id}/analysis", item).cookie(alice.session()));
    }

    private JsonNode insights() throws Exception {
        return read(get("/api/insights").cookie(alice.session())
                .param("month", YearMonth.from(today).toString()));
    }

    private JsonNode read(org.springframework.test.web.servlet.RequestBuilder request)
            throws Exception {
        String body = mockMvc.perform(request)
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        return objectMapper.readTree(body);
    }

    private static List<String> warnings(JsonNode body) {
        assertThat(body.at("/recommendation/warnings").isArray()).as("warnings in %s", body)
                .isTrue();
        List<String> warnings = new ArrayList<>();
        body.at("/recommendation/warnings").forEach(node -> warnings.add(node.asString()));
        return warnings;
    }

    /** The one warning about what is left out, which must be the last. */
    private static String uncounted(JsonNode body) {
        List<String> warnings = warnings(body);
        assertThat(warnings).filteredOn(warning -> warning.startsWith(ANALYSIS_PREFIX))
                .hasSize(1);
        assertThat(warnings.getLast()).startsWith(ANALYSIS_PREFIX);
        return warnings.getLast();
    }

    private String viableMessage() throws Exception {
        List<String> messages = viableMessages(insights());
        assertThat(messages).hasSize(1);
        return messages.getFirst();
    }

    private static List<String> viableMessages(JsonNode response) {
        assertThat(response.get("insights").isArray()).as("insights in %s", response).isTrue();
        List<String> messages = new ArrayList<>();
        response.get("insights").forEach(insight -> {
            if (insight.get("type").asString().equals("WISHLIST_AFFORDABLE")) {
                messages.add(insight.get("message").asString());
            }
        });
        return messages;
    }
}
