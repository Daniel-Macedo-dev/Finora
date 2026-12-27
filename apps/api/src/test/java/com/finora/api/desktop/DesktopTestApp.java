package com.finora.api.desktop;

import com.finora.api.FinoraApiApplication;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.PrintStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicLong;
import javax.sql.DataSource;
import org.springframework.boot.builder.SpringApplicationBuilder;
import org.springframework.boot.context.TypeExcludeFilter;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.core.type.classreading.MetadataReader;
import org.springframework.core.type.classreading.MetadataReaderFactory;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * Starts the real application with the {@code desktop} profile on a temporary
 * data directory and talks to it over real HTTP, like the desktop shell will.
 *
 * <p>Not a MockMvc test: the whole point is the embedded PostgreSQL, the
 * loopback listener and the process lifecycle.
 */
final class DesktopTestApp implements AutoCloseable {

    private static final AtomicLong USERNAME_SEQUENCE = new AtomicLong();
    private static final ObjectMapper JSON = new ObjectMapper();

    private final ConfigurableApplicationContext context;
    private final int port;
    private final String stdout;
    private final Map<String, String> cookies = new LinkedHashMap<>();
    private final HttpClient http = HttpClient.newBuilder()
            .version(HttpClient.Version.HTTP_1_1)
            .connectTimeout(Duration.ofSeconds(10))
            .build();

    private DesktopTestApp(ConfigurableApplicationContext context, int port, String stdout) {
        this.context = context;
        this.port = port;
        this.stdout = stdout;
    }

    /** Starts the app on {@code dataDir}; extra args are {@code --key=value} overrides. */
    static DesktopTestApp start(Path dataDir, String... extraArgs) {
        int port = freePortInTestRange();
        List<String> args = new ArrayList<>(List.of(
                "--finora.desktop.data-dir=" + dataDir,
                "--server.port=" + port,
                "--finora.security.bcrypt-strength=4",
                "--finora.recurring.auto-processing.enabled=false",
                "--finora.notifications.auto-sync.enabled=false"));
        args.addAll(List.of(extraArgs));

        PrintStream original = System.out;
        ByteArrayOutputStream captured = new ByteArrayOutputStream();
        System.setOut(new PrintStream(new TeeOutputStream(original, captured), true,
                StandardCharsets.UTF_8));
        try {
            ConfigurableApplicationContext context = new SpringApplicationBuilder(
                    FinoraApiApplication.class)
                    .profiles("desktop")
                    .initializers(applicationContext -> applicationContext.getBeanFactory()
                            .registerSingleton("desktopTestExcludeFilter", new SkipTestClasses()))
                    .run(args.toArray(String[]::new));
            return new DesktopTestApp(context, port, captured.toString(StandardCharsets.UTF_8));
        } finally {
            System.setOut(original);
        }
    }

    int port() {
        return port;
    }

    /** Everything the application printed on stdout while starting. */
    String startupStdout() {
        return stdout;
    }

    ConfigurableApplicationContext context() {
        return context;
    }

    /** A copy of this client's cookies, to replay them against a later start. */
    Map<String, String> cookies() {
        return new LinkedHashMap<>(cookies);
    }

    void useCookies(Map<String, String> saved) {
        cookies.clear();
        cookies.putAll(saved);
    }

    DataSource dataSource() {
        return context.getBean(DataSource.class);
    }

    @Override
    public void close() {
        context.close();
    }

    // --- HTTP -------------------------------------------------------------

    HttpResponse<String> get(String path) throws Exception {
        return send(HttpRequest.newBuilder(uri(path)).GET());
    }

    HttpResponse<String> post(String path, String json) throws Exception {
        return send(HttpRequest.newBuilder(uri(path))
                .header("Content-Type", "application/json")
                .header("X-XSRF-TOKEN", cookies.getOrDefault("XSRF-TOKEN", ""))
                .POST(HttpRequest.BodyPublishers.ofString(json)));
    }

    /** Registers a fresh user (CSRF bootstrap included) and keeps the session. */
    String register() throws Exception {
        assertStatus(get("/api/auth/csrf"), 204);
        String username = "desktop%d.finora.test".formatted(USERNAME_SEQUENCE.incrementAndGet());
        assertStatus(post("/api/auth/register", """
                {"displayName": "Desktop", "username": "%s", "password": "%s"}
                """.formatted(username, PASSWORD)), 201);
        return username;
    }

    void login(String username) throws Exception {
        cookies.clear();
        assertStatus(get("/api/auth/csrf"), 204);
        assertStatus(post("/api/auth/login", """
                {"username": "%s", "password": "%s"}
                """.formatted(username, PASSWORD)), 200);
    }

    long createAccount(String name) throws Exception {
        HttpResponse<String> response = post("/api/accounts", """
                {"name": "%s", "type": "CHECKING", "openingBalance": 1000.00}
                """.formatted(name));
        assertStatus(response, 201);
        return JSON.readTree(response.body()).get("id").asLong();
    }

    /** Names of the accounts the logged-in user can see. */
    List<String> accountNames() throws Exception {
        HttpResponse<String> response = get("/api/accounts");
        assertStatus(response, 200);
        JsonNode root = JSON.readTree(response.body());
        JsonNode items = root.isArray() ? root : root.path("content");
        List<String> names = new ArrayList<>();
        items.forEach(node -> names.add(node.path("name").asString()));
        return names;
    }

    private static final String PASSWORD = "senha-secreta-123";

    private static void assertStatus(HttpResponse<String> response, int expected) {
        if (response.statusCode() != expected) {
            throw new AssertionError("%s %s answered %d (expected %d): %s".formatted(
                    response.request().method(), response.request().uri().getPath(),
                    response.statusCode(), expected, response.body()));
        }
    }

    private URI uri(String path) {
        return URI.create("http://127.0.0.1:" + port + path);
    }

    private HttpResponse<String> send(HttpRequest.Builder builder) throws Exception {
        builder.timeout(Duration.ofSeconds(30));
        if (!cookies.isEmpty()) {
            List<String> pairs = new ArrayList<>();
            cookies.forEach((name, value) -> pairs.add(name + "=" + value));
            builder.header("Cookie", String.join("; ", pairs));
        }
        HttpResponse<String> response = http.send(builder.build(),
                HttpResponse.BodyHandlers.ofString());
        for (String header : response.headers().allValues("Set-Cookie")) {
            String pair = header.split(";", 2)[0];
            int eq = pair.indexOf('=');
            String name = pair.substring(0, eq);
            if (header.toLowerCase().contains("max-age=0")) {
                cookies.remove(name);
            } else {
                cookies.put(name, pair.substring(eq + 1));
            }
        }
        return response;
    }

    // --- Ports and processes ----------------------------------------------

    /** A free loopback port in 57000-57999 (never the dev ports 5433/8080/4173). */
    static int freePortInTestRange() {
        int start = 57000 + (int) (Math.random() * 1000);
        for (int i = 0; i < 1000; i++) {
            int candidate = 57000 + (start - 57000 + i) % 1000;
            if (candidate == 57431) {
                continue; // the installed application's port
            }
            try (ServerSocket socket = new ServerSocket(candidate, 0,
                    InetAddress.getLoopbackAddress())) {
                return candidate;
            } catch (IOException busy) {
                // try the next one
            }
        }
        throw new IllegalStateException("no free port in 57000-57999");
    }

    /** The postmaster pid recorded by PostgreSQL in the data directory. */
    static long postmasterPid(Path dataDir) throws IOException {
        List<String> lines = Files.readAllLines(dataDir.resolve("pgdata").resolve("postmaster.pid"));
        return Long.parseLong(lines.get(0).trim());
    }

    static Path postmasterPidFile(Path dataDir) {
        return dataDir.resolve("pgdata").resolve("postmaster.pid");
    }

    static Path portFile(Path dataDir) {
        return dataDir.resolve("api.port");
    }

    /** Excludes every class compiled from src/test from the component scan. */
    private static final class SkipTestClasses extends TypeExcludeFilter {

        @Override
        public boolean match(MetadataReader reader, MetadataReaderFactory factory)
                throws IOException {
            return reader.getResource().getURL().toString().contains("/test-classes/");
        }

        @Override
        public boolean equals(Object other) {
            return other instanceof SkipTestClasses;
        }

        @Override
        public int hashCode() {
            return SkipTestClasses.class.hashCode();
        }
    }

    private static final class TeeOutputStream extends java.io.OutputStream {

        private final java.io.OutputStream first;
        private final java.io.OutputStream second;

        TeeOutputStream(java.io.OutputStream first, java.io.OutputStream second) {
            this.first = first;
            this.second = second;
        }

        @Override
        public void write(int b) throws IOException {
            first.write(b);
            second.write(b);
        }

        @Override
        public void write(byte[] b, int off, int len) throws IOException {
            first.write(b, off, len);
            second.write(b, off, len);
        }

        @Override
        public void flush() throws IOException {
            first.flush();
            second.flush();
        }
    }
}
