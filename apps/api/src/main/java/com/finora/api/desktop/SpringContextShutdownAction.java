package com.finora.api.desktop;

import java.util.concurrent.atomic.AtomicBoolean;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.SpringApplication;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Component;

/**
 * The real exit: after a short delay (so the {@code 204} reaches the caller)
 * closes the context, which stops the connection pool and then PostgreSQL,
 * and ends the JVM with status 0.
 */
@Component
@Profile("desktop")
class SpringContextShutdownAction implements ShutdownAction {

    static final long DELAY_MILLIS = 200;

    private static final Logger log = LoggerFactory.getLogger(SpringContextShutdownAction.class);

    private final ConfigurableApplicationContext context;
    private final AtomicBoolean requested = new AtomicBoolean();

    SpringContextShutdownAction(ConfigurableApplicationContext context) {
        this.context = context;
    }

    @Override
    public void requestExit() {
        if (!requested.compareAndSet(false, true)) {
            return;
        }
        log.info("Shutdown requested by the desktop shell");
        Thread thread = new Thread(this::exit, "finora-desktop-shutdown");
        thread.setDaemon(false);
        thread.start();
    }

    private void exit() {
        try {
            Thread.sleep(DELAY_MILLIS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
        int status = SpringApplication.exit(context, () -> 0);
        System.exit(status);
    }
}
