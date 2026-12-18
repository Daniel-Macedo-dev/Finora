package com.finora.api.desktop;

import static org.assertj.core.api.Assertions.assertThat;

import java.nio.file.Path;
import org.junit.jupiter.api.Test;

class DesktopPathsTest {

    @Test
    void configuredDataDirIsTheBaseAndHoldsPgdataAndPortFile() {
        DesktopPaths paths = DesktopPaths.resolve("D:/custom", "C:/Users/x/AppData/Local", "C:/Users/x");

        assertThat(paths.baseDir()).isEqualTo(Path.of("D:/custom"));
        assertThat(paths.pgData()).isEqualTo(Path.of("D:/custom/pgdata"));
        assertThat(paths.portFile()).isEqualTo(Path.of("D:/custom/api.port"));
    }

    @Test
    void withoutConfigurationUsesLocalAppDataFinora() {
        DesktopPaths paths = DesktopPaths.resolve("  ", "C:/Users/x/AppData/Local", "C:/Users/x");

        assertThat(paths.pgData()).isEqualTo(Path.of("C:/Users/x/AppData/Local/Finora/pgdata"));
        assertThat(paths.portFile()).isEqualTo(Path.of("C:/Users/x/AppData/Local/Finora/api.port"));
    }

    @Test
    void withoutLocalAppDataFallsBackToTheUserHome() {
        DesktopPaths paths = DesktopPaths.resolve(null, null, "C:/Users/x");

        assertThat(paths.pgData())
                .isEqualTo(Path.of("C:/Users/x/AppData/Local/Finora/pgdata"));
    }
}
