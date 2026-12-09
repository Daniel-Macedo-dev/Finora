package com.finora.api.dataexport;

import java.util.ArrayList;
import java.util.List;

/**
 * The export's pending-decision defaults, each in one place (design section 8).
 *
 * <ul>
 *   <li><b>P-03, coverage.</b> {@link ExportDataset} lists the six CSV sets;
 *       {@link #EXTRA_JSON_SETS} adds the two that only {@code all.json} carries;
 *       {@link #NOT_COVERED_SETS} states what the file leaves out, and
 *       {@code all.json} publishes both lists under {@link #SCHEMA_VERSION}, so
 *       a partial export never passes for a complete one. Taking the full
 *       ledger (FX-S14) moves names from the second list to the first and
 *       raises nothing else.</li>
 *   <li><b>P-04, method and re-authentication.</b> The export is a {@code POST}
 *       under the normal CSRF protection and asks for no new password: the one
 *       place that says so is the {@code @PostMapping} of
 *       {@code DataExportController}.</li>
 *   <li><b>P-05</b> (age of an exchange rate) belongs to the converting
 *       consumers, not to the export, which writes no converted value.</li>
 * </ul>
 */
public final class ExportPolicy {

    /** Version of the {@code all.json} layout. Bump it when a key changes meaning. */
    public static final int SCHEMA_VERSION = 1;

    /** Rows read from the database per keyset batch, and per {@code EntityManager.clear()}. */
    public static final int BATCH_SIZE = 500;

    public static final String EXCHANGE_RATES_KEY = "exchangeRates";
    public static final String SETTINGS_KEY = "settings";

    /** Sets that only {@code all.json} carries. */
    public static final List<String> EXTRA_JSON_SETS = List.of(EXCHANGE_RATES_KEY, SETTINGS_KEY);

    /** Owner data this version of the export does not carry (P-03; goal contributions are in {@code goals}). */
    public static final List<String> NOT_COVERED_SETS = List.of(
            "budgets",
            "commitments",
            "commitmentOccurrences",
            "categoryMappingRules",
            "creditCardPurchases",
            "creditCardInstallments",
            "creditCardInvoices",
            "creditCardPayments",
            "creditCardAdjustments",
            "legacyCreditConversions",
            "purchaseOptions",
            "wishlistPriceSnapshots",
            "notificationPreferences",
            "otherAppSettings");

    private ExportPolicy() {
    }

    /** What {@code all.json} declares as covered: the six sets, the rates and the settings. */
    public static List<String> coveredSets() {
        List<String> covered = new ArrayList<>(ExportDataset.jsonKeys());
        covered.addAll(EXTRA_JSON_SETS);
        return List.copyOf(covered);
    }
}
