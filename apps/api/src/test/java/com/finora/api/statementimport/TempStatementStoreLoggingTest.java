package com.finora.api.statementimport;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import com.finora.api.common.error.BusinessRuleException;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.FileTime;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.slf4j.LoggerFactory;

/**
 * An IO failure in the temp store must never hand the throwable to the
 * logger: exception messages and stack traces embed the full file path. Only
 * the exception class and, when a file is involved, the file's own name (a
 * random token) may be logged.
 */
class TempStatementStoreLoggingTest {

    private static final String TOKEN = "0123456789abcdef0123456789abcdef";

    @TempDir
    Path tempDir;

    private final ListAppender<ILoggingEvent> appender = new ListAppender<>();
    private Logger storeLogger;
    private Level previousLevel;

    @BeforeEach
    void setUp() {
        storeLogger = (Logger) LoggerFactory.getLogger(TempStatementStore.class);
        previousLevel = storeLogger.getLevel();
        storeLogger.setLevel(Level.ALL);
        appender.start();
        storeLogger.addAppender(appender);
    }

    @AfterEach
    void tearDown() {
        storeLogger.detachAppender(appender);
        storeLogger.setLevel(previousLevel);
        appender.stop();
    }

    private void assertLoggedOnlyClassNameAndNoPath(String exceptionClassName) {
        assertThat(appender.list).isNotEmpty().allSatisfy(event -> {
            assertThat(event.getThrowableProxy()).isNull();
            assertThat(event.getFormattedMessage())
                    .contains(exceptionClassName)
                    .doesNotContain(tempDir.toString())
                    .doesNotContain(tempDir.getFileName().toString());
        });
    }

    @Test
    void storeFailureLogsExceptionClassNameWithoutThrowableOrPath() throws Exception {
        Path notADirectory = Files.createFile(tempDir.resolve("uploads"));
        TempStatementStore store = new TempStatementStore(notADirectory);

        assertThatThrownBy(() -> store.store(new byte[] {1, 2, 3}))
                .isInstanceOf(BusinessRuleException.class);

        assertLoggedOnlyClassNameAndNoPath(
                "java.nio.file.FileAlreadyExistsException");
    }

    @Test
    void readFailureLogsExceptionClassNameAndFileNameWithoutThrowableOrPath() throws Exception {
        Path unreadable = Files.createDirectory(tempDir.resolve(TOKEN + ".tmp"));
        String expectedClass = ioFailureClassOf(() -> Files.readAllBytes(unreadable));
        TempStatementStore store = new TempStatementStore(tempDir);

        assertThat(store.read(TOKEN)).isEmpty();

        assertLoggedOnlyClassNameAndNoPath(expectedClass);
        assertThat(appender.list).allSatisfy(event ->
                assertThat(event.getFormattedMessage()).contains(TOKEN + ".tmp"));
    }

    @Test
    void discardFailureLogsExceptionClassNameAndFileNameWithoutThrowableOrPath()
            throws Exception {
        Path stuck = Files.createDirectory(tempDir.resolve(TOKEN + ".tmp"));
        Files.createFile(stuck.resolve("child"));
        TempStatementStore store = new TempStatementStore(tempDir);

        store.discard(TOKEN);

        assertLoggedOnlyClassNameAndNoPath("java.nio.file.DirectoryNotEmptyException");
        assertThat(appender.list).allSatisfy(event ->
                assertThat(event.getFormattedMessage()).contains(TOKEN + ".tmp"));
    }

    @Test
    void sweepFailureLogsExceptionClassNameAndFileNameWithoutThrowableOrPath()
            throws Exception {
        Path expired = Files.createDirectory(tempDir.resolve(TOKEN + ".tmp"));
        Files.createFile(expired.resolve("child"));
        Files.setLastModifiedTime(expired,
                FileTime.from(Instant.now().minus(48, ChronoUnit.HOURS)));
        TempStatementStore store = new TempStatementStore(tempDir);

        assertThat(store.store(new byte[] {1})).matches("[0-9a-f]{32}");

        assertLoggedOnlyClassNameAndNoPath("java.nio.file.DirectoryNotEmptyException");
        assertThat(appender.list).allSatisfy(event ->
                assertThat(event.getFormattedMessage()).contains(TOKEN + ".tmp"));
    }

    private interface IoAction {
        void run() throws IOException;
    }

    private static String ioFailureClassOf(IoAction action) {
        try {
            action.run();
        } catch (IOException e) {
            return e.getClass().getName();
        }
        throw new AssertionError("expected the IO action to fail");
    }
}
