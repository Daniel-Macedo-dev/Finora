package com.finora.api.desktop;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.web.server.context.WebServerInitializedEvent;
import org.springframework.context.annotation.Profile;
import org.springframework.context.event.ContextClosedEvent;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;

/**
 * Tells the desktop shell which port the API picked: one {@code
 * FINORA_API_PORT=<n>} line on stdout and the bare number in
 * {@code <data dir>/api.port}, removed again on shutdown.
 *
 * <p>After a hard kill the file stays behind; the shell must confirm the
 * port with a health request, and the next start deletes it first.
 */
@Component
@Profile("desktop")
class DesktopPortAnnouncer {

    private static final Logger log = LoggerFactory.getLogger(DesktopPortAnnouncer.class);

    private final DesktopPaths paths;

    DesktopPortAnnouncer(DesktopPaths paths) {
        this.paths = paths;
    }

    @EventListener
    void onWebServerReady(WebServerInitializedEvent event) {
        int port = event.getWebServer().getPort();
        writePortFile(port);
        System.out.println("FINORA_API_PORT=" + port);
        System.out.flush();
        log.info("API listening on 127.0.0.1:{} (announced in {})", port, paths.portFile());
    }

    @EventListener
    void onContextClosed(ContextClosedEvent event) {
        try {
            Files.deleteIfExists(paths.portFile());
        } catch (IOException e) {
            log.warn("Could not remove {}", paths.portFile(), e);
        }
    }

    /** Write-then-rename so the shell never reads a half-written number. */
    private void writePortFile(int port) {
        Path target = paths.portFile();
        Path temp = target.resolveSibling(target.getFileName() + ".tmp");
        try {
            Files.writeString(temp, Integer.toString(port), StandardCharsets.US_ASCII);
            Files.move(temp, target, StandardCopyOption.REPLACE_EXISTING,
                    StandardCopyOption.ATOMIC_MOVE);
        } catch (IOException e) {
            throw new UncheckedIOException("Cannot write " + target, e);
        }
    }
}
