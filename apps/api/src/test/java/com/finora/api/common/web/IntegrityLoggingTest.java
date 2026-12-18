package com.finora.api.common.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doReturn;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import com.finora.api.AbstractIntegrationTest;
import com.finora.api.identity.UserRepository;
import java.sql.SQLException;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.postgresql.util.PSQLException;
import org.postgresql.util.ServerErrorMessage;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ProblemDetail;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;

/**
 * A constraint violation must be logged by its constraint name and SQLState
 * only: the driver message carries the offending values (e-mails, amounts).
 */
class IntegrityLoggingTest extends AbstractIntegrationTest {

    private static final String SECRET_EMAIL = "vazamento.pii@exemplo.test";
    private static final String CONSTRAINT = "uq_users_email";

    @MockitoSpyBean
    private UserRepository users;

    private Logger handlerLogger;
    private ListAppender<ILoggingEvent> appender;

    private Logger rootLogger;
    private ListAppender<ILoggingEvent> everything;

    @BeforeEach
    void captureHandlerLogs() {
        handlerLogger = (Logger) LoggerFactory.getLogger(GlobalExceptionHandler.class);
        appender = new ListAppender<>();
        appender.start();
        handlerLogger.addAppender(appender);
        // Every log event of every logger. Not System.out: MockMvc's own
        // dump of the request body would put the e-mail there by itself.
        rootLogger = (Logger) LoggerFactory.getLogger(org.slf4j.Logger.ROOT_LOGGER_NAME);
        everything = new ListAppender<>();
        everything.start();
        rootLogger.addAppender(everything);
    }

    @AfterEach
    void releaseHandlerLogs() {
        handlerLogger.detachAppender(appender);
        rootLogger.detachAppender(everything);
    }

    private String wholeLog() {
        StringBuilder all = new StringBuilder();
        for (ILoggingEvent event : everything.list) {
            all.append(event.getLoggerName()).append(' ')
                    .append(event.getFormattedMessage()).append('\n');
            for (var t = event.getThrowableProxy(); t != null; t = t.getCause()) {
                all.append(t.getClassName()).append(": ").append(t.getMessage()).append('\n');
            }
        }
        return all.toString();
    }

    @Test
    void noLoggerAtAllWritesTheEmailOnTheDuplicateRegistrationRace() throws Exception {
        String body = """
                {"displayName": "Primeira", "email": "%s", "password": "senha-segura-1"}
                """.formatted(SECRET_EMAIL);
        mockMvc.perform(post("/api/auth/register")
                        .with(csrf()).contentType(MediaType.APPLICATION_JSON).content(body))
                .andExpect(status().isCreated());
        doReturn(false).when(users).existsByEmail(any());

        mockMvc.perform(post("/api/auth/register")
                        .with(csrf()).contentType(MediaType.APPLICATION_JSON).content(body))
                .andExpect(status().isConflict());

        // The sanitized record of the handler is still there...
        assertThat(wholeLog()).contains("constraint=" + CONSTRAINT);
        // ...and nothing else logged the row values (Hibernate's SQL error logger did).
        assertThat(wholeLog()).doesNotContainIgnoringCase(SECRET_EMAIL);
        assertThat(wholeLog()).doesNotContainIgnoringCase("exemplo.test");
    }

    private String everythingLogged() {
        StringBuilder all = new StringBuilder();
        for (ILoggingEvent event : appender.list) {
            all.append(event.getFormattedMessage()).append('\n');
            if (event.getThrowableProxy() != null) {
                all.append(event.getThrowableProxy().getMessage()).append('\n');
            }
        }
        return all.toString();
    }

    @Test
    void aDuplicateEmailRaceLogsTheConstraintAndNeverTheEmail() throws Exception {
        String body = """
                {"displayName": "Primeira", "email": "%s", "password": "senha-segura-1"}
                """.formatted(SECRET_EMAIL);
        mockMvc.perform(post("/api/auth/register")
                        .with(csrf()).contentType(MediaType.APPLICATION_JSON).content(body))
                .andExpect(status().isCreated());

        // Lose the check-then-insert race: the pre-check says the e-mail is
        // free, so the unique index is what rejects the second insert.
        doReturn(false).when(users).existsByEmail(any());

        mockMvc.perform(post("/api/auth/register")
                        .with(csrf()).contentType(MediaType.APPLICATION_JSON).content(body))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.title").value("Conflito de dados"))
                .andExpect(jsonPath("$.detail").value("A operação conflita com dados existentes."))
                .andExpect(jsonPath("$.type").value("https://finora.app/errors/conflict"))
                .andExpect(jsonPath("$.status").value(409))
                .andExpect(jsonPath("$.code").doesNotExist());

        String logged = everythingLogged();
        assertThat(appender.list).anyMatch(e -> e.getLevel() == Level.WARN);
        assertThat(logged).doesNotContainIgnoringCase(SECRET_EMAIL);
        assertThat(logged).doesNotContainIgnoringCase("exemplo.test");
        assertThat(logged).contains(CONSTRAINT).contains("23505");
        assertThat(appender.list).allMatch(e -> e.getThrowableProxy() == null);
    }

    @Test
    void aHibernateConstraintViolationLogsItsConstraintNameAndSqlState() {
        SQLException driver = new SQLException(
                "duplicate key value violates unique constraint \"uq_x\" "
                        + "Detail: Key (email)=(" + SECRET_EMAIL + ") already exists.",
                "23505");
        var hibernate = new org.hibernate.exception.ConstraintViolationException(
                "could not execute statement", driver, "uq_x");

        ProblemDetail problem = new GlobalExceptionHandler()
                .handleIntegrity(new DataIntegrityViolationException(
                        "wrapped " + SECRET_EMAIL, hibernate));

        assertThat(problem.getStatus()).isEqualTo(HttpStatus.CONFLICT.value());
        String logged = everythingLogged();
        assertThat(logged).doesNotContain(SECRET_EMAIL).contains("uq_x").contains("23505");
    }

    @Test
    void aBareDriverExceptionLogsTheServerConstraintAndSqlState() {
        // Native/JdbcTemplate paths have no Hibernate wrapper: the cause is the driver's.
        PSQLException driver = new PSQLException(new ServerErrorMessage(
                "SERROR\0C23503\0Minsert or update on table \"t\" violates foreign key "
                        + "constraint \"fk_t_owner\"\0DKey (user_id)=(" + SECRET_EMAIL
                        + ") is not present\0nfk_t_owner\0\0"));

        new GlobalExceptionHandler().handleIntegrity(
                new DataIntegrityViolationException("wrapped " + SECRET_EMAIL, driver));

        String logged = everythingLogged();
        assertThat(logged).doesNotContain(SECRET_EMAIL).contains("fk_t_owner").contains("23503");
    }

    @Test
    void aCauseWithoutConstraintOrSqlStateLogsNeitherItsMessageNorFailsTheHandler() {
        ProblemDetail problem = new GlobalExceptionHandler().handleIntegrity(
                new DataIntegrityViolationException("wrapped " + SECRET_EMAIL,
                        new IllegalStateException("valor " + SECRET_EMAIL)));

        assertThat(problem.getStatus()).isEqualTo(409);
        assertThat(everythingLogged()).doesNotContain(SECRET_EMAIL);
    }
}
