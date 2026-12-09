package com.finora.api.dashboard;

import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;

import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.YearMonth;
import java.time.ZoneOffset;
import org.junit.jupiter.api.Test;

/**
 * The dashboard's notion of "today" is the injected business clock, never the
 * calendar: a fixed clock must decide both the default month and the date every
 * snapshot is converted on.
 */
class DashboardControllerClockTest {

    private static final Clock FIXED =
            Clock.fixed(Instant.parse("2026-03-31T23:30:00Z"), ZoneOffset.UTC);

    @Test
    void todayAndTheDefaultMonthComeFromTheInjectedClock() {
        DashboardService service = mock(DashboardService.class);
        DashboardController controller = new DashboardController(service, FIXED);

        controller.get(null);

        verify(service).build(YearMonth.of(2026, 3), LocalDate.of(2026, 3, 31));
    }

    @Test
    void anExplicitMonthStillUsesTheClockForToday() {
        DashboardService service = mock(DashboardService.class);
        DashboardController controller = new DashboardController(service, FIXED);

        controller.get(YearMonth.of(2025, 11));

        verify(service).build(YearMonth.of(2025, 11), LocalDate.of(2026, 3, 31));
    }
}
