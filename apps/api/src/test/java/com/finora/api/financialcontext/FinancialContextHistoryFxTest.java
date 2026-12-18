package com.finora.api.financialcontext;

import static org.assertj.core.api.Assertions.assertThat;

import com.finora.api.AbstractIntegrationTest;
import com.finora.api.category.Category;
import com.finora.api.category.CategoryType;
import com.finora.api.common.money.ConvertedTotal;
import com.finora.api.common.money.CurrencyCode;
import com.finora.api.exchangerate.ExchangeRate;
import com.finora.api.exchangerate.ExchangeRateRepository;
import com.finora.api.exchangerate.RateSource;
import com.finora.api.transaction.Transaction;
import com.finora.api.transaction.TransactionRepository;
import com.finora.api.transaction.TransactionType;
import java.math.BigDecimal;
import java.time.Clock;
import java.time.LocalDate;
import java.time.YearMonth;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * Which histories {@link FinancialContextService#buildConverted} converts.
 *
 * <p>The history is read through the exchange-rate ledger whenever any
 * operand of it is foreign, income <em>or</em> expenses. A user whose income is
 * all in the base currency but whose expenses are partly in dollars must not be
 * left with an unconverted surplus when every rate exists: the dollars are in
 * the average, so the average has to be read in the base currency to mean
 * anything. A history that is entirely in the base currency is untouched.
 *
 * <p>Every date is derived from the injected business {@link Clock}.
 */
class FinancialContextHistoryFxTest extends AbstractIntegrationTest {

    @Autowired
    private FinancialContextService service;

    @Autowired
    private TransactionRepository transactions;

    @Autowired
    private ExchangeRateRepository rates;

    @Autowired
    private Clock clock;

    private LocalDate today;
    private YearMonth month;
    private TestUser user;

    @BeforeEach
    void setUp() throws Exception {
        today = LocalDate.now(clock);
        month = YearMonth.from(today);
        user = registerUser();
    }

    // ── Fixtures ─────────────────────────────────────────────────────────────

    private Category incomeCategory() {
        return categoryRepository
                .findByUserIdAndNameIgnoreCaseAndType(user.id(), "Salário", CategoryType.INCOME)
                .orElseThrow();
    }

    private Category expenseCategory() {
        return categoryRepository
                .findByUserIdAndNameIgnoreCaseAndType(user.id(), "Alimentação",
                        CategoryType.EXPENSE)
                .orElseThrow();
    }

    private LocalDate incomeDay(int back) {
        return month.minusMonths(back).atDay(5);
    }

    private LocalDate expenseDay(int back) {
        return month.minusMonths(back).atDay(6);
    }

    /** One income of the same amount on the 5th of each of the three months of the window. */
    private void incomeHistory(String amount, CurrencyCode currency) {
        for (int back = 1; back <= 3; back++) {
            Transaction transaction = new Transaction(user.id(), TransactionType.INCOME,
                    new BigDecimal(amount), "Receita", incomeDay(back), incomeCategory());
            transaction.setCurrency(currency);
            transactions.save(transaction);
        }
    }

    /** One expense of the same amount on the 6th of each of the three months of the window. */
    private void expenseHistory(String amount, CurrencyCode currency) {
        for (int back = 1; back <= 3; back++) {
            Transaction transaction = new Transaction(user.id(), TransactionType.EXPENSE,
                    new BigDecimal(amount), "Despesa", expenseDay(back), expenseCategory());
            transaction.setCurrency(currency);
            transactions.save(transaction);
        }
    }

    private void rate(CurrencyCode from, LocalDate date, String value) {
        rates.saveAndFlush(new ExchangeRate(user.id(), from, CurrencyCode.BRL, date,
                new BigDecimal(value), RateSource.MANUAL));
    }

    private void rateOnEveryExpenseDay(CurrencyCode from, String value) {
        for (int back = 1; back <= 3; back++) {
            rate(from, expenseDay(back), value);
        }
    }

    private void rateOnEveryIncomeDay(CurrencyCode from, String value) {
        for (int back = 1; back <= 3; back++) {
            rate(from, incomeDay(back), value);
        }
    }

    // ── Base income, foreign expenses ────────────────────────────────────────

    @Test
    void baseIncomeWithDollarExpensesConvertsTheWholeHistoryWhenEveryRateExists() {
        incomeHistory("3000.00", CurrencyCode.BRL);
        expenseHistory("100.00", CurrencyCode.USD);
        rateOnEveryExpenseDay(CurrencyCode.USD, "5.00");

        var context = service.buildConverted(user.id(), today);

        ConvertedTotal surplus = context.averageSurplus().converted();
        assertThat(surplus).as("the surplus must be read in the base currency").isNotNull();
        assertThat(surplus.status()).isEqualTo(ConvertedTotal.Status.COMPLETE);
        // 3 000 of income less 100 USD x 5 = 500 of expense, per month.
        assertThat(surplus.amount()).isEqualByComparingTo("2500.00");
        assertThat(context.averageSurplus().convertedMonthsUsed()).isEqualTo(3);
        assertThat(context.averageIncome().converted().amount()).isEqualByComparingTo("3000.00");
        assertThat(context.averageExpenses().converted().amount()).isEqualByComparingTo("500.00");
        assertThat(context.averageExpenses().converted().status())
                .isEqualTo(ConvertedTotal.Status.COMPLETE);
    }

    @Test
    void baseIncomeWithDollarExpensesAndNoRateIsHonestAboutTheMissingCurrency() {
        incomeHistory("3000.00", CurrencyCode.BRL);
        expenseHistory("100.00", CurrencyCode.USD);

        var context = service.buildConverted(user.id(), today);

        ConvertedTotal surplus = context.averageSurplus().converted();
        assertThat(surplus).isNotNull();
        assertThat(surplus.status()).isEqualTo(ConvertedTotal.Status.RATE_MISSING);
        assertThat(surplus.amount()).isNull();
        assertThat(surplus.missing()).extracting(gap -> gap.from().name()).containsExactly("USD");
        // The native reading stays exactly as it was.
        assertThat(context.averageSurplus().baseComplete()).isFalse();
        assertThat(context.averageSurplus().unconvertedCurrencies()).containsExactly("USD");
    }

    @Test
    void aMissingRateOnOneOfTwoForeignCurrenciesBlamesOnlyThatCurrency() {
        incomeHistory("3000.00", CurrencyCode.BRL);
        expenseHistory("100.00", CurrencyCode.USD);
        expenseHistory("10.00", CurrencyCode.EUR);
        rateOnEveryExpenseDay(CurrencyCode.USD, "5.00");

        var context = service.buildConverted(user.id(), today);

        ConvertedTotal surplus = context.averageSurplus().converted();
        assertThat(surplus.status()).isEqualTo(ConvertedTotal.Status.PARTIAL);
        assertThat(surplus.amount()).isNull();
        assertThat(surplus.missing()).extracting(gap -> gap.from().name()).containsExactly("EUR");
    }

    // ── Foreign income, base expenses ────────────────────────────────────────

    @Test
    void dollarIncomeWithBaseExpensesConvertsTheWholeHistory() {
        incomeHistory("1000.00", CurrencyCode.USD);
        expenseHistory("2000.00", CurrencyCode.BRL);
        rateOnEveryIncomeDay(CurrencyCode.USD, "5.00");

        var context = service.buildConverted(user.id(), today);

        ConvertedTotal surplus = context.averageSurplus().converted();
        assertThat(surplus).isNotNull();
        assertThat(surplus.status()).isEqualTo(ConvertedTotal.Status.COMPLETE);
        // 1 000 USD x 5 = 5 000 of income less 2 000 of expense.
        assertThat(surplus.amount()).isEqualByComparingTo("3000.00");
    }

    // ── Base-only history: nothing changes ───────────────────────────────────

    @Test
    void aHistoryEntirelyInTheBaseCurrencyIsNotConvertedAndKeepsItsFigures() {
        incomeHistory("3000.00", CurrencyCode.BRL);
        expenseHistory("1000.00", CurrencyCode.BRL);

        var context = service.buildConverted(user.id(), today);

        assertThat(context.averageIncome().converted()).isNull();
        assertThat(context.averageExpenses().converted()).isNull();
        assertThat(context.averageSurplus().converted()).isNull();
        assertThat(context.averageSurplus().convertedMonthsUsed()).isZero();
        assertThat(context.averageSurplus().baseComplete()).isTrue();
        assertThat(context.averageSurplus().baseAverage()).isEqualByComparingTo("2000.00");
        assertThat(context.averageIncome().baseAverage()).isEqualByComparingTo("3000.00");
        assertThat(context.averageExpenses().baseAverage()).isEqualByComparingTo("1000.00");
    }

    @Test
    void aUserWithoutHistoryHasNoConvertedAverage() {
        var context = service.buildConverted(user.id(), today);

        assertThat(context.averageSurplus().anyHistory()).isFalse();
        assertThat(context.averageSurplus().converted()).isNull();
    }
}
