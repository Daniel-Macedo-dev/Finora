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
 * <p>Until the server has reported its port nothing is accepted.
 */
@Component
@Profile("desktop")
@Order(Ordered.HIGHEST_PRECEDENCE)
class DesktopHostFilter extends OncePerRequestFilter {

    private static final byte[] BODY =
            "Host not allowed\n".getBytes(StandardCharsets.US_ASCII);

    private volatile int port = -1;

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
                || host.equalsIgnoreCase("localhost:" + expected);
    }
}
