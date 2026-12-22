package com.finora.api.financialcontext;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.finora.api.AbstractIntegrationTest;
import com.finora.api.account.Account;
import com.finora.api.account.AccountRepository;
import com.finora.api.account.AccountType;
import com.finora.api.category.CategoryType;
import com.finora.api.common.money.CurrencyCode;
import com.finora.api.exchangerate.ExchangeRate;
import com.finora.api.exchangerate.ExchangeRateRepository;
import com.finora.api.exchangerate.RateSource;
import com.finora.api.transaction.Transaction;
import com.finora.api.transaction.TransactionRepository;
import com.finora.api.transaction.TransactionType;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.LocalDate;
import java.time.YearMonth;
import org.junit.jupiter.api.BeforeEach;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import tools.jackson.databind.JsonNode;

/**
 * Synthetic history with a credit card, shared by the tests of the figures that
 * read the three-month average.
 *
 * <p>Every date comes from the injected business {@link Clock}. The card closes
 * on day 27, so a purchase on the first day of a month lands on that month's
 * invoice. {@code back} counts complete months before the current one.
 */
public abstract class FinancialContextCardFixtures extends AbstractIntegrationTest {

    @Autowired
    protected AccountRepository accounts;

    @Autowired
    protected TransactionRepository transactions;

    @Autowired
    protected ExchangeRateRepository rates;

    @Autowired
    protected Clock clock;

    protected LocalDate today;
    protected YearMonth month;
    protected TestUser user;

    @BeforeEach
    void cardFixturesUser() throws Exception {
        today = LocalDate.now(clock);
        month = YearMonth.from(today);
        user = registerUser();
    }

    protected void income(String amount, int back, CurrencyCode currency) {
        ledger(TransactionType.INCOME, CategoryType.INCOME, "Salário", amount,
                month.minusMonths(back).atDay(5), currency);
    }

    protected void expense(String amount, int back, CurrencyCode currency) {
        expenseOn(amount, month.minusMonths(back).atDay(6), currency);
    }

    protected void expenseOn(String amount, LocalDate date, CurrencyCode currency) {
        ledger(TransactionType.EXPENSE, CategoryType.EXPENSE, "Alimentação", amount, date,
                currency);
    }

    private void ledger(TransactionType type, CategoryType categoryType, String category,
            String amount, LocalDate date, CurrencyCode currency) {
        Transaction transaction = new Transaction(user.id(), type, new BigDecimal(amount),
                "Lançamento", date, categoryRepository
                        .findByUserIdAndNameIgnoreCaseAndType(user.id(), category, categoryType)
                        .orElseThrow());
        transaction.setCurrency(currency);
        transactions.save(transaction);
    }

    protected void account(String balance, CurrencyCode currency) {
        accounts.save(new Account(user.id(), "Conta", AccountType.CHECKING,
                new BigDecimal(balance), 0, currency));
    }

    protected void rate(CurrencyCode from, LocalDate date, String value) {
        rates.saveAndFlush(new ExchangeRate(user.id(), from, CurrencyCode.BRL, date,
                new BigDecimal(value), RateSource.MANUAL));
    }

    protected long card(CurrencyCode currency) throws Exception {
        return card(user, currency);
    }

    protected long card(TestUser owner, CurrencyCode currency) throws Exception {
        String response = mockMvc.perform(post("/api/credit-cards")
                        .cookie(owner.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name": "Cartão %s", "brand": "VISA", "creditLimit": 50000,
                                 "closingDay": 27, "dueDay": 28, "currency": "%s"}
                                """.formatted(currency.name(), currency.name())))
                .andExpect(status().isCreated())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        return objectMapper.readTree(response).get("id").asLong();
    }

    /** A purchase whose first installment is on the invoice {@code back} months ago. */
    protected void purchase(long cardId, String total, int back, int installments)
            throws Exception {
        purchase(user, cardId, total, back, installments);
    }

    protected void purchase(TestUser owner, long cardId, String total, int back,
            int installments) throws Exception {
        mockMvc.perform(post("/api/credit-cards/{id}/purchases", cardId)
                        .cookie(owner.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"description": "Compra", "categoryId": %d, "purchaseDate": "%s",
                                 "totalAmount": %s, "installmentCount": %d}
                                """.formatted(
                                categoryId(owner, "Compras", CategoryType.EXPENSE),
                                month.minusMonths(back).atDay(1), total, installments)))
                .andExpect(status().isCreated());
    }

    protected JsonNode read(String path) throws Exception {
        String body = mockMvc.perform(get(path).cookie(user.session()))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        return objectMapper.readTree(body);
    }

    private long invoiceOf(long cardId, int back) throws Exception {
        String reference = month.minusMonths(back).toString();
        for (JsonNode invoice : read("/api/credit-cards/" + cardId + "/invoices")) {
            if (invoice.get("referenceMonth").asString().startsWith(reference)) {
                return invoice.get("id").asLong();
            }
        }
        throw new AssertionError("no invoice for " + reference);
    }

    /** An adjustment on the invoice {@code back} months ago; debits need the category. */
    protected void adjustment(long cardId, int back, String kind, String amount)
            throws Exception {
        mockMvc.perform(post("/api/credit-cards/{c}/invoices/{i}/adjustments",
                        cardId, invoiceOf(cardId, back))
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"kind": "%s", "description": "Ajuste", "amount": %s,
                                 "categoryId": %d}
                                """.formatted(kind, amount,
                                categoryId(user, "Compras", CategoryType.EXPENSE))))
                .andExpect(status().isCreated());
    }

    protected void payInvoice(long cardId, int back, String amount) throws Exception {
        Account account = accounts.save(new Account(user.id(), "Pagadora", AccountType.CHECKING,
                new BigDecimal("5000.00"), 1, CurrencyCode.BRL));
        mockMvc.perform(post("/api/credit-cards/{c}/invoices/{i}/payments",
                        cardId, invoiceOf(cardId, back))
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"accountId": %d, "amount": %s, "paidOn": "%s"}
                                """.formatted(account.getId(), amount, today)))
                .andExpect(status().isCreated());
    }
}
