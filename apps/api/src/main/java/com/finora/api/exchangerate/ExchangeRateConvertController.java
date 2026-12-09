package com.finora.api.exchangerate;

import com.finora.api.common.error.BusinessRuleException;
import com.finora.api.common.money.AppliedRate;
import com.finora.api.common.money.CurrencyCode;
import com.finora.api.common.money.MissingRate;
import com.finora.api.common.money.MoneyRules;
import com.finora.api.exchangerate.ConversionResult.Converted;
import com.finora.api.exchangerate.ConversionResult.RateMissing;
import com.finora.api.identity.CurrentUserProvider;
import com.finora.api.settings.SettingsService;
import java.math.BigDecimal;
import java.time.Clock;
import java.time.LocalDate;
import java.util.Set;
import org.springframework.format.annotation.DateTimeFormat;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * {@code GET /api/exchange-rates/convert?from&to&amount&date}: converts one
 * amount with the authenticated owner's own quotations.
 *
 * <p>The owner always comes from {@link CurrentUserProvider}. A missing
 * quotation is a 200 with {@code availability = RATE_MISSING}, because it is
 * product data and not a client error; it never carries a value. Nothing is
 * written: a converted figure is a read-time answer, never stored.
 */
@RestController
@RequestMapping("/api/exchange-rates/convert")
public class ExchangeRateConvertController {

    /** Largest amount accepted: the money columns are {@code NUMERIC(14,2)}. */
    static final BigDecimal MAX_AMOUNT = new BigDecimal("999999999999.99");

    /** Whether a quotation answered the request. Mirrors the purchase-analysis availability. */
    public enum Availability {
        AVAILABLE,
        RATE_MISSING
    }

    /**
     * The answer. {@code AVAILABLE} carries {@code convertedAmount} (in
     * {@code to}'s own fraction digits) and the {@code appliedRate} with its date;
     * {@code RATE_MISSING} carries neither and names the pair in {@code missing}.
     */
    public record ConvertResponse(
            Availability availability,
            CurrencyCode from,
            CurrencyCode to,
            BigDecimal amount,
            LocalDate date,
            BigDecimal convertedAmount,
            AppliedRate appliedRate,
            MissingRate missing) {

        public ConvertResponse {
            boolean available = availability == Availability.AVAILABLE;
            if (available != (convertedAmount != null && appliedRate != null && missing == null)) {
                throw new IllegalArgumentException(
                        "AVAILABLE carries a value and a rate; RATE_MISSING carries neither");
            }
        }

        static ConvertResponse available(CurrencyCode from, CurrencyCode to, BigDecimal amount,
                LocalDate date, Converted converted) {
            return new ConvertResponse(Availability.AVAILABLE, from, to, amount, date,
                    converted.amount(), converted.rate(), null);
        }

        static ConvertResponse rateMissing(CurrencyCode from, CurrencyCode to, BigDecimal amount,
                LocalDate date, RateMissing missing) {
            return new ConvertResponse(Availability.RATE_MISSING, from, to, amount, date, null,
                    null, MissingRate.on(missing.from(), missing.to(), missing.asOf()));
        }
    }

    private final CurrentUserProvider currentUser;
    private final SettingsService settings;
    private final RateBookLoader loader;
    private final CurrencyConverter converter;
    private final Clock clock;

    public ExchangeRateConvertController(CurrentUserProvider currentUser,
            SettingsService settings, RateBookLoader loader, CurrencyConverter converter,
            Clock clock) {
        this.currentUser = currentUser;
        this.settings = settings;
        this.loader = loader;
        this.converter = converter;
        this.clock = clock;
    }

    @GetMapping
    public ConvertResponse convert(
            @RequestParam String from,
            @RequestParam String to,
            @RequestParam BigDecimal amount,
            @RequestParam(required = false)
            @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate date) {
        CurrencyCode fromCurrency = CurrencyCode.parse(from);
        CurrencyCode toCurrency = CurrencyCode.parse(to);
        if (fromCurrency == toCurrency) {
            throw new BusinessRuleException("EXCHANGE_RATE_SAME_CURRENCY",
                    "Origem e destino são a mesma moeda: não há o que converter.");
        }
        LocalDate today = LocalDate.now(clock);
        LocalDate asOf = date != null ? date : today;
        if (asOf.isAfter(today)) {
            throw new BusinessRuleException("EXCHANGE_RATE_FUTURE_DATE",
                    "A data da conversão não pode ser posterior a hoje.");
        }
        ExchangeRateDates.requireNotTooOld(asOf);
        if (amount.signum() <= 0 || amount.compareTo(MAX_AMOUNT) > 0) {
            throw new BusinessRuleException("EXCHANGE_RATE_AMOUNT_INVALID",
                    "O valor deve ser maior que zero e no máximo 999999999999,99.");
        }
        MoneyRules.validateScale(amount, fromCurrency);

        Long userId = currentUser.currentUserId();
        CurrencyCode base = settings.forUser(userId).getBaseCurrency();
        RateBook book = loader.loadAsOf(userId, base, Set.of(fromCurrency, toCurrency), asOf);

        return switch (converter.convert(book, amount, fromCurrency, toCurrency, asOf)) {
            case Converted converted ->
                    ConvertResponse.available(fromCurrency, toCurrency, amount, asOf, converted);
            case RateMissing missing ->
                    ConvertResponse.rateMissing(fromCurrency, toCurrency, amount, asOf, missing);
        };
    }
}
