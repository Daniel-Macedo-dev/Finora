package com.finora.api.common.web;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicLong;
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
 *   <li>login: the normalized e-mail and the remote address, counted
 *       separately;</li>
 *   <li>claim: one global key (there is a single pending legacy account and
 *       no authenticated user) and the remote address.</li>
 * </ul>
 *
 * <p>State is per instance and lost on restart. Memory is bounded: the map
 * never holds more than {@code maxEntries} keys; when it overflows, expired
 * windows go first and then the oldest ones. Time comes from the injected
 * {@link Clock}. Checking and recording are separate steps, so requests that
 * are already past the check when the limit is reached can overshoot it by at
 * most the number of in-flight requests.
 */
@Component
public class LoginThrottle {

    public static final int DEFAULT_MAX_FAILURES_PER_EMAIL = 10;
    public static final int DEFAULT_MAX_FAILURES_PER_ADDRESS = 50;
    public static final int DEFAULT_CLAIM_MAX_FAILURES = 10;
    public static final String DEFAULT_WINDOW = "PT15M";
    public static final int DEFAULT_MAX_ENTRIES = 10_000;

    private static final String CLAIM_GLOBAL_KEY = "claim:global";
    private static final String UNKNOWN_ADDRESS = "unknown";

    private record Window(int failures, Instant start, long sequence) {
    }

    private final Clock clock;
    private final int maxFailuresPerEmail;
    private final int maxFailuresPerAddress;
    private final int claimMaxFailures;
    private final Duration window;
    private final int maxEntries;

    private final ConcurrentHashMap<String, Window> windows = new ConcurrentHashMap<>();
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
                blockedFor(emailKey(normalizedEmail), maxFailuresPerEmail),
                blockedFor(loginAddressKey(remoteAddress), maxFailuresPerAddress));
    }

    public void recordLoginFailure(String normalizedEmail, String remoteAddress) {
        recordFailure(emailKey(normalizedEmail));
        recordFailure(loginAddressKey(remoteAddress));
    }

    /** Resets the e-mail counter only: the address counter keeps its failures. */
    public void recordLoginSuccess(String normalizedEmail) {
        windows.remove(emailKey(normalizedEmail));
    }

    public Optional<Duration> claimBlockedFor(String remoteAddress) {
        return longest(
                blockedFor(CLAIM_GLOBAL_KEY, claimMaxFailures),
                blockedFor(claimAddressKey(remoteAddress), claimMaxFailures));
    }

    public void recordClaimFailure(String remoteAddress) {
        recordFailure(CLAIM_GLOBAL_KEY);
        recordFailure(claimAddressKey(remoteAddress));
    }

    /** Number of live keys (expired ones not yet evicted included). */
    public int size() {
        return windows.size();
    }

    private static String emailKey(String normalizedEmail) {
        return "login:email:" + normalizedEmail;
    }

    private static String loginAddressKey(String remoteAddress) {
        return "login:address:" + addressOrUnknown(remoteAddress);
    }

    private static String claimAddressKey(String remoteAddress) {
        return "claim:address:" + addressOrUnknown(remoteAddress);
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

    private Optional<Duration> blockedFor(String key, int limit) {
        Window entry = windows.get(key);
        if (entry == null) {
            return Optional.empty();
        }
        Instant now = clock.instant();
        if (expired(entry, now)) {
            windows.remove(key, entry);
            return Optional.empty();
        }
        if (entry.failures() < limit) {
            return Optional.empty();
        }
        Duration left = Duration.between(now, entry.start().plus(window));
        long seconds = left.getSeconds() + (left.getNano() > 0 ? 1 : 0);
        return Optional.of(Duration.ofSeconds(Math.max(1, seconds)));
    }

    private void recordFailure(String key) {
        Instant now = clock.instant();
        windows.compute(key, (k, current) -> current == null || expired(current, now)
                ? new Window(1, now, sequence.incrementAndGet())
                : new Window(current.failures() + 1, current.start(), current.sequence()));
        if (windows.size() > maxEntries) {
            trim(now);
        }
    }

    /** Back under the cap: expired windows first, then the oldest ones. */
    private synchronized void trim(Instant now) {
        if (windows.size() <= maxEntries) {
            return;
        }
        windows.entrySet().removeIf(entry -> expired(entry.getValue(), now));
        while (windows.size() > maxEntries) {
            Map.Entry<String, Window> oldest = null;
            for (Map.Entry<String, Window> entry : windows.entrySet()) {
                if (oldest == null || entry.getValue().sequence() < oldest.getValue().sequence()) {
                    oldest = entry;
                }
            }
            if (oldest == null) {
                return;
            }
            windows.remove(oldest.getKey(), oldest.getValue());
        }
    }
}
