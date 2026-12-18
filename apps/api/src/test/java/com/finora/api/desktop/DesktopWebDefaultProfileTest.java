package com.finora.api.desktop;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.setup.SecurityMockMvcConfigurers.springSecurity;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.context.junit.jupiter.web.SpringJUnitWebConfig;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.WebApplicationContext;

/**
 * Without the {@code desktop} profile none of the desktop web beans exist and
 * the application behaves as before: the web build is not served, and what
 * answers outside {@code /api} is today's catch-all chain (401 problem+json).
 */
@SpringJUnitWebConfig(DesktopWebSliceConfig.class)
@TestPropertySource(properties = {
        "spring.web.resources.static-locations=classpath:/desktop-web-test/",
        "finora.desktop.shutdown-token=a-token"})
class DesktopWebDefaultProfileTest {

    private MockMvc mvc;
    private WebApplicationContext context;

    @BeforeEach
    void setUp(WebApplicationContext context) {
        this.context = context;
        mvc = MockMvcBuilders.webAppContextSetup(context).apply(springSecurity()).build();
    }

    // (f) --------------------------------------------------------------

    @Test
    void rootAndSpaRoutesAreNotServedAndStayBehindAuthentication() throws Exception {
        for (String path : new String[] {"/", "/transactions", "/index.html", "/sw.js"}) {
            mvc.perform(get(path))
                    .andExpect(status().isUnauthorized())
                    .andExpect(content().contentTypeCompatibleWith("application/problem+json"))
                    .andExpect(content().string(
                            org.hamcrest.Matchers.containsString("AUTH_UNAUTHENTICATED")));
        }
    }

    @Test
    void noDesktopBeansExistAndTheHostCheckIsNotActive() throws Exception {
        assertThat(context.getBeanNamesForType(DesktopHostFilter.class)).isEmpty();
        assertThat(context.getBeanNamesForType(DesktopWebConfig.class)).isEmpty();
        assertThat(context.getBeanNamesForType(DesktopShutdownController.class)).isEmpty();

        mvc.perform(get("/api/auth/csrf").header("Host", "evil.example:1234"))
                .andExpect(status().isNoContent());
    }

    @Test
    void shutdownEndpointDoesNotExistOutsideTheDesktopProfile() throws Exception {
        mvc.perform(post("/desktop/shutdown").header("X-Finora-Shell-Token", "a-token"))
                .andExpect(status().is4xxClientError())
                .andExpect(status().is(org.hamcrest.Matchers.not(204)));
        assertThat(context.getBean(DesktopWebSliceConfig.RecordingShutdownAction.class).requests())
                .isZero();
    }
}
