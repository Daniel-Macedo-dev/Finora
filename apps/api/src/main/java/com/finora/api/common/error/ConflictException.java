package com.finora.api.common.error;

/**
 * The request cannot be applied because the resource changed underneath the
 * caller, e.g. an update that carries a stale {@code version}. Answered as
 * 409 with the machine-readable {@code code}.
 */
public class ConflictException extends RuntimeException {

    private final String code;

    public ConflictException(String code, String message) {
        super(message);
        this.code = code;
    }

    public String getCode() {
        return code;
    }
}
