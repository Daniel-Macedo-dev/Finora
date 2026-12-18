package com.finora.api.insight;

import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;

import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.YearMonth;
import java.time.ZoneOffset;
import org.junit.jupiter.api.Test;

/**
 * The insights' notion of "today" is the injected business clock, never the
 * calendar: a fixed clock decides both the default month and the date every
 * snapshot is converted on.
 */
class InsightControllerClockTest {

    private static final Clock FIXED =
            Clock.fixed(Instant.parse("2026-03-31T23:30:00Z"), ZoneOffset.UTC);

    @Test
    void todayAndTheDefaultMonthComeFromTheInjectedClock() {
        InsightService service = mock(InsightService.class);
        InsightController controller = new InsightController(service, FIXED);

        controller.get(null);

        verify(service).generate(YearMonth.of(2026, 3), LocalDate.of(2026, 3, 31));
    }

    @Test
    void anExplicitMonthStillUsesTheClockForToday() {
        InsightService service = mock(InsightService.class);
        InsightController controller = new InsightController(service, FIXED);

        controller.get(YearMonth.of(2025, 11));

        verify(service).generate(YearMonth.of(2025, 11), LocalDate.of(2026, 3, 31));
    }
}
