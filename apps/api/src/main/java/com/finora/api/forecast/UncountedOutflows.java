package com.finora.api.forecast;

import com.finora.api.common.format.PtBrFormat;
import com.finora.api.common.money.CurrencyCode;
import com.finora.api.common.money.MoneyRules;
import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.springframework.stereotype.Component;

/**
 * The money expected to leave in the coming days that "Posso comprar isso?" and
 * "Compra viável" do not count, since they read only what is recorded on
 * accounts. It only reads the forecast, which already lists each movement once.
 * A transfer between the person's own accounts is silent only while neither of
 * its sides is counted: a counted income adds money the outgoing side takes.
 */
@Component
public class UncountedOutflows {

    /** The same span as the recorded days those two verdicts walk. */
    private static final int DAYS = 30;

    private final ForecastService forecasts;

    public UncountedOutflows(ForecastService forecasts) {
        this.forecasts = forecasts;
    }

    /**
     * What completes each text's own opening, one amount per currency, never
     * added together or converted: "R$ 20,00 e US$ 5,00 em contas previstas e
     * faturas com vencimento até 05/09/2026." Empty when nothing is left out.
     */
    public Optional<String> describe(Long userId) {
        ForecastService.ExternalMovements forecast =
                forecasts.externalMovements(userId, DAYS, UncountedOutflows::counted);
        Map<CurrencyCode, BigDecimal> totals = new EnumMap<>(CurrencyCode.class);
        for (ForecastDtos.ForecastEvent event : forecast.events()) {
            if (event.amount().signum() < 0) {
                totals.merge(CurrencyCode.parse(event.currency()), event.amount().negate(),
                        BigDecimal::add);
            }
        }
        if (totals.isEmpty()) {
            return Optional.empty();
        }
        // The base currency first, then catalogue order.
        CurrencyCode base = forecast.baseCurrency();
        List<String> amounts = new ArrayList<>(totals.size());
        BigDecimal inBase = totals.remove(base);
        if (inBase != null) {
            amounts.add(MoneyRules.format(inBase, base));
        }
        totals.forEach((currency, total) -> amounts.add(MoneyRules.format(total, currency)));
        return Optional.of("%s em contas previstas e faturas com vencimento até %s."
                .formatted(enumerate(amounts), PtBrFormat.date(forecast.through())));
    }

    /** Invoice payments and entries with an account are already in the calculation. */
    private static boolean counted(ForecastDtos.ForecastEvent event) {
        return switch (event.source()) {
            case CARD_INVOICE_PAYMENT -> true;
            case ACTUAL_TRANSACTION -> !event.unassigned();
            case RECURRING_ACCOUNT_OCCURRENCE, CARD_INVOICE, PROJECTED_RECURRING_CARD_PURCHASE ->
                    false;
        };
    }

    /** "a", "a e b", "a, b e c". */
    private static String enumerate(List<String> items) {
        int last = items.size() - 1;
        return last == 0
                ? items.get(0)
                : String.join(", ", items.subList(0, last)) + " e " + items.get(last);
    }
}
