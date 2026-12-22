package com.finora.api.financialcontext;

import static org.assertj.core.api.Assertions.assertThat;

import com.finora.api.common.money.ConvertedTotal;
import com.finora.api.common.money.CurrencyCode;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * The average expense and surplus count the credit card the way the dashboard
 * does: active installments and net adjustments of the invoice month, never the
 * invoice payment.
 */
class FinancialContextCardExpenseTest extends FinancialContextCardFixtures {

    @Autowired
    private FinancialContextService service;

    private FinancialContext context() {
        return service.build(user.id(), today);
    }

    private void incomeHistory(String amount) {
        for (int back = 1; back <= 3; back++) {
            income(amount, back, CurrencyCode.BRL);
        }
    }

    @Test
    void installmentsOfTheWindowAreExpenseOfTheirInvoiceMonth() throws Exception {
        incomeHistory("3000.00");
        for (int back = 1; back <= 3; back++) {
            expense("1000.00", back, CurrencyCode.BRL);
        }
        // 600 on each of the three invoices of the window.
        purchase(card(CurrencyCode.BRL), "1800.00", 3, 3);

        var context = context();

        assertThat(context.averageExpenses().baseAverage()).isEqualByComparingTo("1600.00");
        assertThat(context.averageSurplus().baseAverage()).isEqualByComparingTo("1400.00");
        assertThat(context.averageIncome().baseAverage()).isEqualByComparingTo("3000.00");
        assertThat(context.averageExpenses().baseMonthsUsed()).isEqualTo(3);
    }

    @Test
    void debitsAndCreditsOfTheInvoiceMoveTheAverage() throws Exception {
        incomeHistory("3000.00");
        long card = card(CurrencyCode.BRL);
        purchase(card, "600.00", 1, 1);
        adjustment(card, 1, "FEE", "30.00");
        adjustment(card, 1, "REFUND", "90.00");

        // (600 + 30 - 90) over the three months the income moved.
        assertThat(context().averageExpenses().baseAverage()).isEqualByComparingTo("180.00");
    }

    @Test
    void aMonthWithOnlyCardSpendingIsAnActiveMonth() throws Exception {
        income("3000.00", 1, CurrencyCode.BRL);
        purchase(card(CurrencyCode.BRL), "600.00", 2, 1);

        var context = context();

        assertThat(context.averageExpenses().baseMonthsUsed()).isEqualTo(2);
        assertThat(context.averageExpenses().baseAverage()).isEqualByComparingTo("300.00");
        assertThat(context.averageIncome().baseAverage()).isEqualByComparingTo("1500.00");
        assertThat(context.averageSurplus().baseAverage()).isEqualByComparingTo("1200.00");
    }

    @Test
    void aCardOnlyHistoryIsAHistory() throws Exception {
        purchase(card(CurrencyCode.BRL), "600.00", 1, 1);

        var context = context();

        assertThat(context.averageExpenses().anyHistory()).isTrue();
        assertThat(context.averageExpenses().baseAverage()).isEqualByComparingTo("600.00");
        assertThat(context.averageSurplus().baseAverage()).isEqualByComparingTo("-600.00");
    }

    @Test
    void aCardMonthCreditedBackToZeroDidNotMove() throws Exception {
        income("3000.00", 1, CurrencyCode.BRL);
        long card = card(CurrencyCode.BRL);
        purchase(card, "600.00", 2, 1);
        adjustment(card, 2, "REFUND", "600.00");

        var context = context();

        assertThat(context.averageIncome().baseMonthsUsed()).isEqualTo(1);
        assertThat(context.averageSurplus().baseAverage()).isEqualByComparingTo("3000.00");
    }

    @Test
    void theCurrentMonthsInvoiceStaysOutOfTheWindow() throws Exception {
        purchase(card(CurrencyCode.BRL), "600.00", 0, 1);

        assertThat(context().averageExpenses().anyHistory()).isFalse();
    }

    @Test
    void payingTheInvoiceChangesNoAverage() throws Exception {
        incomeHistory("3000.00");
        long card = card(CurrencyCode.BRL);
        purchase(card, "900.00", 1, 1);
        var before = context();

        payInvoice(card, 1, "900.00");
        var after = context();

        assertThat(before.averageExpenses().baseAverage()).isEqualByComparingTo("300.00");
        assertThat(after.averageExpenses()).isEqualTo(before.averageExpenses());
        assertThat(after.averageIncome()).isEqualTo(before.averageIncome());
        assertThat(after.averageSurplus()).isEqualTo(before.averageSurplus());
    }

    @Test
    void withoutACardTheAveragesAreTheLedgers() {
        incomeHistory("3000.00");
        expense("1000.00", 1, CurrencyCode.BRL);
        expense("500.00", 2, CurrencyCode.BRL);

        var context = context();

        assertThat(context.averageExpenses().baseAverage()).isEqualByComparingTo("500.00");
        assertThat(context.averageSurplus().baseAverage()).isEqualByComparingTo("2500.00");
        assertThat(context.averageExpenses().baseMonthsUsed()).isEqualTo(3);
    }

    @Test
    void anotherOwnersCardNeverEntersTheAverage() throws Exception {
        incomeHistory("3000.00");
        TestUser other = registerUser();
        purchase(other, card(other, CurrencyCode.BRL), "900.00", 1, 1);

        assertThat(context().averageExpenses().baseAverage()).isEqualByComparingTo("0.00");
    }

    // ── A card billed in another currency ────────────────────────────────────

    @Test
    void aForeignCardIsGroupedNativelyAndConvertedWithARate() throws Exception {
        incomeHistory("3000.00");
        purchase(card(CurrencyCode.USD), "100.00", 1, 1);
        rate(CurrencyCode.USD, month.minusMonths(1).atEndOfMonth(), "5.00");

        var context = service.buildConverted(user.id(), today);

        assertThat(context.averageExpenses().forCurrency(CurrencyCode.USD))
                .isEqualByComparingTo("100.00");
        assertThat(context.averageExpenses().baseComplete()).isFalse();
        ConvertedTotal expenses = context.averageExpenses().converted();
        assertThat(expenses).isNotNull();
        assertThat(expenses.status()).isEqualTo(ConvertedTotal.Status.COMPLETE);
        // 500 over three months.
        assertThat(expenses.amount()).isEqualByComparingTo("166.67");
        assertThat(context.averageSurplus().converted().amount())
                .isEqualByComparingTo("2833.33");
        assertThat(context.averageSurplus().convertedMonthsUsed()).isEqualTo(3);
    }

    @Test
    void aForeignCardWithoutARateWithholdsTheConvertedAverage() throws Exception {
        incomeHistory("3000.00");
        purchase(card(CurrencyCode.USD), "100.00", 1, 1);

        var context = service.buildConverted(user.id(), today);

        assertThat(context.averageExpenses().unconvertedCurrencies()).containsExactly("USD");
        assertThat(context.averageSurplus().baseAverage()).isNull();
        ConvertedTotal surplus = context.averageSurplus().converted();
        assertThat(surplus).isNotNull();
        assertThat(surplus.status()).isEqualTo(ConvertedTotal.Status.RATE_MISSING);
        assertThat(surplus.amount()).isNull();
        assertThat(surplus.missing()).extracting(gap -> gap.from().name()).containsExactly("USD");
        assertThat(context.missingCurrencies()).containsExactly("USD");
    }
}
