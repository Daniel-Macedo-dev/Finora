package com.finora.api.commitment.occurrence;

import com.finora.api.commitment.Commitment;
import com.finora.api.commitment.RecurrenceTarget;
import com.finora.api.commitment.occurrence.OccurrenceEntryMatcher.Entry;
import com.finora.api.notification.NotificationPreferences;
import com.finora.api.notification.NotificationPreferencesRepository;
import java.time.Clock;
import java.time.LocalDate;
import java.util.List;
import org.springframework.stereotype.Component;

/**
 * The one rule for "is this occurrence a question to confirm?": still pending
 * (scheduled or failed), from overdue through the owner's notification lead
 * days, and with a likely entry already recorded.
 */
@Component
public class CommitmentOccurrenceConfirmation {

    /** The rule bound to one owner. */
    @FunctionalInterface
    public interface Question {
        boolean asks(Commitment commitment, OccurrenceStatus status, LocalDate effectiveDate);
    }

    private final OccurrenceEntryMatcher matcher;
    private final NotificationPreferencesRepository preferences;
    private final Clock clock;

    CommitmentOccurrenceConfirmation(OccurrenceEntryMatcher matcher,
                                     NotificationPreferencesRepository preferences,
                                     Clock clock) {
        this.matcher = matcher;
        this.preferences = preferences;
        this.clock = clock;
    }

    /**
     * Loads the owner's free entries once for occurrences from {@code from}
     * on. Ask within the caller's transaction.
     */
    public Question forOwner(Long userId, LocalDate from) {
        LocalDate today = LocalDate.now(clock);
        LocalDate latest = today.plusDays(preferences.findByUserId(userId)
                .orElseGet(() -> NotificationPreferences.withDefaults(userId))
                .getUpcomingLeadDays());
        List<Entry> free = matcher.freeEntries(userId,
                from.isAfter(latest) ? latest : from, latest);
        return (commitment, status, effective) -> commitment.isActive()
                && (status == OccurrenceStatus.SCHEDULED || status == OccurrenceStatus.FAILED)
                && !effective.isAfter(latest)
                // A projection has nothing to execute: its past is plain history.
                && !(effective.isBefore(today)
                        && commitment.getTargetKind() == RecurrenceTarget.PROJECTION_ONLY)
                && matcher.candidates(commitment, effective, free).stream()
                        .anyMatch(entry -> matcher.likely(commitment, effective, entry));
    }
}
