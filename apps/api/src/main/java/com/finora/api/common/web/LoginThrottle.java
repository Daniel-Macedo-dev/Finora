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
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicReference;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * In-memory throttle of <em>failed</em> credential attempts on the public
 * auth endpoints (login and legacy claim).
 *
 * <p>Each key owns a fixed window that opens at its first failure and closes
 * {@code window} later; once a key holds its limit of failures the key is
 * blocked until the window closes. Checking a blocked key does not count and
 * does not extend the window, so a blocked caller cannot keep itself (or the
 * owner of the e-mail) locked out beyond one window. Keys:
 * <ul>
 *   <li>login: the SHA-256 digest of the normalized e-mail and the remote
 *       address, counted separately;</li>
 *   <li>claim: one global key (there is a single pending legacy account and
 *       no authenticated user) and the remote address.</li>
 * </ul>
 *
 * <p><b>A blocked key stays blocked for its whole window, whatever the traffic
 * on other keys.</b> Nothing releases a live block early: expiry is the only
 * way out, eviction never touches a blocked entry, a success only resets an
 * e-mail that is not blocked, and the claim global key lives in its own field
 * outside the evictable map.
 *
 * <p>State is per instance and lost on restart. Memory is bounded: the map
 * never holds more than {@code maxEntries} keys (the claim global key is one
 * extra fixed slot). A new key that finds the map full first evicts expired
 * windows, then non-blocked ones, oldest first, in a batch down to about 90%
 * of the cap. If only blocked entries remain, the new key is refused: its
 * failure is not recorded. Time comes from the injected {@link Clock}.
 * Checking and recording are separate steps, so requests that are already past
 * the check when the limit is reached can overshoot it by at most the number
 * of in-flight requests.
 */
@Component
public class LoginThrottle {

    public static final int DEFAULT_MAX_FAILURES_PER_EMAIL = 10;
    public static final int DEFAULT_MAX_FAILURES_PER_ADDRESS = 50;
    public static final int DEFAULT_CLAIM_MAX_FAILURES = 10;
    public static final String DEFAULT_WINDOW = "PT15M";
    public static final int DEFAULT_MAX_ENTRIES = 10_000;

    private static final String UNKNOWN_ADDRESS = "unknown";

    /** A key's counter; {@code limit} is the one of its key kind. */
    private record Window(int failures, int limit, Instant start, long sequence) {
    }

    private final Clock clock;
    private final int maxFailuresPerEmail;
    private final int maxFailuresPerAddress;
    private final int claimMaxFailures;
    private final Duration window;
    private final int maxEntries;

    private final ConcurrentHashMap<String, Window> windows = new ConcurrentHashMap<>();
    /** Outside {@link #windows}: no flood of other keys can evict it. */
    private final AtomicReference<Window> claimGlobal = new AtomicReference<>();
    private final AtomicLong sequence = new AtomicLong();

    public LoginThrottle(
            Clock clock,
            @Value("${finora.security.login-throttle.max-failures-per-email:"
                    + DEFAULT_MAX_FAILURES_PER_EMAIL + "}") int maxFailuresPerEmail,
            @Value("${finora.security.login-throttle.max-failures-per-address:"
                    + DEFAULT_MAX_FAILURES_PER_ADDRESS + "}") int maxFailuresPerAddress,
            @Value("${finora.security.login-throttle.claim-max-failures:"
                    + DEFAULT_CLAIM_MAX_FAILURES + "}") int claimMaxFailures,
            @Value("${finora.security.login-throttle.window:" + DEFAULT_WINDOW + "}") Duration window,
            @Value("${finora.security.login-throttle.max-entries:"
                    + DEFAULT_MAX_ENTRIES + "}") int maxEntries) {
        this.clock = clock;
        this.maxFailuresPerEmail = maxFailuresPerEmail;
        this.maxFailuresPerAddress = maxFailuresPerAddress;
        this.claimMaxFailures = claimMaxFailures;
        this.window = window;
        this.maxEntries = maxEntries;
    }

    /** Time left until the login attempt may be tried again; empty when allowed. */
    public Optional<Duration> loginBlockedFor(String normalizedEmail, String remoteAddress) {
        return longest(
                blockedFor(emailKey(normalizedEmail)),
                blockedFor(loginAddressKey(remoteAddress)));
    }

    public void recordLoginFailure(String normalizedEmail, String remoteAddress) {
        recordFailure(emailKey(normalizedEmail), maxFailuresPerEmail);
        recordFailure(loginAddressKey(remoteAddress), maxFailuresPerAddress);
    }

    /**
     * Resets the e-mail counter only: the address counter keeps its failures.
     * A blocked e-mail is left alone: a success that got past the check before
     * the limit was reached must not release a live block.
     */
    public void recordLoginSuccess(String normalizedEmail) {
        Instant now = clock.instant();
        windows.computeIfPresent(emailKey(normalizedEmail),
                (key, current) -> blocked(current, now) ? current : null);
    }

    public Optional<Duration> claimBlockedFor(String remoteAddress) {
        return longest(
                remaining(claimGlobal.get()),
                blockedFor(claimAddressKey(remoteAddress)));
    }

    public void recordClaimFailure(String remoteAddress) {
        Instant now = clock.instant();
        claimGlobal.updateAndGet(current -> bumped(current, claimMaxFailures, now));
        recordFailure(claimAddressKey(remoteAddress), claimMaxFailures);
    }

    /** Number of keys in the evictable map (expired ones not yet evicted included). */
    public int size() {
        return windows.size();
    }

    /** Snapshot of the stored keys, for tests that check what the map retains. */
    java.util.Set<String> keys() {
        return java.util.Set.copyOf(windows.keySet());
    }

    /**
     * Fixed-size key: the SHA-256 (hex) of the normalized e-mail, never the
     * e-mail itself, so what the map retains does not depend on request size.
     */
    private static String emailKey(String normalizedEmail) {
        return "login:email:" + sha256Hex(normalizedEmail);
    }

    // The remote address comes from the servlet (an IP literal, at most 45
    // chars), not from a header or the body: bounded, kept as is.
    private static String loginAddressKey(String remoteAddress) {
        return "login:address:" + addressOrUnknown(remoteAddress);
    }

    private static String claimAddressKey(String remoteAddress) {
        return "claim:address:" + addressOrUnknown(remoteAddress);
    }

    private static String sha256Hex(String value) {
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256")
                    .digest(value.getBytes(StandardCharsets.UTF_8));
            return HexFormat.of().formatHex(digest);
        } catch (NoSuchAlgorithmException ex) {
            // Every Java platform ships SHA-256.
            throw new IllegalStateException(ex);
        }
    }

    private static String addressOrUnknown(String remoteAddress) {
        return remoteAddress == null || remoteAddress.isBlank() ? UNKNOWN_ADDRESS : remoteAddress;
    }

    private static Optional<Duration> longest(Optional<Duration> first, Optional<Duration> second) {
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

    /** Whole seconds (at least one) until the window of a blocked key closes. */
    private Optional<Duration> remaining(Window entry) {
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

    private Optional<Duration> blockedFor(String key) {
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

    private Window bumped(Window current, int limit, Instant now) {
        return current == null || expired(current, now)
                ? new Window(1, limit, now, sequence.incrementAndGet())
                : new Window(current.failures() + 1, limit, current.start(), current.sequence());
    }

    private void recordFailure(String key, int limit) {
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
     * Frees slots for a new key: expired windows first, then non-blocked ones,
     * oldest first, down to about 90% of the cap so the next failures do not
     * rescan a full map. Blocked entries are never evicted. Returns false when
     * only blocked entries remain and there is no room.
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
