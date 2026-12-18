package com.finora.api.desktop;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.setup.SecurityMockMvcConfigurers.springSecurity;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.context.junit.jupiter.web.SpringJUnitWebConfig;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.WebApplicationContext;

/** {@code POST /desktop/shutdown}: the shell's graceful-stop request. */
@SpringJUnitWebConfig(DesktopWebSliceConfig.class)
@ActiveProfiles("desktop")
@TestPropertySource(properties = {
        "spring.web.resources.static-locations=classpath:/desktop-web-test/",
        "finora.desktop.shutdown-token=s3cret-shell-token"})
class DesktopShutdownEndpointTest {

    private static final int PORT = 57431;
    private static final String HOST = "127.0.0.1:" + PORT;
    private static final String HEADER = "X-Finora-Shell-Token";

    private MockMvc mvc;
    private DesktopWebSliceConfig.RecordingShutdownAction exit;

    @BeforeEach
    void setUp(WebApplicationContext context) {
        DesktopHostFilter hostFilter = context.getBean(DesktopHostFilter.class);
        hostFilter.useServerPort(PORT);
        exit = context.getBean(DesktopWebSliceConfig.RecordingShutdownAction.class);
        mvc = MockMvcBuilders.webAppContextSetup(context)
                .addFilters(hostFilter)
                .apply(springSecurity())
                .build();
    }

    @Test
    void rightTokenAnswers204AndRequestsExitOnce() throws Exception {
        int before = exit.requests();

        // No session, no CSRF token: the shell token is the only credential.
        mvc.perform(post("/desktop/shutdown").header("Host", HOST).header(HEADER, "s3cret-shell-token"))
                .andExpect(status().isNoContent());

        assertThat(exit.requests()).isEqualTo(before + 1);
    }

    @Test
    void wrongTokenAnswers403WithoutRevealingTheExpectedOne() throws Exception {
        int before = exit.requests();

        MvcResult result = mvc.perform(post("/desktop/shutdown")
                        .header("Host", HOST).header(HEADER, "not-the-token"))
                .andExpect(status().isForbidden())
                .andReturn();

        assertThat(result.getResponse().getContentAsString()).doesNotContain("s3cret");
        assertThat(result.getResponse().getHeaderNames())
                .noneMatch(name -> result.getResponse().getHeaders(name).stream()
                        .anyMatch(value -> value.contains("s3cret")));
        assertThat(exit.requests()).isEqualTo(before);
    }

    @Test
    void missingOrEmptyTokenAnswers403() throws Exception {
        int before = exit.requests();

        mvc.perform(post("/desktop/shutdown").header("Host", HOST))
                .andExpect(status().isForbidden());
        mvc.perform(post("/desktop/shutdown").header("Host", HOST).header(HEADER, ""))
                .andExpect(status().isForbidden());
        // Same length, one character off: still rejected.
        mvc.perform(post("/desktop/shutdown").header("Host", HOST)
                        .header(HEADER, "s3cret-shell-tokeN"))
                .andExpect(status().isForbidden());

        assertThat(exit.requests()).isEqualTo(before);
    }

    @Test
    void theHostCheckAppliesToIt() throws Exception {
        int before = exit.requests();

        mvc.perform(post("/desktop/shutdown")
                        .header("Host", "evil.example:" + PORT)
                        .header(HEADER, "s3cret-shell-token"))
                .andExpect(status().is(421));

        assertThat(exit.requests()).isEqualTo(before);
    }

    @Test
    void onlyPostStopsTheApp() throws Exception {
        int before = exit.requests();

        mvc.perform(get("/desktop/shutdown").header("Host", HOST).header(HEADER, "s3cret-shell-token"))
                .andExpect(status().is4xxClientError());

        assertThat(exit.requests()).isEqualTo(before);
    }
}
