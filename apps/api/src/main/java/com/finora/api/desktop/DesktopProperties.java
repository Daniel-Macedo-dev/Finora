package com.finora.api.desktop;

import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * Desktop profile settings. {@code dataDir} binds from the environment
 * variable {@code FINORA_DESKTOP_DATA_DIR} (relaxed binding); blank means the
 * per-user default under %LOCALAPPDATA%.
 */
@ConfigurationProperties("finora.desktop")
record DesktopProperties(String dataDir) {
}
