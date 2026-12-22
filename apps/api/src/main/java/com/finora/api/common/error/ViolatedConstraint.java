package com.finora.api.common.error;

import org.hibernate.exception.ConstraintViolationException;

/**
 * The name of the database constraint behind a failure.
 *
 * <p>Hibernate reads it out of the English text of the PostgreSQL message, so
 * it has none when the server writes its messages in another language. The
 * driver still receives the name as a field of its own, so the cause chain is
 * followed down to it. No exception message is read.
 */
public final class ViolatedConstraint {

    private static final int DEFAULT_MAX_DEPTH = 20;
    private static final String POSTGRES_EXCEPTION = "org.postgresql.util.PSQLException";

    private ViolatedConstraint() {
    }

    /** The constraint's name, or {@code null} when the chain exposes none. */
    public static String nameIn(Throwable failure) {
        return nameIn(failure, DEFAULT_MAX_DEPTH);
    }

    /** As {@link #nameIn(Throwable)}, looking at no more than {@code maxDepth} causes. */
    public static String nameIn(Throwable failure, int maxDepth) {
        Throwable cause = failure;
        for (int depth = 0; cause != null && depth < maxDepth; depth++) {
            String name = nameOf(cause);
            if (name != null) {
                return name;
            }
            cause = cause.getCause();
        }
        return null;
    }

    private static String nameOf(Throwable cause) {
        if (cause instanceof ConstraintViolationException hibernate) {
            return hibernate.getConstraintName();
        }
        if (POSTGRES_EXCEPTION.equals(cause.getClass().getName())) {
            return postgresName(cause);
        }
        return null;
    }

    /**
     * {@code PSQLException#getServerErrorMessage().getConstraint()}, read
     * reflectively because the PostgreSQL driver is a runtime-only dependency.
     */
    private static String postgresName(Throwable psql) {
        try {
            Object serverMessage = psql.getClass().getMethod("getServerErrorMessage").invoke(psql);
            if (serverMessage == null) {
                return null;
            }
            Object constraint = serverMessage.getClass().getMethod("getConstraint")
                    .invoke(serverMessage);
            return constraint instanceof String name ? name : null;
        } catch (ReflectiveOperationException | RuntimeException e) {
            return null;
        }
    }
}
