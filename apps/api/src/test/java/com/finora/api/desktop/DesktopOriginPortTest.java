package com.finora.api.desktop;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.setup.SecurityMockMvcConfigurers.springSecurity;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.finora.api.common.config.CorsConfig;
import jakarta.servlet.http.Cookie;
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
 * The desktop shell's window keeps the origin {@code http://127.0.0.1:57431}
 * while the API listens on another port, so its requests carry the origin
 * port in {@code Host} and {@code Origin}. The shipped
 * {@code application-desktop.yml}, the real security and CORS configuration,
 * with the server "bound" to 27431.
 */
@SpringBootTest(classes = DesktopOriginPortTest.Config.class, properties = {
        "FINORA_DESKTOP_ORIGIN_PORT=57431",
        "FINORA_DESKTOP_SHUTDOWN_TOKEN=s3cret-shell-token",
        "spring.web.resources.static-locations=classpath:/desktop-web-test/"})
@ActiveProfiles("desktop")
class DesktopOriginPortTest {

    private static final int BOUND_PORT = 27431;
    private static final String BOUND_HOST = "127.0.0.1:27431";
    private static final String ORIGIN_HOST = "127.0.0.1:57431";

    // No stereotype on purpose, as in DesktopCorsTest.
    @Import({DesktopWebSliceConfig.class, CorsConfig.class})
    static class Config {
    }

    private MockMvc mvc;
    private DesktopWebSliceConfig.RecordingShutdownAction exit;

    @BeforeEach
    void setUp(WebApplicationContext context) {
        DesktopHostFilter hostFilter = context.getBean(DesktopHostFilter.class);
        hostFilter.useServerPort(BOUND_PORT);
        exit = context.getBean(DesktopWebSliceConfig.RecordingShutdownAction.class);
        mvc = MockMvcBuilders.webAppContextSetup(context)
                .addFilters(hostFilter)
                .apply(springSecurity())
                .build();
    }

    @ParameterizedTest
    @ValueSource(strings = {BOUND_HOST, "localhost:27431", ORIGIN_HOST})
    void theBoundPortAndTheOriginHostAreAccepted(String host) throws Exception {
        mvc.perform(get("/api/auth/csrf").header("Host", host))
                .andExpect(status().isNoContent());
        mvc.perform(get("/index.html").header("Host", host))
                .andExpect(status().isOk());
    }

    @ParameterizedTest
    @ValueSource(strings = {
        "localhost:57431",
        "evil.example:57431",
        "127.0.0.1.evil.example:57431",
        "127.0.0.1:57432",
        "127.0.0.1:574310",
        "127.0.0.1",
        ""})
    void everyOtherHostIsStillRejected(String host) throws Exception {
        mvc.perform(get("/api/auth/csrf").header("Host", host))
                .andExpect(status().is(421));
    }

    @Test
    void noHostIsStillRejected() throws Exception {
        mvc.perform(get("/api/auth/csrf"))
                .andExpect(status().is(421));
    }

    @ParameterizedTest
    @ValueSource(strings = {BOUND_HOST, ORIGIN_HOST})
    void aSameOriginPostPassesCorsAndStillNeedsCsrf(String host) throws Exception {
        Cookie token = mvc.perform(get("/api/auth/csrf").header("Host", host))
                .andReturn().getResponse().getCookie("XSRF-TOKEN");
        assertThat(token).isNotNull();

        mvc.perform(post("/api/auth/login")
                        .header("Host", host)
                        .header("Origin", "http://" + host)
                        .cookie(token)
                        .header("X-XSRF-TOKEN", token.getValue()))
                .andExpect(status().isNoContent())
                .andExpect(header().doesNotExist("Access-Control-Allow-Origin"));

        mvc.perform(post("/api/auth/login")
                        .header("Host", host)
                        .header("Origin", "http://" + host)
                        .cookie(token))
                .andExpect(status().isForbidden());
    }

    @ParameterizedTest
    @ValueSource(strings = {BOUND_HOST, ORIGIN_HOST})
    void theShutdownCallWorksOnBothHosts(String host) throws Exception {
        int before = exit.requests();

        mvc.perform(post("/desktop/shutdown")
                        .header("Host", host)
                        .header("X-Finora-Shell-Token", "s3cret-shell-token"))
                .andExpect(status().isNoContent());

        assertThat(exit.requests()).isEqualTo(before + 1);
    }
}
