package com.finora.api.dataexport;

import java.util.Arrays;
import java.util.List;
import java.util.Optional;

/**
 * The six sets of the owner's data that have a CSV of their own. This enum is
 * the single list of what {@code POST /api/exports/{dataset}.csv} accepts and
 * what {@code all.json} carries under the same names (design P-03): widening
 * the export to another set starts here.
 */
public enum ExportDataset {

    TRANSACTIONS("transactions", "transactions"),
    ACCOUNTS("accounts", "accounts"),
    CATEGORIES("categories", "categories"),
    CREDIT_CARDS("credit-cards", "creditCards"),
    GOALS("goals", "goals"),
    WISHLIST("wishlist", "wishlist");

    private final String slug;
    private final String jsonKey;

    ExportDataset(String slug, String jsonKey) {
        this.slug = slug;
        this.jsonKey = jsonKey;
    }

    /** The name in the URL: {@code /api/exports/<slug>.csv}. */
    public String slug() {
        return slug;
    }

    /** The key of the set's array inside {@code all.json}. */
    public String jsonKey() {
        return jsonKey;
    }

    public static Optional<ExportDataset> fromSlug(String slug) {
        return Arrays.stream(values()).filter(d -> d.slug.equals(slug)).findFirst();
    }

    /** The {@code all.json} keys of the six sets, in export order. */
    public static List<String> jsonKeys() {
        return Arrays.stream(values()).map(ExportDataset::jsonKey).toList();
    }
}
