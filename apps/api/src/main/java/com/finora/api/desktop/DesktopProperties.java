package com.finora.api.desktop;

import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * Desktop profile settings. {@code dataDir} binds from the environment
 * variable {@code FINORA_DESKTOP_DATA_DIR} (relaxed binding); blank means the
 * per-user default under %LOCALAPPDATA%. {@code originPort} is the port of the
 * shell window's origin when it differs from the one the server listens on (see
 * {@link DesktopHostFilter}); blank means there is none.
 */
@ConfigurationProperties("finora.desktop")
record DesktopProperties(String dataDir, String originPort) {
}
