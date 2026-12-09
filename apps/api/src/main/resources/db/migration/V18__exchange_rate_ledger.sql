-- Exchange-rate ledger.
--
-- One row is one quotation an owner recorded: 1 unit of from_currency was worth
-- `rate` units of to_currency on rate_date. The ledger is a read layer for
-- conversion; it never rewrites an amount stored in a financial table, which
-- stay in their original currency.
--
-- This migration only creates an empty table. No existing row is read or
-- changed, and nothing is back-filled: a rate nobody typed is a rate that does
-- not exist.
--
-- Currency columns repeat the closed catalogue (CurrencyCode) as a CHECK, the
-- same way V15 does for every monetary root.
--
-- "rate_date <= today" is deliberately NOT a CHECK: it would use the database
-- clock and time zone, while the application decides "today" with its injected
-- Clock. The service enforces it.

CREATE TABLE exchange_rates (
    id            BIGSERIAL      PRIMARY KEY,
    user_id       BIGINT         NOT NULL,
    from_currency VARCHAR(3)     NOT NULL,
    to_currency   VARCHAR(3)     NOT NULL,
    rate_date     DATE           NOT NULL,
    rate          NUMERIC(20,10) NOT NULL,
    source        VARCHAR(16)    NOT NULL,
    created_at    TIMESTAMPTZ    NOT NULL,
    updated_at    TIMESTAMPTZ    NOT NULL,
    -- Optimistic concurrency token: a PUT with a stale version is a conflict.
    version       BIGINT         NOT NULL DEFAULT 0,

    CONSTRAINT fk_exchange_rates_user FOREIGN KEY (user_id) REFERENCES users (id),
    CONSTRAINT ck_exchange_rates_from_currency
        CHECK (from_currency IN ('BRL','USD','EUR','GBP','CAD','AUD','CHF','JPY')),
    CONSTRAINT ck_exchange_rates_to_currency
        CHECK (to_currency IN ('BRL','USD','EUR','GBP','CAD','AUD','CHF','JPY')),
    CONSTRAINT ck_exchange_rates_rate_positive CHECK (rate > 0),
    CONSTRAINT ck_exchange_rates_source CHECK (source IN ('MANUAL','CSV_IMPORT')),
    CONSTRAINT ck_exchange_rates_distinct_currencies CHECK (from_currency <> to_currency)
);

-- The only index besides the primary key, on purpose. It enforces "at most one
-- quotation per owner, pair and date" and also answers "the latest rate_date
-- <= D for this pair" (the converter's question) with a single descending
-- range scan. A second, equivalent index would only double the write cost of a
-- 20,000-row import.
CREATE UNIQUE INDEX uq_exchange_rates_user_pair_date
    ON exchange_rates (user_id, from_currency, to_currency, rate_date DESC);
