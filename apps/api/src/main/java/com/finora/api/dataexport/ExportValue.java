package com.finora.api.dataexport;

import com.finora.api.common.csv.CsvWriter;
import com.finora.api.common.money.CurrencyCode;
import com.finora.api.common.money.MoneyRules;
import java.math.BigDecimal;
import java.time.LocalDate;
import tools.jackson.core.JsonGenerator;

/**
 * One cell, typed by what it is, so the CSV and the JSON of the same column
 * cannot disagree and the CSV writer is told whether a cell is text (formula
 * protected) or a number (never prefixed).
 *
 * <ul>
 *   <li>{@link Text}: CSV text cell, JSON string.</li>
 *   <li>{@link Whole}: ids and counters; CSV number, JSON number.</li>
 *   <li>{@link Money}: an amount with its currency's decimal places (JPY none,
 *       the rest two); CSV number, JSON number. Never a converted value.</li>
 *   <li>{@link Rate}: an exchange rate with all its stored decimals; CSV number,
 *       JSON <em>string</em> (the one decimal that is not a JSON number, D-17).</li>
 *   <li>{@link Flag}: CSV {@code true}/{@code false}, JSON boolean.</li>
 *   <li>{@link Day}: ISO-8601 date, CSV text, JSON string.</li>
 * </ul>
 * A {@code null} content is an empty CSV cell and a JSON {@code null}.
 */
sealed interface ExportValue {

    void toCsv(CsvWriter csv);

    void toJson(JsonGenerator json);

    static ExportValue text(String value) {
        return new Text(value);
    }

    static ExportValue whole(Long value) {
        return new Whole(value);
    }

    static ExportValue money(BigDecimal amount, CurrencyCode currency) {
        return new Money(amount, currency);
    }

    static ExportValue rate(BigDecimal value) {
        return new Rate(value);
    }

    static ExportValue flag(boolean value) {
        return new Flag(value);
    }

    static ExportValue day(LocalDate value) {
        return new Day(value);
    }

    record Text(String value) implements ExportValue {
        @Override
        public void toCsv(CsvWriter csv) {
            csv.text(value);
        }

        @Override
        public void toJson(JsonGenerator json) {
            if (value == null) {
                json.writeNull();
            } else {
                json.writeString(value);
            }
        }
    }

    record Whole(Long value) implements ExportValue {
        @Override
        public void toCsv(CsvWriter csv) {
            if (value == null) {
                csv.blank();
            } else {
                csv.number(value);
            }
        }

        @Override
        public void toJson(JsonGenerator json) {
            if (value == null) {
                json.writeNull();
            } else {
                json.writeNumber(value);
            }
        }
    }

    record Money(BigDecimal amount, CurrencyCode currency) implements ExportValue {

        /** The amount with exactly the decimal places of its currency. */
        private BigDecimal formatted() {
            return amount.setScale(currency.getFractionDigits(), MoneyRules.ROUNDING);
        }

        @Override
        public void toCsv(CsvWriter csv) {
            if (amount == null) {
                csv.blank();
            } else {
                csv.number(formatted());
            }
        }

        @Override
        public void toJson(JsonGenerator json) {
            if (amount == null) {
                json.writeNull();
            } else {
                json.writeNumber(formatted().toPlainString());
            }
        }
    }

    record Rate(BigDecimal value) implements ExportValue {
        @Override
        public void toCsv(CsvWriter csv) {
            csv.number(value);
        }

        @Override
        public void toJson(JsonGenerator json) {
            if (value == null) {
                json.writeNull();
            } else {
                json.writeString(value.toPlainString());
            }
        }
    }

    record Flag(boolean value) implements ExportValue {
        @Override
        public void toCsv(CsvWriter csv) {
            csv.text(Boolean.toString(value));
        }

        @Override
        public void toJson(JsonGenerator json) {
            json.writeBoolean(value);
        }
    }

    record Day(LocalDate value) implements ExportValue {
        @Override
        public void toCsv(CsvWriter csv) {
            csv.text(value == null ? null : value.toString());
        }

        @Override
        public void toJson(JsonGenerator json) {
            if (value == null) {
                json.writeNull();
            } else {
                json.writeString(value.toString());
            }
        }
    }
}
