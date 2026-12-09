package com.finora.api.exchangerate;

import static org.assertj.core.api.Assertions.assertThat;

import com.finora.api.common.money.AppliedRate;
import com.finora.api.common.money.AppliedRate.Direction;
import com.finora.api.common.money.AppliedRate.Source;
import com.finora.api.common.money.CurrencyCode;
import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

class AppliedRatesTest {

    private static final LocalDate QUOTED = LocalDate.of(2026, 11, 3);

    private static AppliedRate rate(CurrencyCode from, LocalDate rateDate, int ageDays) {
        return new AppliedRate(from, CurrencyCode.BRL, Direction.DIRECT,
                new BigDecimal("0.0350000000"), rateDate, ageDays, false, false, Source.MANUAL);
    }

    @Test
    void keepOldestKeepsTheGreatestAgeWhateverTheInsertionOrder() {
        AppliedRate fresh = rate(CurrencyCode.JPY, QUOTED, 1);
        AppliedRate old = rate(CurrencyCode.JPY, QUOTED, 6);

        Map<AppliedRates.RateKey, AppliedRate> freshFirst = new LinkedHashMap<>();
        AppliedRates.keepOldest(freshFirst, fresh);
        AppliedRates.keepOldest(freshFirst, old);

        Map<AppliedRates.RateKey, AppliedRate> oldFirst = new LinkedHashMap<>();
        AppliedRates.keepOldest(oldFirst, old);
        AppliedRates.keepOldest(oldFirst, fresh);

        assertThat(freshFirst.values()).containsExactly(old);
        assertThat(oldFirst.values()).containsExactly(old);
    }

    @Test
    void keepOldestKeepsTheAlreadyKeptOneOnATie() {
        AppliedRate first = rate(CurrencyCode.JPY, QUOTED, 4);
        AppliedRate second = new AppliedRate(CurrencyCode.JPY, CurrencyCode.BRL, Direction.DIRECT,
                new BigDecimal("0.0350000000"), QUOTED, 4, true, false, Source.CSV_IMPORT);

        Map<AppliedRates.RateKey, AppliedRate> applied = new LinkedHashMap<>();
        AppliedRates.keepOldest(applied, first);
        AppliedRates.keepOldest(applied, second);

        assertThat(applied.values()).hasSize(1);
        assertThat(applied.values().iterator().next()).isSameAs(first);
    }

    @Test
    void keepOldestKeepsDifferentRateDatesAndPairsSeparate() {
        AppliedRate monday = rate(CurrencyCode.JPY, QUOTED, 2);
        AppliedRate tuesday = rate(CurrencyCode.JPY, QUOTED.plusDays(1), 1);
        AppliedRate dollar = rate(CurrencyCode.USD, QUOTED, 2);

        Map<AppliedRates.RateKey, AppliedRate> applied = new LinkedHashMap<>();
        AppliedRates.keepOldest(applied, monday);
        AppliedRates.keepOldest(applied, tuesday);
        AppliedRates.keepOldest(applied, dollar);

        assertThat(applied.values()).containsExactly(monday, tuesday, dollar);
    }

    @Test
    void keepOldestIgnoresANullRate() {
        Map<AppliedRates.RateKey, AppliedRate> applied = new LinkedHashMap<>();

        AppliedRates.keepOldest(applied, null);

        assertThat(applied).isEmpty();
    }

    @Test
    void rateKeyIsTheQuotationIdentityWhateverTheDayItWasReadOn() {
        assertThat(AppliedRates.RateKey.of(rate(CurrencyCode.JPY, QUOTED, 1)))
                .isEqualTo(AppliedRates.RateKey.of(rate(CurrencyCode.JPY, QUOTED, 9)))
                .isEqualTo(new AppliedRates.RateKey(CurrencyCode.JPY, CurrencyCode.BRL, QUOTED));
    }

    @Test
    void mergeUnionsTheListsWithTheSameRuleAndKeepsFirstSeenOrder() {
        AppliedRate yenFresh = rate(CurrencyCode.JPY, QUOTED, 1);
        AppliedRate yenOld = rate(CurrencyCode.JPY, QUOTED, 8);
        AppliedRate dollar = rate(CurrencyCode.USD, QUOTED, 2);
        AppliedRate yenOtherDay = rate(CurrencyCode.JPY, QUOTED.plusDays(2), 1);

        List<AppliedRate> merged = AppliedRates.merge(List.of(
                List.of(yenFresh, dollar),
                List.of(yenOld, yenOtherDay)));

        assertThat(merged).containsExactly(yenOld, dollar, yenOtherDay);
    }

    @Test
    void mergeOfNothingIsEmpty() {
        assertThat(AppliedRates.merge(List.of())).isEmpty();
        assertThat(AppliedRates.merge(List.of(List.of(), List.of()))).isEmpty();
    }
}
