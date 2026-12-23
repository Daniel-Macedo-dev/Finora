package com.finora.api.common.web;

import static com.finora.api.common.web.FailureWindows.addressOrUnknown;
import static com.finora.api.common.web.FailureWindows.longest;
import static com.finora.api.common.web.FailureWindows.sha256Hex;

import java.time.Clock;
import java.time.Duration;
import java.util.Optional;
import java.util.Set;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * Throttle of failed account recoveries: the limits, window and eviction of
 * {@link LoginThrottle}, in a map of its own, so a flood against one of the two
 * endpoints can neither block nor evict the counters of the other.
 */
@Component
public class RecoveryThrottle {

    private final int maxFailuresPerUsername;
    private final int maxFailuresPerAddress;
    private final FailureWindows windows;

    public RecoveryThrottle(
            Clock clock,
            @Value("${finora.security.login-throttle.max-failures-per-username:"
                    + LoginThrottle.DEFAULT_MAX_FAILURES_PER_USERNAME + "}")
            int maxFailuresPerUsername,
            @Value("${finora.security.login-throttle.max-failures-per-address:"
                    + LoginThrottle.DEFAULT_MAX_FAILURES_PER_ADDRESS + "}")
            int maxFailuresPerAddress,
            @Value("${finora.security.login-throttle.window:" + LoginThrottle.DEFAULT_WINDOW + "}")
            Duration window,
            @Value("${finora.security.login-throttle.max-entries:"
                    + LoginThrottle.DEFAULT_MAX_ENTRIES + "}") int maxEntries) {
        this.maxFailuresPerUsername = maxFailuresPerUsername;
        this.maxFailuresPerAddress = maxFailuresPerAddress;
        this.windows = new FailureWindows(clock, window, maxEntries);
    }

    /** Time left until a recovery may be tried again; empty when allowed. */
    public Optional<Duration> blockedFor(String normalizedUsername, String remoteAddress) {
        return longest(
                windows.blockedFor(usernameKey(normalizedUsername)),
                windows.blockedFor(addressKey(remoteAddress)));
    }

    public void recordFailure(String normalizedUsername, String remoteAddress) {
        windows.recordFailure(usernameKey(normalizedUsername), maxFailuresPerUsername);
        windows.recordFailure(addressKey(remoteAddress), maxFailuresPerAddress);
    }

    /** Resets the username counter unless it is blocked; never the address one. */
    public void recordSuccess(String normalizedUsername) {
        windows.resetUnlessBlocked(usernameKey(normalizedUsername));
    }

    public int size() {
        return windows.size();
    }

    /** Snapshot of the stored keys, for tests that check what the map retains. */
    Set<String> keys() {
        return windows.keys();
    }

    private static String usernameKey(String normalizedUsername) {
        return "recover:username:" + sha256Hex(normalizedUsername);
    }

    private static String addressKey(String remoteAddress) {
        return "recover:address:" + addressOrUnknown(remoteAddress);
    }
}
