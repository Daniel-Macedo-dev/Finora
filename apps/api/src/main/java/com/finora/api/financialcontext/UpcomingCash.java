package com.finora.api.financialcontext;

import com.finora.api.common.money.AppliedRate;
import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.List;

/**
 * What the owner already recorded on accounts for the coming days, card invoice
 * payments included, read in the base currency. Bills and card invoices still
 * only expected are not here.
 *
 * @param days the days with something recorded, oldest first; meaningful only
 *     when {@code missingCurrencies} is empty
 * @param appliedRates the quotations behind the converted amounts
 * @param missingCurrencies the currencies recorded that have no quotation, in
 *     catalogue order
 */
public record UpcomingCash(
        List<Day> days,
        List<AppliedRate> appliedRates,
        List<String> missingCurrencies) {

    /** One day's money out and in, in the base currency. */
    public record Day(LocalDate date, BigDecimal expense, BigDecimal income) {
    }

    /**
     * The least cash of the walk, and the first day it is reached; the date is
     * null when the cash never goes below where it started.
     */
    public record LowestPoint(BigDecimal amount, LocalDate date) {
    }

    /**
     * Walks the days in order from today's cash. Within a day the expenses are
     * paid before the income arrives, since nothing says which came first.
     */
    public LowestPoint lowestFrom(BigDecimal cash) {
        BigDecimal running = cash;
        LowestPoint lowest = new LowestPoint(cash, null);
        for (Day day : days) {
            running = running.subtract(day.expense());
            if (running.compareTo(lowest.amount()) < 0) {
                lowest = new LowestPoint(running, day.date());
            }
            running = running.add(day.income());
        }
        return lowest;
    }
}
