package com.finora.api.common.format;

import java.time.LocalDate;
import java.time.YearMonth;
import java.time.format.DateTimeFormatter;
import java.util.Locale;

/**
 * The one way user-facing pt-BR text writes a date or a month. ISO forms
 * ({@code 2026-09-05}, {@code 2026-09}) are for machine ids and the wire, never
 * for prose the user reads.
 */
public final class PtBrFormat {

    private static final Locale PT_BR = Locale.of("pt", "BR");
    private static final DateTimeFormatter MONTH =
            DateTimeFormatter.ofPattern("MMMM 'de' yyyy", PT_BR);
    private static final DateTimeFormatter DATE =
            DateTimeFormatter.ofPattern("dd/MM/yyyy", PT_BR);

    private PtBrFormat() {
    }

    /** "setembro de 2026". */
    public static String month(YearMonth month) {
        return month.format(MONTH);
    }

    /** "05/09/2026". */
    public static String date(LocalDate date) {
        return date.format(DATE);
    }
}
