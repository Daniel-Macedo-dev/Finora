package com.finora.api.goal;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.finora.api.goal.GoalDtos.GoalResponse;
import com.finora.api.identity.CurrentUserProvider;
import com.finora.api.settings.SettingsService;
import java.math.BigDecimal;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.List;
import org.junit.jupiter.api.Test;

/**
 * A goal's suggested monthly contribution counts the months until the target
 * from the injected business clock, not from the calendar of the machine.
 */
class GoalServiceClockTest {

    private static final Long USER = 7L;
    private static final LocalDate TARGET = LocalDate.of(2026, 6, 15);

    private static Clock at(String instant) {
        return Clock.fixed(Instant.parse(instant), ZoneOffset.UTC);
    }

    private static GoalService serviceAt(Clock clock) {
        GoalRepository repository = mock(GoalRepository.class);
        Goal goal = new Goal(USER, "Viagem", new BigDecimal("1000.00"), new BigDecimal("0.00"),
                TARGET);
        when(repository.findAllByUserIdOrderByArchivedAscNameAsc(USER)).thenReturn(List.of(goal));
        return new GoalService(repository, mock(CurrentUserProvider.class),
                mock(SettingsService.class), clock);
    }

    @Test
    void theContributionFollowsTheMonthOfTheClock() {
        // March to June: three monthly installments of a thousand.
        List<GoalResponse> inMarch = serviceAt(at("2026-03-31T23:30:00Z")).listForUser(USER);

        assertThat(inMarch).singleElement().satisfies(goal ->
                assertThat(goal.suggestedMonthlyContribution())
                        .isEqualByComparingTo(new BigDecimal("333.33")));
    }

    @Test
    void oneMinutePastMidnightMovesTheCountToTheNextMonth() {
        // April to June: two installments. The same code on the system date
        // would give another answer, which is the regression this guards.
        List<GoalResponse> inApril = serviceAt(at("2026-04-01T00:30:00Z")).listForUser(USER);

        assertThat(inApril).singleElement().satisfies(goal ->
                assertThat(goal.suggestedMonthlyContribution())
                        .isEqualByComparingTo(new BigDecimal("500.00")));
    }

    @Test
    void aClockPastTheTargetMonthYieldsNoSuggestion() {
        List<GoalResponse> inJuly = serviceAt(at("2026-07-01T12:00:00Z")).listForUser(USER);

        assertThat(inJuly).singleElement().satisfies(goal ->
                assertThat(goal.suggestedMonthlyContribution()).isNull());
    }
}
