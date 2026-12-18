package com.finora.api.desktop;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Profile;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RestController;

/**
 * {@code POST /desktop/shutdown}: the shell's request for a graceful stop.
 *
 * <p>Off (404) unless {@code finora.desktop.shutdown-token} (the environment
 * variable {@code FINORA_DESKTOP_SHUTDOWN_TOKEN}) is set. The only credential
 * is the {@code X-Finora-Shell-Token} header, compared in constant time; the
 * expected value is never written to a response or a log.
 */
@RestController
@Profile("desktop")
class DesktopShutdownController {

    static final String TOKEN_HEADER = "X-Finora-Shell-Token";

    private final byte[] expectedToken;
    private final ShutdownAction shutdown;

    DesktopShutdownController(
            @Value("${finora.desktop.shutdown-token:}") String expectedToken,
            ShutdownAction shutdown) {
        this.expectedToken = expectedToken.strip().getBytes(StandardCharsets.UTF_8);
        this.shutdown = shutdown;
    }

    @PostMapping("/desktop/shutdown")
    ResponseEntity<Void> shutdown(
            @RequestHeader(name = TOKEN_HEADER, required = false) String presented) {
        if (expectedToken.length == 0) {
            return ResponseEntity.notFound().build();
        }
        if (presented == null
                || !MessageDigest.isEqual(expectedToken, presented.strip().getBytes(StandardCharsets.UTF_8))) {
            return ResponseEntity.status(HttpStatus.FORBIDDEN).build();
        }
        shutdown.requestExit();
        return ResponseEntity.noContent().build();
    }
}
