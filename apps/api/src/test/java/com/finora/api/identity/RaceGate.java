package com.finora.api.identity;

import java.util.List;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

/**
 * Forces two requests to overlap: each pauses at the same point (after reading
 * the account, before writing it) until both got there, and then the second one
 * stays paused until the first has finished. The winner is therefore known.
 *
 * <p>Tests call {@link #pause()} from a stubbed collaborator; only the two
 * threads of {@link #race} are affected, and each only once.
 */
final class RaceGate implements AutoCloseable {

    private static final int TIMEOUT_SECONDS = 20;

    private final CyclicBarrier bothArrived = new CyclicBarrier(2);
    private final CountDownLatch firstFinished = new CountDownLatch(1);
    private final ThreadLocal<Boolean> winner = new ThreadLocal<>();
    private final ExecutorService pool = Executors.newFixedThreadPool(2);

    void pause() throws Exception {
        Boolean first = winner.get();
        if (first == null) {
            return;
        }
        winner.remove();
        bothArrived.await(TIMEOUT_SECONDS, TimeUnit.SECONDS);
        if (!first && !firstFinished.await(TIMEOUT_SECONDS, TimeUnit.SECONDS)) {
            throw new IllegalStateException("the first request never finished");
        }
    }

    /** Runs both; the first is the one that writes first. Results in that order. */
    <T> List<T> race(Callable<T> first, Callable<T> second) throws Exception {
        Future<T> winning = pool.submit(() -> {
            winner.set(true);
            try {
                return first.call();
            } finally {
                firstFinished.countDown();
            }
        });
        Future<T> losing = pool.submit(() -> {
            winner.set(false);
            return second.call();
        });
        return List.of(
                winning.get(3L * TIMEOUT_SECONDS, TimeUnit.SECONDS),
                losing.get(3L * TIMEOUT_SECONDS, TimeUnit.SECONDS));
    }

    @Override
    public void close() {
        pool.shutdownNow();
    }
}
