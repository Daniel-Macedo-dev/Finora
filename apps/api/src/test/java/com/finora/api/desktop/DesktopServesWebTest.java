package com.finora.api.desktop;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.InetAddress;
import java.net.Socket;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledOnOs;
import org.junit.jupiter.api.condition.OS;
import org.junit.jupiter.api.io.TempDir;

/**
 * End to end, over real HTTP: the real application on the embedded PostgreSQL
 * serving a fake web build ({@code src/test/resources/desktop-web-test}),
 * with the real Host check on the real (random) port.
 */
@EnabledOnOs(OS.WINDOWS)
class DesktopServesWebTest {

    private static final String FAKE_WEB =
            "--spring.web.resources.static-locations=classpath:/desktop-web-test/";
    private static final String TOKEN = "e2e-shell-token";

    @TempDir
    Path dataDir;

    @Test
    void servesTheWebBuildAndKeepsTheApiBehindTheHostCheck() throws Exception {
        try (DesktopTestApp app = DesktopTestApp.start(dataDir, FAKE_WEB,
                "--finora.desktop.shutdown-token=" + TOKEN)) {

            // (a)(b) the app and a deep link
            for (String path : new String[] {"/", "/transactions", "/index.html"}) {
                HttpResponse<String> response = app.get(path);
                assertThat(response.statusCode()).as(path).isEqualTo(200);
                assertThat(response.headers().firstValue("Content-Type").orElse(""))
                        .as(path).startsWith("text/html");
                assertThat(response.body()).as(path).contains("FAKE-FINORA-INDEX");
            }
            assertThat(app.get("/index.html").headers().firstValue("Cache-Control"))
                    .contains("no-cache");

            // (c) service worker files are the real files
            HttpResponse<String> sw = app.get("/sw.js");
            assertThat(sw.statusCode()).isEqualTo(200);
            assertThat(sw.body()).contains("FAKE-SERVICE-WORKER").doesNotContain("FAKE-FINORA-INDEX");
            assertThat(sw.headers().firstValue("Cache-Control")).contains("no-cache");
            assertThat(sw.headers().firstValue("Content-Type").orElse("")).contains("javascript");
            assertThat(app.get("/workbox-abc123.js").body()).contains("FAKE-WORKBOX");
            HttpResponse<String> manifest = app.get("/manifest.webmanifest");
            assertThat(manifest.body()).contains("FAKE-MANIFEST");
            System.out.println("manifest Content-Type = "
                    + manifest.headers().firstValue("Content-Type").orElse("<none>"));
            assertThat(app.get("/assets/app-1a2b3c.js").headers().firstValue("Cache-Control").orElse(""))
                    .contains("immutable");
            assertThat(app.get("/assets/gone-1.js").statusCode()).isEqualTo(404);

            // (e) the API is unchanged
            assertThat(app.get("/api/auth/csrf").statusCode()).isEqualTo(204);
            HttpResponse<String> accounts = app.get("/api/accounts");
            assertThat(accounts.statusCode()).isEqualTo(401);
            assertThat(accounts.headers().firstValue("Content-Type").orElse(""))
                    .startsWith("application/problem+json");
            HttpResponse<String> unknown = app.get("/api/nope");
            assertThat(unknown.body()).doesNotContain("FAKE-FINORA-INDEX");
            assertThat(unknown.statusCode()).isIn(401, 404);

            // (d) Host header, on the real port
            int port = app.port();
            assertThat(rawStatus(port, "GET", "/", "127.0.0.1:" + port, null)).isEqualTo(200);
            assertThat(rawStatus(port, "GET", "/", "localhost:" + port, null)).isEqualTo(200);
            assertThat(rawStatus(port, "GET", "/api/auth/csrf", "localhost:" + port, null))
                    .isEqualTo(204);
            assertThat(rawStatus(port, "GET", "/", "evil.example:" + port, null)).isEqualTo(421);
            assertThat(rawStatus(port, "GET", "/api/auth/csrf", "evil.example:" + port, null))
                    .isEqualTo(421);
            assertThat(rawStatus(port, "GET", "/sw.js", "127.0.0.1:" + (port + 1), null))
                    .isEqualTo(421);

            // shutdown endpoint: guarded by the token (the 204 path is covered by the slice
            // test, which cannot kill the JVM).
            assertThat(rawStatus(port, "POST", "/desktop/shutdown", "127.0.0.1:" + port, "nope"))
                    .isEqualTo(403);
            assertThat(rawStatus(port, "POST", "/desktop/shutdown", "127.0.0.1:" + port, null))
                    .isEqualTo(403);
            assertThat(rawStatus(port, "POST", "/desktop/shutdown", "evil.example:" + port, TOKEN))
                    .isEqualTo(421);
            assertThat(app.context().isActive()).isTrue();
        }
    }

    @Test
    void shutdownEndpointIsOffWithoutAToken() throws Exception {
        try (DesktopTestApp app = DesktopTestApp.start(dataDir, FAKE_WEB)) {
            assertThat(rawStatus(app.port(), "POST", "/desktop/shutdown",
                    "127.0.0.1:" + app.port(), "anything")).isEqualTo(404);
        }
    }

    /** HttpClient refuses to set {@code Host}, so speak HTTP/1.1 directly. */
    private static int rawStatus(int port, String method, String path, String host, String token)
            throws Exception {
        StringBuilder request = new StringBuilder()
                .append(method).append(' ').append(path).append(" HTTP/1.1\r\n")
                .append("Host: ").append(host).append("\r\n")
                .append("Connection: close\r\n");
        if (token != null) {
            request.append("X-Finora-Shell-Token: ").append(token).append("\r\n");
        }
        if ("POST".equals(method)) {
            request.append("Content-Length: 0\r\n");
        }
        request.append("\r\n");
        try (Socket socket = new Socket(InetAddress.getByName("127.0.0.1"), port)) {
            socket.setSoTimeout(15_000);
            socket.getOutputStream().write(request.toString().getBytes(StandardCharsets.US_ASCII));
            socket.getOutputStream().flush();
            ByteArrayOutputStream received = new ByteArrayOutputStream();
            try (InputStream in = socket.getInputStream()) {
                in.transferTo(received);
            }
            String statusLine = received.toString(StandardCharsets.ISO_8859_1).split("\r\n", 2)[0];
            return Integer.parseInt(statusLine.split(" ")[1]);
        }
    }
}
