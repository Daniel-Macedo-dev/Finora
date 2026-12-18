package com.finora.api.common.error;

import java.time.Duration;

/**
 * Too many failed credential attempts: answered as 429 with a
 * {@code Retry-After} header (whole seconds, never below one).
 */
public class TooManyAttemptsException extends RuntimeException {

    private final Duration retryAfter;

    public TooManyAttemptsException(Duration retryAfter) {
        super("Muitas tentativas de acesso.");
        this.retryAfter = retryAfter;
    }

    public Duration getRetryAfter() {
        return retryAfter;
    }
}
