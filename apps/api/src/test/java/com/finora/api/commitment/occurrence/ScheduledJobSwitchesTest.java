package com.finora.api.commitment.occurrence;

import com.finora.api.commitment.CommitmentRepository;
import com.finora.api.identity.UserRepository;
import com.finora.api.notification.NotificationScheduler;
import com.finora.api.notification.NotificationSynchronizationService;
import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.core.env.MutablePropertySources;
import org.springframework.core.env.StandardEnvironment;
import org.springframework.core.env.SystemEnvironmentPropertySource;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;

/**
 * The E2E stack turns both timed jobs off through environment variables, so
 * that only the tests start work there. A misspelled name would be ignored
 * silently: these tests tie the names in the workflow to the switches they flip.
 */
class ScheduledJobSwitchesTest {

    private static final String RECURRING_VARIABLE = "FINORA_RECURRING_AUTO_PROCESSING_ENABLED";
    private static final String NOTIFICATIONS_VARIABLE = "FINORA_NOTIFICATIONS_AUTO_SYNC_ENABLED";

    private final ApplicationContextRunner recurring = new ApplicationContextRunner()
            .withBean(CommitmentRepository.class, () -> mock(CommitmentRepository.class))
            .withBean(OccurrenceService.class, () -> mock(OccurrenceService.class))
            .withUserConfiguration(DueOccurrenceScheduler.class);

    private final ApplicationContextRunner notifications = new ApplicationContextRunner()
            .withBean(UserRepository.class, () -> mock(UserRepository.class))
            .withBean(NotificationSynchronizationService.class,
                    () -> mock(NotificationSynchronizationService.class))
            .withUserConfiguration(NotificationScheduler.class);

    @Test
    void recurringProcessingRunsWhenTheVariableIsAbsent() {
        withEnvironment(recurring, Map.of()).run(context ->
                assertThat(context).hasSingleBean(DueOccurrenceScheduler.class));
    }

    @Test
    void recurringProcessingIsOffWhenTheVariableIsFalse() {
        withEnvironment(recurring, Map.of(RECURRING_VARIABLE, "false")).run(context ->
                assertThat(context).hasNotFailed().doesNotHaveBean(DueOccurrenceScheduler.class));
    }

    @Test
    void notificationSyncRunsWhenTheVariableIsAbsent() {
        withEnvironment(notifications, Map.of()).run(context ->
                assertThat(context).hasSingleBean(NotificationScheduler.class));
    }

    @Test
    void notificationSyncIsOffWhenTheVariableIsFalse() {
        withEnvironment(notifications, Map.of(NOTIFICATIONS_VARIABLE, "false")).run(context ->
                assertThat(context).hasNotFailed().doesNotHaveBean(NotificationScheduler.class));
    }

    @Test
    void ciWorkflowTurnsBothJobsOff() throws IOException {
        assertThat(Files.readAllLines(Path.of("../../.github/workflows/ci.yml")))
                .extracting(String::strip)
                .filteredOn(line -> line.startsWith("FINORA_"))
                .contains(
                        RECURRING_VARIABLE + ": \"false\"",
                        NOTIFICATIONS_VARIABLE + ": \"false\"");
    }

    /** Replaces the machine's variables and system properties with exactly the given ones. */
    private static ApplicationContextRunner withEnvironment(ApplicationContextRunner runner,
                                                            Map<String, Object> variables) {
        return runner.withInitializer(context -> {
            MutablePropertySources sources = context.getEnvironment().getPropertySources();
            sources.remove(StandardEnvironment.SYSTEM_PROPERTIES_PROPERTY_SOURCE_NAME);
            sources.remove(StandardEnvironment.SYSTEM_ENVIRONMENT_PROPERTY_SOURCE_NAME);
            sources.addFirst(new SystemEnvironmentPropertySource("testVariables", variables));
        });
    }
}
