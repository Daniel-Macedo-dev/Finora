package com.finora.api.desktop;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import org.springframework.boot.web.server.context.WebServerInitializedEvent;
import org.springframework.context.annotation.Profile;
import org.springframework.context.event.EventListener;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

/**
 * DNS-rebinding guard for the loopback listener: only {@code 127.0.0.1:<port>}
 * and {@code localhost:<port>} are accepted as {@code Host}, with the port the
 * server really bound (it may be 0 in the configuration). Everything else,
 * static files and {@code /api} alike, gets {@code 421}.
 *
 * <p>One more value is accepted when {@code finora.desktop.origin-port} is set:
 * exactly {@code 127.0.0.1:<origin port>}. The shell's window keeps a fixed
 * origin and only connects to the bound port, so its requests name the origin
 * port. {@code localhost:<origin port>} is not accepted. A value that is not a
 * port number stops the start.
 *
 * <p>Until the server has reported its port nothing is accepted.
 */
@Component
@Profile("desktop")
@Order(Ordered.HIGHEST_PRECEDENCE)
class DesktopHostFilter extends OncePerRequestFilter {

    private static final byte[] BODY =
            "Host not allowed\n".getBytes(StandardCharsets.US_ASCII);

    /** {@code 127.0.0.1:<origin port>}, or null when no origin port is configured. */
    private final String originHost;

    private volatile int port = -1;

    DesktopHostFilter(DesktopProperties properties) {
        this.originHost = originHost(properties.originPort());
    }

    private static String originHost(String originPort) {
        if (originPort == null || originPort.isBlank()) {
            return null;
        }
        // Digits only, and few enough to parse; the range is checked below.
        int value = originPort.matches("[0-9]{1,5}") ? Integer.parseInt(originPort) : 0;
        if (value < 1 || value > 65535) {
            throw new IllegalStateException(
                    "finora.desktop.origin-port must be a port number (1-65535): " + originPort);
        }
        return "127.0.0.1:" + value;
    }

    @EventListener
    void onWebServerReady(WebServerInitializedEvent event) {
        useServerPort(event.getWebServer().getPort());
    }

    void useServerPort(int actualPort) {
        this.port = actualPort;
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response,
            FilterChain chain) throws ServletException, IOException {
        if (isAllowed(request.getHeader("Host"))) {
            chain.doFilter(request, response);
            return;
        }
        response.setStatus(421); // Misdirected Request
        response.setContentType("text/plain;charset=US-ASCII");
        response.setContentLength(BODY.length);
        response.getOutputStream().write(BODY);
    }

    private boolean isAllowed(String host) {
        int expected = port;
        if (host == null || expected <= 0) {
            return false;
        }
        return host.equals("127.0.0.1:" + expected)
                || host.equalsIgnoreCase("localhost:" + expected)
                || host.equals(originHost);
    }
}
