package com.finora.api.desktop;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.context.annotation.Import;
import org.springframework.mock.web.MockFilterChain;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;

/** What {@code finora.desktop.origin-port} may hold, and what each value does to the Host check. */
class DesktopOriginPortSettingTest {

    private static final int BOUND_PORT = 27431;

    // No stereotype on purpose: component scanning must not pick it up.
    @EnableConfigurationProperties(DesktopProperties.class)
    @Import(DesktopHostFilter.class)
    static class Config {
    }

    private static ApplicationContextRunner start(String originPort) {
        return new ApplicationContextRunner()
                .withUserConfiguration(Config.class)
                .withPropertyValues("spring.profiles.active=desktop",
                        "finora.desktop.origin-port=" + originPort);
    }

    private static int status(DesktopHostFilter filter, String host) throws Exception {
        MockHttpServletRequest request = new MockHttpServletRequest("GET", "/");
        request.addHeader("Host", host);
        MockHttpServletResponse response = new MockHttpServletResponse();
        filter.doFilter(request, response, new MockFilterChain());
        return response.getStatus();
    }

    @ParameterizedTest
    @ValueSource(strings = {"", "   "})
    void aBlankValueLeavesOnlyTheBoundPort(String blank) {
        start(blank).run(context -> {
            DesktopHostFilter filter = context.getBean(DesktopHostFilter.class);
            filter.useServerPort(BOUND_PORT);

            assertThat(status(filter, "127.0.0.1:27431")).isEqualTo(200);
            assertThat(status(filter, "localhost:27431")).isEqualTo(200);
            assertThat(status(filter, "127.0.0.1:57431")).isEqualTo(421);
        });
    }

    @ParameterizedTest
    @ValueSource(strings = {"1", "57431", "65535"})
    void aPortNumberAddsThatLoopbackHost(String port) {
        start(port).run(context -> {
            DesktopHostFilter filter = context.getBean(DesktopHostFilter.class);
            // Nothing is accepted until the server has reported its port.
            assertThat(status(filter, "127.0.0.1:" + port)).isEqualTo(421);

            filter.useServerPort(BOUND_PORT);

            assertThat(status(filter, "127.0.0.1:" + port)).isEqualTo(200);
            assertThat(status(filter, "localhost:" + port)).isEqualTo(421);
        });
    }

    @ParameterizedTest
    @ValueSource(strings = {"abc", "0", "-1", "65536", "99999999999", "57431x", "1.5", "127.0.0.1:57431", "*"})
    void anInvalidValueStopsTheStart(String invalid) {
        start(invalid).run(context -> {
            assertThat(context).hasFailed();
            assertThat(context.getStartupFailure()).hasStackTraceContaining("finora.desktop.origin-port");
        });
    }
}
