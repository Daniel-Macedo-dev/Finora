package com.finora.api.notification;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.finora.api.AbstractIntegrationTest;
import com.finora.api.category.CategoryType;
import com.finora.api.common.MutableClock;
import com.finora.api.common.money.CurrencyCode;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.time.temporal.ChronoUnit;
import java.util.Map;
import java.util.function.Function;
import java.util.stream.Collectors;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Primary;
import org.springframework.data.domain.Pageable;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/**
 * A balance that is already negative projects "negative today" again every day.
 * Through the real synchronization, that rolling date must not undo what the
 * owner did with the notice. Time moves only through the injected clock.
 */
@Transactional(propagation = Propagation.NOT_SUPPORTED)
class NotificationCashRiskRolloverTest extends AbstractIntegrationTest {

    private static final DateTimeFormatter PT_BR = DateTimeFormatter.ofPattern("dd/MM/yyyy");

    @TestConfiguration
    static class ClockConfig {
        @Bean
        @Primary
        MutableClock cashRiskTestClock() {
            return new MutableClock(Instant.parse("2026-12-10T12:00:00Z"));
        }
    }

    private enum Action { READ, DISMISS, SNOOZE }

    @Autowired private MutableClock clock;
    @Autowired private NotificationSynchronizationService synchronization;
    @Autowired private NotificationRepository notifications;
    @Autowired private NotificationService notificationService;

    @ParameterizedTest
    @EnumSource(Action.class)
    void theNoticeStaysAsTheOwnerLeftItWhenTheNextDaySyncRollsItsDate(Action action)
            throws Exception {
        TestUser user = registerUser();
        negativeAccount(user, "BRL", "100.00");
        synchronization.synchronize(user.id());
        act(user, onlyRisk(user), action);
        Notification before = onlyRisk(user);

        advanceDays(1);
        var result = synchronization.synchronize(user.id());

        assertThat(result.updated()).isEqualTo(1);
        assertThat(result.escalated()).isZero();
        assertKept(onlyRisk(user), before, action);
    }

    @Test
    void theNoticeStaysReadAfterTheAppStayedClosedForThreeDays() throws Exception {
        TestUser user = registerUser();
        negativeAccount(user, "BRL", "100.00");
        synchronization.synchronize(user.id());
        act(user, onlyRisk(user), Action.READ);
        Notification before = onlyRisk(user);

        advanceDays(3);
        var result = synchronization.synchronize(user.id());

        assertThat(result.updated()).isEqualTo(1);
        assertThat(result.escalated()).isZero();
        assertKept(onlyRisk(user), before, Action.READ);
    }

    @Test
    void theRollingBrlRiskNeverTouchesTheJpyOne() throws Exception {
        TestUser user = registerUser();
        negativeAccount(user, "BRL", "100.00");
        negativeAccount(user, "JPY", "5000");
        synchronization.synchronize(user.id());
        act(user, risks(user).get(CurrencyCode.BRL), Action.READ);

        advanceDays(1);
        synchronization.synchronize(user.id());

        Notification brl = risks(user).get(CurrencyCode.BRL);
        Notification jpy = risks(user).get(CurrencyCode.JPY);
        assertThat(brl.getRevision()).isEqualTo(1);
        assertThat(brl.isUnread()).isFalse();
        assertThat(brl.getAmount()).isEqualByComparingTo("-100.00");
        assertThat(jpy.getRevision()).isEqualTo(1);
        assertThat(jpy.isUnread()).isTrue();
        assertThat(jpy.getAmount()).isEqualByComparingTo("-5000");
    }

    private void assertKept(Notification after, Notification before, Action action) {
        LocalDate today = LocalDate.now(clock);
        assertThat(after.getId()).isEqualTo(before.getId());
        assertThat(after.getRevision()).isEqualTo(1);
        assertThat(after.getEventDate()).isEqualTo(today);
        assertThat(after.getTitle())
                .isEqualTo("Saldo projetado fica negativo em " + PT_BR.format(today));
        switch (action) {
            case READ -> assertThat(after.isUnread()).isFalse();
            case DISMISS -> assertThat(after.isDismissed()).isTrue();
            case SNOOZE -> {
                assertThat(after.isSnoozed(clock.instant())).isTrue();
                assertThat(after.getSnoozedUntil()).isEqualTo(before.getSnoozedUntil());
            }
        }
    }

    /** Through the service: the HTTP layer judges a snooze instant against wall time. */
    private void act(TestUser user, Notification notification, Action action) {
        actAs(user);
        switch (action) {
            case READ -> notificationService.read(notification.getId());
            case DISMISS -> notificationService.dismiss(notification.getId());
            case SNOOZE -> notificationService.snooze(notification.getId(),
                    clock.instant().plus(3, ChronoUnit.DAYS));
        }
    }

    /** An empty account overspent today: its projected balance is negative from now on. */
    private void negativeAccount(TestUser user, String currency, String overspent)
            throws Exception {
        MvcResult account = mockMvc.perform(post("/api/accounts")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name":"Conta %s","type":"CHECKING","openingBalance":0,
                                 "currency":"%s"}
                                """.formatted(currency, currency)))
                .andExpect(status().isCreated()).andReturn();
        long accountId = objectMapper.readTree(account.getResponse()
                .getContentAsString(StandardCharsets.UTF_8)).get("id").asLong();
        mockMvc.perform(post("/api/transactions").cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"type":"EXPENSE","amount":%s,"description":"Despesa",
                                 "date":"%s","categoryId":%d,"accountId":%d}
                                """.formatted(overspent, LocalDate.now(clock),
                                categoryId(user, "Assinaturas", CategoryType.EXPENSE),
                                accountId)))
                .andExpect(status().isCreated());
    }

    private Notification onlyRisk(TestUser user) {
        var rows = notifications.findAllByUserId(user.id(), Pageable.unpaged()).getContent();
        assertThat(rows).hasSize(1);
        return rows.getFirst();
    }

    private Map<CurrencyCode, Notification> risks(TestUser user) {
        return notifications.findAllByUserId(user.id(), Pageable.unpaged()).getContent().stream()
                .collect(Collectors.toMap(Notification::getCurrency, Function.identity()));
    }

    private void advanceDays(long days) {
        clock.advance(Duration.ofDays(days));
    }
}
