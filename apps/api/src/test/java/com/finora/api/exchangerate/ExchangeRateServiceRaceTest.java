package com.finora.api.exchangerate;

import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.finora.api.common.error.BusinessRuleException;
import com.finora.api.exchangerate.ExchangeRateDtos.ExchangeRateRequest;
import com.finora.api.identity.CurrentUserProvider;
import java.math.BigDecimal;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import org.junit.jupiter.api.Test;
import org.springframework.dao.DataIntegrityViolationException;

/**
 * A concurrent insert of the same identity passes the existence check and
 * only meets the {@code UNIQUE} at flush. That cannot be provoked from a
 * single-threaded MockMvc test (the whole test shares one transaction), so
 * the service is driven with a repository that loses the race.
 */
class ExchangeRateServiceRaceTest {

    @Test
    void losingTheRaceOnTheUniqueConstraintIsADuplicateNotAnUnlabelledConflict() {
        ExchangeRateRepository rates = mock(ExchangeRateRepository.class);
        CurrentUserProvider user = mock(CurrentUserProvider.class);
        when(user.currentUserId()).thenReturn(1L);
        when(rates.existsByUserIdAndFromCurrencyAndToCurrencyAndRateDate(any(), any(), any(), any()))
                .thenReturn(false);
        when(rates.saveAndFlush(any()))
                .thenThrow(new DataIntegrityViolationException("uq_exchange_rates_user_pair_date"));
        Clock clock = Clock.fixed(Instant.parse("2026-12-08T12:00:00Z"), ZoneOffset.UTC);
        ExchangeRateService service = new ExchangeRateService(rates, user, clock,
                mock(ReferenceFileImporterRegistry.class), mock(ExchangeRateCsvImporter.class));

        assertThatThrownBy(() -> service.create(new ExchangeRateRequest(
                "USD", "BRL", LocalDate.of(2026, 12, 8), new BigDecimal("5.1"))))
                .isInstanceOfSatisfying(BusinessRuleException.class,
                        e -> org.assertj.core.api.Assertions.assertThat(e.getCode())
                                .isEqualTo("EXCHANGE_RATE_DUPLICATE"));
    }
}
