package com.finora.api.common.format;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.LocalDate;
import java.time.YearMonth;
import org.junit.jupiter.api.Test;

class PtBrFormatTest {

    @Test
    void monthIsSpelledOutInLowercasePortuguese() {
        assertThat(PtBrFormat.month(YearMonth.of(2026, 9))).isEqualTo("setembro de 2026");
        assertThat(PtBrFormat.month(YearMonth.of(2026, 3))).isEqualTo("março de 2026");
        assertThat(PtBrFormat.month(YearMonth.of(2027, 1))).isEqualTo("janeiro de 2027");
        assertThat(PtBrFormat.month(YearMonth.of(2026, 12))).isEqualTo("dezembro de 2026");
    }

    @Test
    void dateIsDayMonthYearWithLeadingZeros() {
        assertThat(PtBrFormat.date(LocalDate.of(2026, 9, 5))).isEqualTo("05/09/2026");
        assertThat(PtBrFormat.date(LocalDate.of(2027, 12, 31))).isEqualTo("31/12/2027");
    }
}
