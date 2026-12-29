package com.finora.api.commitment;

import com.finora.api.commitment.occurrence.CommitmentOccurrence;
import com.finora.api.commitment.occurrence.OccurrenceStatus;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * The one overlay of persisted occurrence rows on a definition's calendar:
 * which occurrences of a range are still pending, and on which date.
 */
public final class PendingOccurrences {

    /**
     * @param scheduledDate the occurrence's identity
     * @param effectiveDate when it is due: the rescheduled date, if any
     */
    public record Pending(LocalDate scheduledDate, LocalDate effectiveDate,
                          OccurrenceStatus status) {
    }

    private PendingOccurrences() {
    }

    /**
     * Calculated dates of {@code from..to} without a terminal row, followed by
     * the pending rows outside the calculated set (moved, or left off the
     * calendar by a change of the bill), except those scheduled before the
     * definition's start or after its end. Materialized, skipped and reversed
     * rows are settled; scheduled and failed ones are pending. An effective
     * date may fall outside the range, so callers apply their own rule to it.
     *
     * @param persisted this definition's rows by scheduled date
     */
    public static List<Pending> between(Commitment commitment,
                                        Map<LocalDate, CommitmentOccurrence> persisted,
                                        LocalDate from, LocalDate to) {
        Map<LocalDate, CommitmentOccurrence> remaining = new HashMap<>(persisted);
        List<Pending> pending = new ArrayList<>();
        for (LocalDate date : RecurrenceCalculator.occurrencesBetween(commitment, from, to)) {
            CommitmentOccurrence row = remaining.remove(date);
            if (row == null) {
                pending.add(new Pending(date, date, OccurrenceStatus.SCHEDULED));
            } else if (isPending(row)) {
                pending.add(new Pending(date, row.getEffectiveDate(), row.getStatus()));
            }
        }
        for (CommitmentOccurrence row : remaining.values()) {
            if (isPending(row) && !row.getScheduledDate().isBefore(commitment.getStartDate())
                    && !commitment.endsBefore(row.getScheduledDate())) {
                pending.add(new Pending(
                        row.getScheduledDate(), row.getEffectiveDate(), row.getStatus()));
            }
        }
        return pending;
    }

    private static boolean isPending(CommitmentOccurrence row) {
        return switch (row.getStatus()) {
            case SCHEDULED, FAILED -> true;
            case MATERIALIZED, SKIPPED, REVERSED -> false;
        };
    }
}
