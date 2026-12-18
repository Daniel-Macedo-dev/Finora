package com.finora.api.desktop;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Clears a {@code postmaster.pid} left behind by a hard kill.
 *
 * <p>PostgreSQL already ignores a lock file whose process is gone, and replays
 * its WAL (crash recovery) on the next start. What it cannot tell apart is a
 * dead postmaster whose pid Windows has since handed to an unrelated process:
 * it then refuses to start. This removes the lock file only in that case, and
 * never when the pid still belongs to a running postgres process.
 */
final class StalePostmasterPid {

    private static final Logger log = LoggerFactory.getLogger(StalePostmasterPid.class);

    private StalePostmasterPid() {
    }

    /** @return true when a stale lock file was removed. */
    static boolean removeIfStale(Path pgData) {
        Path lockFile = pgData.resolve("postmaster.pid");
        if (!Files.isRegularFile(lockFile)) {
            return false;
        }
        try {
            if (!isStale(readPid(lockFile))) {
                return false;
            }
            Files.delete(lockFile);
            log.warn("Removed stale postmaster.pid from a previous unclean shutdown; "
                    + "PostgreSQL will run crash recovery on start.");
            return true;
        } catch (IOException e) {
            throw new UncheckedIOException("Cannot inspect or remove " + lockFile, e);
        }
    }

    private static Optional<Long> readPid(Path lockFile) throws IOException {
        List<String> lines = Files.readAllLines(lockFile);
        if (lines.isEmpty()) {
            return Optional.empty();
        }
        try {
            return Optional.of(Long.parseLong(lines.get(0).trim()));
        } catch (NumberFormatException e) {
            return Optional.empty();
        }
    }

    private static boolean isStale(Optional<Long> pid) {
        if (pid.isEmpty()) {
            return true; // unreadable lock file: nothing to protect
        }
        Optional<ProcessHandle> process = ProcessHandle.of(pid.get());
        if (process.isEmpty() || !process.get().isAlive()) {
            return true;
        }
        // Alive: stale only if provably not a postgres process (pid reuse).
        // When the command is not readable, leave the decision to PostgreSQL.
        return process.get().info().command()
                .map(command -> !isPostgres(command))
                .orElse(false);
    }

    private static boolean isPostgres(String command) {
        String name = command.toLowerCase(Locale.ROOT).replace('\\', '/');
        name = name.substring(name.lastIndexOf('/') + 1);
        return name.equals("postgres.exe") || name.equals("postgres");
    }
}
