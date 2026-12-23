package com.finora.api.common.web;

import static com.finora.api.common.web.FailureWindows.addressOrUnknown;
import static com.finora.api.common.web.FailureWindows.longest;
import static com.finora.api.common.web.FailureWindows.sha256Hex;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.atomic.AtomicReference;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * In-memory throttle of <em>failed</em> credential attempts on login and legacy
 * claim. Recovery has its own, {@link RecoveryThrottle}.
 *
 * <p>Windows, blocking and eviction are those of {@link FailureWindows}; a
 * caller cannot keep itself (or the owner of the username) locked out beyond
 * one window. Keys:
 * <ul>
 *   <li>login: the SHA-256 digest of the normalized username and the remote
 *       address, counted separately;</li>
 *   <li>claim: one global key (there is a single pending legacy account and
 *       no authenticated user) and the remote address.</li>
 * </ul>
 *
 * <p><b>A blocked key stays blocked for its whole window, whatever the traffic
 * on other keys.</b> Expiry is the way out, with one deliberate exception: an
 * account recovery releases the login block of its own username
 * ({@link #releaseLogin}). A login success only resets a username that is not
 * blocked, and the claim global key lives in its own field outside the
 * evictable map.
 *
 * <p>State is per instance and lost on restart. The map never holds more than
 * {@code maxEntries} keys (the claim global key is one extra fixed slot). Time
 * comes from the injected {@link Clock}. Checking and recording are separate
 * steps, so requests that are already past the check when the limit is reached
 * can overshoot it by at most the number of in-flight requests.
 */
@Component
public class LoginThrottle {

    public static final int DEFAULT_MAX_FAILURES_PER_USERNAME = 10;
    public static final int DEFAULT_MAX_FAILURES_PER_ADDRESS = 50;
    public static final int DEFAULT_CLAIM_MAX_FAILURES = 10;
    public static final String DEFAULT_WINDOW = "PT15M";
    public static final int DEFAULT_MAX_ENTRIES = 10_000;

    private final Clock clock;
    private final int maxFailuresPerUsername;
    private final int maxFailuresPerAddress;
    private final int claimMaxFailures;

    private final FailureWindows windows;
    /** Outside {@link #windows}: no flood of other keys can evict it. */
    private final AtomicReference<FailureWindows.Window> claimGlobal = new AtomicReference<>();

    public LoginThrottle(
            Clock clock,
            @Value("${finora.security.login-throttle.max-failures-per-username:"
                    + DEFAULT_MAX_FAILURES_PER_USERNAME + "}") int maxFailuresPerUsername,
            @Value("${finora.security.login-throttle.max-failures-per-address:"
                    + DEFAULT_MAX_FAILURES_PER_ADDRESS + "}") int maxFailuresPerAddress,
            @Value("${finora.security.login-throttle.claim-max-failures:"
                    + DEFAULT_CLAIM_MAX_FAILURES + "}") int claimMaxFailures,
            @Value("${finora.security.login-throttle.window:" + DEFAULT_WINDOW + "}") Duration window,
            @Value("${finora.security.login-throttle.max-entries:"
                    + DEFAULT_MAX_ENTRIES + "}") int maxEntries) {
        this.clock = clock;
        this.maxFailuresPerUsername = maxFailuresPerUsername;
        this.maxFailuresPerAddress = maxFailuresPerAddress;
        this.claimMaxFailures = claimMaxFailures;
        this.windows = new FailureWindows(clock, window, maxEntries);
    }

    /** Time left until the login attempt may be tried again; empty when allowed. */
    public Optional<Duration> loginBlockedFor(String normalizedUsername, String remoteAddress) {
        return longest(
                windows.blockedFor(usernameKey(normalizedUsername)),
                windows.blockedFor(loginAddressKey(remoteAddress)));
    }

    public void recordLoginFailure(String normalizedUsername, String remoteAddress) {
        windows.recordFailure(usernameKey(normalizedUsername), maxFailuresPerUsername);
        windows.recordFailure(loginAddressKey(remoteAddress), maxFailuresPerAddress);
    }

    /**
     * Resets the username counter only: the address counter keeps its
     * failures. A blocked username is left alone.
     */
    public void recordLoginSuccess(String normalizedUsername) {
        windows.resetUnlessBlocked(usernameKey(normalizedUsername));
    }

    /**
     * Lifts the login block of a username whose owner has just proved the
     * recovery code. Address counters are untouched.
     */
    public void releaseLogin(String normalizedUsername) {
        windows.release(usernameKey(normalizedUsername));
    }

    public Optional<Duration> claimBlockedFor(String remoteAddress) {
        return longest(
                windows.remaining(claimGlobal.get()),
                windows.blockedFor(claimAddressKey(remoteAddress)));
    }

    public void recordClaimFailure(String remoteAddress) {
        Instant now = clock.instant();
        claimGlobal.updateAndGet(current -> windows.bumped(current, claimMaxFailures, now));
        windows.recordFailure(claimAddressKey(remoteAddress), claimMaxFailures);
    }

    /** Number of keys in the evictable map (expired ones not yet evicted included). */
    public int size() {
        return windows.size();
    }

    /** Snapshot of the stored keys, for tests that check what the map retains. */
    Set<String> keys() {
        return windows.keys();
    }

    private static String usernameKey(String normalizedUsername) {
        return "login:username:" + sha256Hex(normalizedUsername);
    }

    private static String loginAddressKey(String remoteAddress) {
        return "login:address:" + addressOrUnknown(remoteAddress);
    }

    private static String claimAddressKey(String remoteAddress) {
        return "claim:address:" + addressOrUnknown(remoteAddress);
    }
}
