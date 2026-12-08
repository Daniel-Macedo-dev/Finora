package com.finora.api.exchangerate;

/** How a quotation reached the ledger. Mirrors the CHECK on {@code exchange_rates.source}. */
public enum RateSource {
    /** Typed by the owner. */
    MANUAL,
    /** Read from a CSV file the owner uploaded. */
    CSV_IMPORT
}
