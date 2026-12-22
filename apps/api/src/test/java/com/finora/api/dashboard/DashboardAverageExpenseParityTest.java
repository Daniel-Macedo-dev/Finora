package com.finora.api.dashboard;

import static org.assertj.core.api.Assertions.assertThat;

import com.finora.api.common.money.CurrencyCode;
import com.finora.api.financialcontext.FinancialContextCardFixtures;
import com.finora.api.financialcontext.FinancialContextService;
import java.math.BigDecimal;
import java.math.RoundingMode;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * The converted average expense and the dashboard speak of the same money: the
 * average is the three months' converted expenses divided by three.
 */
class DashboardAverageExpenseParityTest extends FinancialContextCardFixtures {

    @Autowired
    private FinancialContextService service;

    @Test
    void theConvertedAverageExpenseIsTheAverageOfTheDashboardsExpenses() throws Exception {
        long card = card(CurrencyCode.USD);
        for (int back = 1; back <= 3; back++) {
            income("3000.00", back, CurrencyCode.BRL);
            expense("100.00", back, CurrencyCode.BRL);
            // Same day and currency as the card charge: the dashboard converts
            // them as one group, and 1.5 makes a second rounding visible.
            expenseOn("10.01", month.minusMonths(back).atEndOfMonth(), CurrencyCode.USD);
            purchase(card, "10.01", back, 1);
            rate(CurrencyCode.USD, month.minusMonths(back).atEndOfMonth(), "1.5");
        }
        adjustment(card, 2, "FEE", "0.01");

        BigDecimal dashboard = BigDecimal.ZERO;
        for (int back = 1; back <= 3; back++) {
            dashboard = dashboard.add(read("/api/dashboard?month=" + month.minusMonths(back))
                    .at("/expense/converted/amount").decimalValue());
        }
        var context = service.buildConverted(user.id(), today);

        assertThat(context.averageExpenses().converted().amount()).isEqualByComparingTo(
                dashboard.divide(BigDecimal.valueOf(3), 2, RoundingMode.HALF_UP));
    }
}
