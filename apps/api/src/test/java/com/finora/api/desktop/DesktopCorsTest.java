package com.finora.api.desktop;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.setup.SecurityMockMvcConfigurers.springSecurity;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.options;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;

import com.finora.api.common.config.CorsConfig;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.WebApplicationContext;

/**
 * The desktop shell is same-origin (the web build is served by the API on the
 * fixed port), so the {@code desktop} profile grants no cross-origin access
 * at all: with credentials allowed, any listed foreign origin could read the
 * API with the user's session cookie.
 *
 * <p>This loads the shipped {@code application-desktop.yml} on the database-free
 * desktop slice (the real {@code SecurityConfig} and {@code CorsConfig}). The
 * configuration class below has no stereotype on purpose: component scanning of
 * the other tests must not pick it up, and it must not start the full application.
 */
@SpringBootTest(classes = DesktopCorsTest.Config.class)
@ActiveProfiles("desktop")
class DesktopCorsTest {

    private static final int PORT = 57431;
    private static final String HOST = "127.0.0.1:" + PORT;

    @Import({DesktopWebSliceConfig.class, CorsConfig.class})
    static class Config {
    }

    private MockMvc mvc;
    private WebApplicationContext context;

    @BeforeEach
    void setUp(WebApplicationContext context) {
        this.context = context;
        DesktopHostFilter hostFilter = context.getBean(DesktopHostFilter.class);
        hostFilter.useServerPort(PORT);
        mvc = MockMvcBuilders.webAppContextSetup(context)
                .addFilters(hostFilter)
                .apply(springSecurity())
                .build();
    }

    @Test
    void defaultAllowedOriginsAreEmpty() {
        assertThat(context.getEnvironment().getProperty("finora.cors.allowed-origins", ""))
                .isEmpty();
    }

    @ParameterizedTest
    @ValueSource(strings = {
        "http://evil.example",
        "http://localhost:1420",
        "http://tauri.localhost",
        "https://tauri.localhost",
        "app://finora"})
    void aForeignOriginGetsNoCorsGrant(String origin) throws Exception {
        mvc.perform(get("/api/auth/csrf").header("Host", HOST).header("Origin", origin))
                .andExpect(header().doesNotExist("Access-Control-Allow-Origin"))
                .andExpect(header().doesNotExist("Access-Control-Allow-Credentials"));
    }

    @ParameterizedTest
    @ValueSource(strings = {"http://evil.example", "http://tauri.localhost", "app://finora"})
    void aForeignPreflightGetsNoCorsGrant(String origin) throws Exception {
        mvc.perform(options("/api/accounts")
                        .header("Host", HOST)
                        .header("Origin", origin)
                        .header("Access-Control-Request-Method", "POST")
                        .header("Access-Control-Request-Headers", "X-XSRF-TOKEN"))
                .andExpect(header().doesNotExist("Access-Control-Allow-Origin"))
                .andExpect(header().doesNotExist("Access-Control-Allow-Credentials"));
    }
}
