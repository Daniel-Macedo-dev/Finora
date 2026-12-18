package com.finora.api.desktop;

/**
 * What "stop the application" means for {@code POST /desktop/shutdown}. A seam
 * so tests can assert the request without ending the JVM.
 */
interface ShutdownAction {

    /** Asks the application to stop; returns at once. */
    void requestExit();
}
