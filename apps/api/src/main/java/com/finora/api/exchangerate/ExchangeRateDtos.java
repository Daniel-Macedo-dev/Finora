package com.finora.api.exchangerate;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.Instant;
import java.time.LocalDate;
import java.time.temporal.ChronoUnit;
import java.util.List;

/**
 * Request and response shapes of {@code /api/exchange-rates}.
 *
 * <p>The rate travels as a decimal string in responses: a JSON number is a
 * double in JavaScript and would lose precision on ten decimals. Requests
 * accept a JSON number or a string.
 */
public final class ExchangeRateDtos {

    private ExchangeRateDtos() {
    }

    /**
     * Every rate leaves the API with exactly ten decimals, whatever scale the
     * entity in memory happens to carry (a freshly saved one keeps the scale it
     * was built with; a loaded one has the column's ten).
     */
    static String formatRate(BigDecimal rate) {
        return rate.setScale(ExchangeRateService.RATE_SCALE, RoundingMode.HALF_UP).toPlainString();
    }

    /**
     * @param from currency code; validated against the catalogue by the
     *     service (422 {@code CURRENCY_UNSUPPORTED}), not here
     * @param rate validated by the service (422 {@code EXCHANGE_RATE_INVALID})
     */
    public record ExchangeRateRequest(
            @NotBlank(message = "Informe a moeda de origem.")
            String from,

            @NotBlank(message = "Informe a moeda de destino.")
            String to,

            @NotNull(message = "Informe a data da cotação.")
            LocalDate rateDate,

            @NotNull(message = "Informe a taxa.")
            BigDecimal rate) {
    }

    /** Only the rate changes; the pair and the date are the identity. */
    public record ExchangeRateUpdateRequest(
            @NotNull(message = "Informe a taxa.")
            BigDecimal rate,

            @NotNull(message = "Informe a versão da cotação.")
            Long version) {
    }

    /** What an import does with a row whose {@code (from, to, date)} is already in the ledger. */
    public enum OnDuplicate {
        /** Keep the stored rate. */
        SKIP,
        /** Replace the stored rate with the file's. */
        OVERWRITE
    }

    /** Why a row is reported as a duplicate. */
    public enum DuplicateReason {
        /** An earlier line of the same file has the same {@code (from, to, date)}. */
        DUPLICATE_IN_FILE,
        /** The owner's ledger already has the {@code (from, to, date)}. */
        DUPLICATE_IN_DATABASE
    }

    /** A row that would be written. */
    public record ImportRowResponse(int line, String from, String to, LocalDate rateDate,
                                    String rate) {
    }

    /**
     * A row that cannot be used. {@code code} is a stable code; {@code message}
     * never contains any piece of the cell content.
     */
    public record ImportInvalidRow(int line, String code, String message) {
    }

    /**
     * A repeated identity.
     *
     * @param existingRate the stored rate, only for {@code DUPLICATE_IN_DATABASE}
     */
    public record ImportDuplicateRow(int line, String from, String to, LocalDate rateDate,
                                     String rate, DuplicateReason reason, String existingRate) {
    }

    /**
     * What an import would do, without writing. {@code totalRows} counts the
     * data rows read (not the header, not blank lines).
     */
    public record ImportPreviewResponse(String format, int totalRows,
                                        List<ImportRowResponse> valid,
                                        List<ImportInvalidRow> invalid,
                                        List<ImportDuplicateRow> duplicates) {
    }

    /**
     * What an import did. {@code skipped} and {@code overwritten} count rows
     * that collided with the database; {@code duplicatesInFile} counts the
     * later lines of a repeated identity inside the file, which never reach it.
     */
    public record ImportResultResponse(String format, int totalRows, int created,
                                       int overwritten, int skipped, int duplicatesInFile,
                                       int invalid) {
    }

    /**
     * @param rate plain decimal string with ten decimals
     * @param version optimistic version; an update must send the one it saw
     * @param ageDays days from {@code rateDate} to today by the application
     *     clock, never below 0 for a row dated after today
     * @param freshness {@code FRESH}, {@code STALE} or {@code WITHHELD}, as
     *     {@link RatePolicy} classifies {@code ageDays}
     */
    public record ExchangeRateResponse(
            Long id,
            String from,
            String to,
            LocalDate rateDate,
            String rate,
            RateSource source,
            long version,
            int ageDays,
            String freshness,
            Instant createdAt,
            Instant updatedAt) {

        /**
         * @param entity the stored quotation
         * @param today the current date by the injected business clock
         */
        static ExchangeRateResponse of(ExchangeRate entity, LocalDate today) {
            int ageDays = (int) Math.max(0, ChronoUnit.DAYS.between(entity.getRateDate(), today));
            String freshness = RatePolicy.isActionableBlocked(ageDays) ? "WITHHELD"
                    : RatePolicy.isStale(ageDays) ? "STALE" : "FRESH";
            return new ExchangeRateResponse(
                    entity.getId(),
                    entity.getFromCurrency().name(),
                    entity.getToCurrency().name(),
                    entity.getRateDate(),
                    formatRate(entity.getRate()),
                    entity.getSource(),
                    entity.getVersion(),
                    ageDays,
                    freshness,
                    entity.getCreatedAt(),
                    entity.getUpdatedAt());
        }
    }
}
