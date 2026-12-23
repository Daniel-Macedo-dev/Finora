package com.finora.api.desktop;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.boot.env.YamlPropertySourceLoader;
import org.springframework.core.env.PropertySource;
import org.springframework.core.io.ClassPathResource;
import org.springframework.mock.env.MockEnvironment;

/**
 * The shipped {@code application-desktop.yml}, read as Spring would, on an
 * environment that has no variables of its own.
 */
class DesktopPortDefaultTest {

    private static MockEnvironment desktopYml() throws Exception {
        List<PropertySource<?>> sources = new YamlPropertySourceLoader()
                .load("desktop", new ClassPathResource("application-desktop.yml"));
        MockEnvironment environment = new MockEnvironment();
        sources.forEach(source -> environment.getPropertySources().addLast(source));
        return environment;
    }

    @Test
    void defaultsToTheFixedPort57431() throws Exception {
        assertThat(desktopYml().getProperty("server.port")).isEqualTo("57431");
    }

    @Test
    void theEnvironmentVariableStillOverridesIt() throws Exception {
        MockEnvironment environment = desktopYml();
        environment.setProperty("FINORA_DESKTOP_PORT", "0");
        assertThat(environment.getProperty("server.port")).isEqualTo("0");
    }

    @Test
    void theOriginPortComesFromTheEnvironmentAndIsBlankByDefault() throws Exception {
        MockEnvironment environment = desktopYml();
        assertThat(environment.getProperty("finora.desktop.origin-port")).isEmpty();
        environment.setProperty("FINORA_DESKTOP_ORIGIN_PORT", "57431");
        assertThat(environment.getProperty("finora.desktop.origin-port")).isEqualTo("57431");
    }

    @Test
    void staysOnLoopbackAndDoesNotUseBootsOwnStaticMappings() throws Exception {
        MockEnvironment environment = desktopYml();
        assertThat(environment.getProperty("server.address")).isEqualTo("127.0.0.1");
        assertThat(environment.getProperty("spring.web.resources.add-mappings"))
                .isEqualTo("false");
    }

    @Test
    void theShutdownTokenComesFromTheEnvironmentAndIsOffByDefault() throws Exception {
        MockEnvironment environment = desktopYml();
        assertThat(environment.getProperty("finora.desktop.shutdown-token")).isEmpty();
        environment.setProperty("FINORA_DESKTOP_SHUTDOWN_TOKEN", "abc");
        assertThat(environment.getProperty("finora.desktop.shutdown-token")).isEqualTo("abc");
    }
}
