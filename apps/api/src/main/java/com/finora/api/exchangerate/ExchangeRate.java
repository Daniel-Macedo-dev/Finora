package com.finora.api.exchangerate;

import com.finora.api.common.money.CurrencyCode;
import com.finora.api.common.persistence.AuditableEntity;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import jakarta.persistence.Version;
import java.math.BigDecimal;
import java.time.LocalDate;

/**
 * One quotation an owner recorded: 1 {@code fromCurrency} was worth {@code rate}
 * {@code toCurrency} on {@code rateDate}.
 *
 * <p>The pair and the date are the identity of a quotation (the database keeps
 * at most one per owner, pair and date), so only the rate and its source are
 * ever changed after creation. The ledger is a read layer for conversion: it
 * never rewrites an amount stored in a financial table.
 *
 * <p>The owner is a plain {@code userId}, exactly as in {@code Budget} and
 * {@code Account}, and always comes from the authenticated user, never from a
 * request body.
 */
@Entity
@Table(name = "exchange_rates")
public class ExchangeRate extends AuditableEntity {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(name = "user_id", nullable = false, updatable = false)
    private Long userId;

    @Enumerated(EnumType.STRING)
    @Column(name = "from_currency", nullable = false, length = 3, updatable = false)
    private CurrencyCode fromCurrency;

    @Enumerated(EnumType.STRING)
    @Column(name = "to_currency", nullable = false, length = 3, updatable = false)
    private CurrencyCode toCurrency;

    @Column(name = "rate_date", nullable = false, updatable = false)
    private LocalDate rateDate;

    /** {@code NUMERIC(20,10)}: ten decimals, for display and exact conversion only. */
    @Column(nullable = false, precision = 20, scale = 10)
    private BigDecimal rate;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false, length = 16)
    private RateSource source;

    /** Optimistic concurrency token: a stale version is a conflict, not a silent overwrite. */
    @Version
    private long version;

    protected ExchangeRate() {
    }

    public ExchangeRate(Long userId, CurrencyCode fromCurrency, CurrencyCode toCurrency,
            LocalDate rateDate, BigDecimal rate, RateSource source) {
        this.userId = userId;
        this.fromCurrency = fromCurrency;
        this.toCurrency = toCurrency;
        this.rateDate = rateDate;
        this.rate = rate;
        this.source = source;
    }

    public Long getId() {
        return id;
    }

    public Long getUserId() {
        return userId;
    }

    public CurrencyCode getFromCurrency() {
        return fromCurrency;
    }

    public CurrencyCode getToCurrency() {
        return toCurrency;
    }

    public LocalDate getRateDate() {
        return rateDate;
    }

    public BigDecimal getRate() {
        return rate;
    }

    public void setRate(BigDecimal rate) {
        this.rate = rate;
    }

    public RateSource getSource() {
        return source;
    }

    public void setSource(RateSource source) {
        this.source = source;
    }

    public long getVersion() {
        return version;
    }
}
