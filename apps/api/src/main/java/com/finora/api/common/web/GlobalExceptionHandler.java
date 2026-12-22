package com.finora.api.common.web;

import com.finora.api.common.error.BusinessRuleException;
import com.finora.api.common.error.ConflictException;
import com.finora.api.common.error.NotFoundException;
import com.finora.api.common.error.RecoveryInvalidException;
import com.finora.api.common.error.TooManyAttemptsException;
import com.finora.api.exchangerate.ExchangeRate;
import java.net.URI;
import java.sql.SQLException;
import java.util.List;
import org.hibernate.JDBCException;
import org.hibernate.exception.ConstraintViolationException;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.HttpStatusCode;
import org.springframework.http.ProblemDetail;
import org.springframework.http.ResponseEntity;
import org.springframework.orm.ObjectOptimisticLockingFailureException;
import org.springframework.validation.FieldError;
import org.springframework.web.bind.MethodArgumentNotValidException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.context.request.WebRequest;
import org.springframework.web.servlet.mvc.method.annotation.ResponseEntityExceptionHandler;

@RestControllerAdvice
public class GlobalExceptionHandler extends ResponseEntityExceptionHandler {

    private static final Logger log = LoggerFactory.getLogger(GlobalExceptionHandler.class);

    public record FieldValidationError(String field, String message) {
    }

    @ExceptionHandler(NotFoundException.class)
    ProblemDetail handleNotFound(NotFoundException ex) {
        ProblemDetail problem = ProblemDetail.forStatusAndDetail(HttpStatus.NOT_FOUND, ex.getMessage());
        problem.setTitle("Recurso não encontrado");
        problem.setType(URI.create("https://finora.app/errors/not-found"));
        return problem;
    }

    @ExceptionHandler(BusinessRuleException.class)
    ProblemDetail handleBusinessRule(BusinessRuleException ex) {
        ProblemDetail problem = ProblemDetail.forStatusAndDetail(HttpStatus.UNPROCESSABLE_ENTITY, ex.getMessage());
        problem.setTitle("Regra de negócio violada");
        problem.setType(URI.create("https://finora.app/errors/business-rule"));
        problem.setProperty("code", ex.getCode());
        return problem;
    }

    @ExceptionHandler(ConflictException.class)
    ProblemDetail handleConflict(ConflictException ex) {
        return conflict(ex.getCode(), ex.getMessage());
    }

    /**
     * A concurrent write lost the race on a {@code @Version} column. Twelve
     * entities carry one, so the code names the exchange-rate conflict only
     * when that entity is the one that failed; every other entity gets the
     * generic {@code VERSION_CONFLICT}.
     */
    @ExceptionHandler(ObjectOptimisticLockingFailureException.class)
    ProblemDetail handleOptimisticLock(ObjectOptimisticLockingFailureException ex) {
        log.warn("Optimistic lock failure on {}", ex.getPersistentClassName());
        if (isExchangeRate(ex.getPersistentClassName())) {
            return conflict("EXCHANGE_RATE_VERSION_CONFLICT",
                    "A cotação foi alterada por outra operação. Recarregue e tente de novo.");
        }
        return conflict("VERSION_CONFLICT",
                "O registro foi alterado por outra operação. Recarregue e tente de novo.");
    }

    private static boolean isExchangeRate(String persistentClassName) {
        return ExchangeRate.class.getName().equals(persistentClassName)
                || ExchangeRate.class.getSimpleName().equals(persistentClassName);
    }

    private static ProblemDetail conflict(String code, String detail) {
        ProblemDetail problem = ProblemDetail.forStatusAndDetail(HttpStatus.CONFLICT, detail);
        problem.setTitle("Conflito de versão");
        problem.setType(URI.create("https://finora.app/errors/version-conflict"));
        problem.setProperty("code", code);
        return problem;
    }

    @Override
    protected ResponseEntity<Object> handleMethodArgumentNotValid(
            MethodArgumentNotValidException ex, HttpHeaders headers,
            HttpStatusCode status, WebRequest request) {
        List<FieldValidationError> errors = ex.getBindingResult().getFieldErrors().stream()
                .map(GlobalExceptionHandler::toFieldError)
                .toList();
        ProblemDetail problem = ProblemDetail.forStatusAndDetail(
                HttpStatus.BAD_REQUEST, "Um ou mais campos estão inválidos.");
        problem.setTitle("Dados inválidos");
        problem.setType(URI.create("https://finora.app/errors/validation"));
        problem.setProperty("errors", errors);
        return ResponseEntity.badRequest().headers(headers).body(problem);
    }

    @Override
    protected ResponseEntity<Object> handleMaxUploadSizeExceededException(
            org.springframework.web.multipart.MaxUploadSizeExceededException ex,
            HttpHeaders headers, HttpStatusCode status, WebRequest request) {
        ProblemDetail problem = ProblemDetail.forStatusAndDetail(
                HttpStatus.PAYLOAD_TOO_LARGE, "O arquivo excede o limite de 5 MB.");
        problem.setTitle("Arquivo grande demais");
        problem.setType(URI.create("https://finora.app/errors/upload-too-large"));
        problem.setProperty("code", "STATEMENT_FILE_TOO_LARGE");
        return ResponseEntity.status(HttpStatus.PAYLOAD_TOO_LARGE).headers(headers).body(problem);
    }

    /** One body for every failed recovery: no user-existence disclosure. */
    @ExceptionHandler(RecoveryInvalidException.class)
    ProblemDetail handleRecoveryInvalid(RecoveryInvalidException ex) {
        ProblemDetail problem = ProblemDetail.forStatusAndDetail(HttpStatus.UNAUTHORIZED, ex.getMessage());
        problem.setTitle("Falha de recuperação");
        problem.setType(URI.create("https://finora.app/errors/invalid-recovery"));
        problem.setProperty("code", "AUTH_RECOVERY_INVALID");
        return problem;
    }

    /**
     * Failed credential attempts over the limit. The wait comes back as
     * {@code Retry-After} in whole seconds, and as a property for clients that
     * show it.
     */
    @ExceptionHandler(TooManyAttemptsException.class)
    ResponseEntity<ProblemDetail> handleTooManyAttempts(TooManyAttemptsException ex) {
        long seconds = Math.max(1, ex.getRetryAfter().getSeconds());
        ProblemDetail problem = ProblemDetail.forStatusAndDetail(HttpStatus.TOO_MANY_REQUESTS,
                "Muitas tentativas de acesso. Tente novamente mais tarde.");
        problem.setTitle("Muitas tentativas");
        problem.setType(URI.create("https://finora.app/errors/too-many-attempts"));
        problem.setProperty("code", "AUTH_TOO_MANY_ATTEMPTS");
        problem.setProperty("retryAfterSeconds", seconds);
        return ResponseEntity.status(HttpStatus.TOO_MANY_REQUESTS)
                .header(HttpHeaders.RETRY_AFTER, Long.toString(seconds))
                .body(problem);
    }

    /**
     * The driver message of a constraint violation carries the offending
     * values (e-mails, amounts), so only the constraint name and the SQLState
     * are logged, and the exception itself is not passed to the logger.
     */
    @ExceptionHandler(DataIntegrityViolationException.class)
    ProblemDetail handleIntegrity(DataIntegrityViolationException ex) {
        String constraint = null;
        String sqlState = null;
        Throwable cause = ex;
        for (int depth = 0; cause != null && depth < MAX_CAUSE_DEPTH; depth++) {
            if (constraint == null) {
                constraint = constraintNameOf(cause);
            }
            if (sqlState == null && cause instanceof JDBCException jdbc) {
                sqlState = jdbc.getSQLState();
            }
            if (sqlState == null && cause instanceof SQLException sql) {
                sqlState = sql.getSQLState();
            }
            cause = cause.getCause();
        }
        log.warn("Data integrity violation: constraint={}, sqlState={}", constraint, sqlState);
        ProblemDetail problem = ProblemDetail.forStatusAndDetail(
                HttpStatus.CONFLICT, "A operação conflita com dados existentes.");
        problem.setTitle("Conflito de dados");
        problem.setType(URI.create("https://finora.app/errors/conflict"));
        return problem;
    }

    private static final int MAX_CAUSE_DEPTH = 10;
    private static final String POSTGRES_EXCEPTION = "org.postgresql.util.PSQLException";

    private static String constraintNameOf(Throwable cause) {
        if (cause instanceof ConstraintViolationException hibernate) {
            return hibernate.getConstraintName();
        }
        if (POSTGRES_EXCEPTION.equals(cause.getClass().getName())) {
            return postgresConstraintName(cause);
        }
        return null;
    }

    /**
     * {@code PSQLException#getServerErrorMessage().getConstraint()}, read
     * reflectively because the PostgreSQL driver is a runtime-only dependency.
     */
    private static String postgresConstraintName(Throwable psql) {
        try {
            Object serverMessage = psql.getClass().getMethod("getServerErrorMessage").invoke(psql);
            if (serverMessage == null) {
                return null;
            }
            Object constraint = serverMessage.getClass().getMethod("getConstraint").invoke(serverMessage);
            return constraint instanceof String name ? name : null;
        } catch (ReflectiveOperationException | RuntimeException e) {
            return null;
        }
    }

    private static FieldValidationError toFieldError(FieldError error) {
        return new FieldValidationError(error.getField(), error.getDefaultMessage());
    }
}
