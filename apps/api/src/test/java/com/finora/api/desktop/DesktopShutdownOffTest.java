package com.finora.api.desktop;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.setup.SecurityMockMvcConfigurers.springSecurity;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.context.junit.jupiter.web.SpringJUnitWebConfig;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.WebApplicationContext;

/** With no {@code finora.desktop.shutdown-token} the endpoint is off (404). */
@SpringJUnitWebConfig(DesktopWebSliceConfig.class)
@ActiveProfiles("desktop")
@TestPropertySource(properties = {
        "spring.web.resources.static-locations=classpath:/desktop-web-test/",
        "finora.desktop.shutdown-token="})
class DesktopShutdownOffTest {

    private static final int PORT = 57431;
    private static final String HOST = "127.0.0.1:" + PORT;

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
    void answers404WhateverTheHeaderSays() throws Exception {
        mvc.perform(post("/desktop/shutdown").header("Host", HOST))
                .andExpect(status().isNotFound());
        // An empty header must not match an empty (unset) token.
        mvc.perform(post("/desktop/shutdown").header("Host", HOST).header("X-Finora-Shell-Token", ""))
                .andExpect(status().isNotFound());
        mvc.perform(post("/desktop/shutdown").header("Host", HOST).header("X-Finora-Shell-Token", "x"))
                .andExpect(status().isNotFound());

        assertThat(exit.requests()).isZero();
    }
}
