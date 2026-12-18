package com.finora.api.desktop;

import java.nio.file.Path;

/**
 * Where the desktop sidecar keeps its files.
 *
 * <p>The base directory is {@code FINORA_DESKTOP_DATA_DIR} when set, else
 * {@code %LOCALAPPDATA%/Finora} (user home fallback). The database cluster
 * lives in {@code <base>/pgdata}, a directory of its own so that initdb always
 * finds it empty on first run, and the announced HTTP port in
 * {@code <base>/api.port}.
 */
record DesktopPaths(Path baseDir) {

    static DesktopPaths resolve(String configuredDataDir, String localAppData, String userHome) {
        if (hasText(configuredDataDir)) {
            return new DesktopPaths(Path.of(configuredDataDir.trim()));
        }
        Path local = hasText(localAppData)
                ? Path.of(localAppData.trim())
                : Path.of(userHome, "AppData", "Local");
        return new DesktopPaths(local.resolve("Finora"));
    }

    Path pgData() {
        return baseDir.resolve("pgdata");
    }

    Path portFile() {
        return baseDir.resolve("api.port");
    }

    private static boolean hasText(String value) {
        return value != null && !value.isBlank();
    }
}
