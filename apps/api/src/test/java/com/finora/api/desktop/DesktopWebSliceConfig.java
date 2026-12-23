package com.finora.api.desktop;

import com.finora.api.common.config.SecurityConfig;
import java.util.concurrent.atomic.AtomicInteger;
import org.springframework.context.annotation.Bean;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Import;
import org.springframework.http.ResponseEntity;
import org.springframework.security.web.csrf.CsrfToken;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.config.annotation.EnableWebMvc;

/**
 * A database-free slice: the real {@link SecurityConfig} plus only the
 * desktop web beans, with a stub for the one public API endpoint the tests
 * need ({@code GET /api/auth/csrf}). The desktop beans are {@code @Profile}d,
 * so the same slice without the {@code desktop} profile is today's behaviour.
 */
@TestConfiguration
@EnableWebMvc
@EnableConfigurationProperties(DesktopProperties.class)
@Import({
    SecurityConfig.class,
    DesktopWebConfig.class,
    DesktopWebSecurityConfig.class,
    DesktopHostFilter.class,
    DesktopSpaRootController.class,
    DesktopShutdownController.class,
    DesktopWebSliceConfig.CsrfStub.class
})
class DesktopWebSliceConfig {

    /** Counts exit requests; never exits the JVM. */
    static final class RecordingShutdownAction implements ShutdownAction {

        private final AtomicInteger requests = new AtomicInteger();

        @Override
        public void requestExit() {
            requests.incrementAndGet();
        }

        int requests() {
            return requests.get();
        }
    }

    @Bean
    RecordingShutdownAction shutdownAction() {
        return new RecordingShutdownAction();
    }

    @RestController
    static class CsrfStub {

        @GetMapping("/api/auth/csrf")
        ResponseEntity<Void> csrf(CsrfToken token) {
            return ResponseEntity.noContent().build();
        }

        /** A public write, to see CORS and CSRF on a POST. */
        @PostMapping("/api/auth/login")
        ResponseEntity<Void> login() {
            return ResponseEntity.noContent().build();
        }
    }
}
