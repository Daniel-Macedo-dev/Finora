package com.finora.api.exchangerate;

/**
 * How old a quotation may be before the product says so (design P-05).
 *
 * <p>Age is {@code asOf - rateDate} in days (for a cross rate, the age of its
 * oldest leg). The conversion itself always uses the newest quotation on or
 * before the date; these two thresholds only decide what is <em>said</em> about
 * it. They are the maintainer's recommended defaults and the only place to change
 * if the answer to P-05 differs.
 */
public final class RatePolicy {

    /** Older than this many days: the rate is flagged {@code stale} and the screen warns. */
    public static final int STALE_WARN_DAYS = 7;

    /**
     * Older than this many days: {@code actionableBlocked}. The converted value
     * stays visible, but a verdict built on it (buy, budget status, aggregate
     * insight) is withheld.
     */
    public static final int STALE_WITHHOLD_DAYS = 30;

    private RatePolicy() {
    }

    public static boolean isStale(int ageDays) {
        return ageDays > STALE_WARN_DAYS;
    }

    public static boolean isActionableBlocked(int ageDays) {
        return ageDays > STALE_WITHHOLD_DAYS;
    }
}
