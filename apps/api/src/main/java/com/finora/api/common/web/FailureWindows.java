package com.finora.api.common.web;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicLong;

/**
 * Fixed-window failure counters in a bounded map, the policy behind the
 * credential throttles.
 *
 * <p>Each key owns a window that opens at its first failure and closes
 * {@code window} later; once a key holds its limit of failures it is blocked
 * until the window closes. Checking a blocked key does not count and does not
 * extend the window.
 *
 * <p>Memory is bounded: the map never holds more than {@code maxEntries} keys.
 * A new key that finds the map full first evicts expired windows, then
 * non-blocked ones, oldest first, in a batch down to about 90% of the cap.
 * Blocked entries are never evicted: if only those remain, the new key is
 * refused and its failure is not recorded.
 */
final class FailureWindows {

    private static final String UNKNOWN_ADDRESS = "unknown";

    /** A key's counter; {@code limit} is the one of its key kind. */
    record Window(int failures, int limit, Instant start, long sequence) {
    }

    private final Clock clock;
    private final Duration window;
    private final int maxEntries;

    private final ConcurrentHashMap<String, Window> windows = new ConcurrentHashMap<>();
    private final AtomicLong sequence = new AtomicLong();

    FailureWindows(Clock clock, Duration window, int maxEntries) {
        this.clock = clock;
        this.window = window;
        this.maxEntries = maxEntries;
    }

    /** Time left until a blocked key may be tried again; empty when allowed. */
    Optional<Duration> blockedFor(String key) {
        Window entry = windows.get(key);
        if (entry == null) {
            return Optional.empty();
        }
        if (expired(entry, clock.instant())) {
            windows.remove(key, entry);
            return Optional.empty();
        }
        return remaining(entry);
    }

    /** Whole seconds (at least one) until the window of a blocked counter closes. */
    Optional<Duration> remaining(Window entry) {
        if (entry == null) {
            return Optional.empty();
        }
        Instant now = clock.instant();
        if (!blocked(entry, now)) {
            return Optional.empty();
        }
        Duration left = Duration.between(now, entry.start().plus(window));
        long seconds = left.getSeconds() + (left.getNano() > 0 ? 1 : 0);
        return Optional.of(Duration.ofSeconds(Math.max(1, seconds)));
    }

    /** The counter after one more failure, opening a window when needed. */
    Window bumped(Window current, int limit, Instant now) {
        return current == null || expired(current, now)
                ? new Window(1, limit, now, sequence.incrementAndGet())
                : new Window(current.failures() + 1, limit, current.start(), current.sequence());
    }

    void recordFailure(String key, int limit) {
        Instant fastNow = clock.instant();
        // Only an existing key is bumped here, atomically: a key removed in
        // between is not re-inserted without the cap check below.
        if (windows.computeIfPresent(key, (k, current) -> bumped(current, limit, fastNow)) != null) {
            return;
        }
        // A new key takes a slot: make the room and take it under one lock, so
        // the map never goes past its cap.
        synchronized (this) {
            if (!windows.containsKey(key) && windows.size() >= maxEntries && !makeRoom()) {
                return;
            }
            Instant now = clock.instant();
            windows.compute(key, (k, current) -> bumped(current, limit, now));
        }
    }

    /**
     * Forgets the key's failures unless it is blocked: a success that got past
     * the check before the limit was reached must not release a live block.
     */
    void resetUnlessBlocked(String key) {
        Instant now = clock.instant();
        windows.computeIfPresent(key, (k, current) -> blocked(current, now) ? current : null);
    }

    /** Forgets the key, blocked or not. */
    void release(String key) {
        windows.remove(key);
    }

    /** Number of keys held (expired ones not yet evicted included). */
    int size() {
        return windows.size();
    }

    Set<String> keys() {
        return Set.copyOf(windows.keySet());
    }

    /**
     * Fixed-size part of a key: the SHA-256 (hex) of the value, so what a map
     * retains neither depends on the request size nor repeats a username.
     */
    static String sha256Hex(String value) {
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256")
                    .digest(value.getBytes(StandardCharsets.UTF_8));
            return HexFormat.of().formatHex(digest);
        } catch (NoSuchAlgorithmException ex) {
            // Every Java platform ships SHA-256.
            throw new IllegalStateException(ex);
        }
    }

    // The remote address comes from the servlet (an IP literal, at most 45
    // chars), not from a header or the body: bounded, kept as is.
    static String addressOrUnknown(String remoteAddress) {
        return remoteAddress == null || remoteAddress.isBlank() ? UNKNOWN_ADDRESS : remoteAddress;
    }

    static Optional<Duration> longest(Optional<Duration> first, Optional<Duration> second) {
        if (first.isEmpty()) {
            return second;
        }
        if (second.isEmpty()) {
            return first;
        }
        return first.get().compareTo(second.get()) >= 0 ? first : second;
    }

    private boolean expired(Window entry, Instant now) {
        return !now.isBefore(entry.start().plus(window));
    }

    /** A live window that holds its limit of failures. */
    private boolean blocked(Window entry, Instant now) {
        return !expired(entry, now) && entry.failures() >= entry.limit();
    }

    /**
     * Frees slots for a new key: expired windows first, then non-blocked ones,
     * oldest first, down to about 90% of the cap so the next failures do not
     * rescan a full map. Returns false when only blocked entries remain and
     * there is no room.
     */
    private boolean makeRoom() {
        Instant now = clock.instant();
        windows.entrySet().removeIf(entry -> expired(entry.getValue(), now));
        if (windows.size() < maxEntries) {
            return true;
        }
        int target = maxEntries - Math.max(1, maxEntries / 10);
        List<Map.Entry<String, Window>> evictable = new ArrayList<>();
        for (Map.Entry<String, Window> entry : windows.entrySet()) {
            if (!blocked(entry.getValue(), now)) {
                evictable.add(Map.entry(entry.getKey(), entry.getValue()));
            }
        }
        evictable.sort(Comparator.comparingLong(entry -> entry.getValue().sequence()));
        for (Map.Entry<String, Window> entry : evictable) {
            if (windows.size() <= target) {
                break;
            }
            windows.remove(entry.getKey(), entry.getValue());
        }
        return windows.size() < maxEntries;
    }
}
