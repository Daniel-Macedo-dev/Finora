package com.finora.api.common.web;

import static org.assertj.core.api.Assertions.assertThat;

import com.finora.api.common.MutableClock;
import java.time.Duration;
import java.time.Instant;
import java.util.Optional;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

class LoginThrottleTest {

    private static final Duration WINDOW = Duration.ofMinutes(15);

    private MutableClock clock;
    private LoginThrottle throttle;

    @BeforeEach
    void setUp() {
        clock = new MutableClock(Instant.parse("2026-12-01T10:00:00Z"));
        throttle = new LoginThrottle(clock, 10, 50, 10, WINDOW, 1000);
    }

    private void failLogins(String email, String address, int times) {
        for (int i = 0; i < times; i++) {
            throttle.recordLoginFailure(email, address);
        }
    }

    @Test
    void aUsernameIsBlockedOnlyAfterTheTenthFailure() {
        failLogins("a@x.com", "10.0.0.1", 9);
        assertThat(throttle.loginBlockedFor("a@x.com", "10.0.0.1")).isEmpty();

        throttle.recordLoginFailure("a@x.com", "10.0.0.1");

        assertThat(throttle.loginBlockedFor("a@x.com", "10.0.0.1")).isPresent();
    }

    @Test
    void theUsernameLimitDoesNotBlockAnotherUsernameFromAnotherAddress() {
        failLogins("a@x.com", "10.0.0.1", 10);

        assertThat(throttle.loginBlockedFor("a@x.com", "10.0.0.1")).isPresent();
        assertThat(throttle.loginBlockedFor("b@x.com", "10.0.0.2")).isEmpty();
    }

    @Test
    void theUsernameKeyBlocksTheSameUsernameFromAnyAddress() {
        failLogins("a@x.com", "10.0.0.1", 10);

        assertThat(throttle.loginBlockedFor("a@x.com", "10.0.0.99")).isPresent();
    }

    @Test
    void failuresSpreadOverManyUsernamesHitTheAddressLimit() {
        for (int i = 0; i < 49; i++) {
            throttle.recordLoginFailure("user" + i + "@x.com", "10.0.0.1");
        }
        assertThat(throttle.loginBlockedFor("novo@x.com", "10.0.0.1")).isEmpty();

        throttle.recordLoginFailure("user49@x.com", "10.0.0.1");

        assertThat(throttle.loginBlockedFor("novo@x.com", "10.0.0.1")).isPresent();
        assertThat(throttle.loginBlockedFor("novo@x.com", "10.0.0.2")).isEmpty();
    }

    @Test
    void retryAfterIsTheTimeLeftInTheWindowRoundedUpToWholeSeconds() {
        failLogins("a@x.com", "10.0.0.1", 10);
        clock.advance(Duration.ofMinutes(5).plusMillis(500));

        Optional<Duration> retry = throttle.loginBlockedFor("a@x.com", "10.0.0.1");

        // 15 min - 5 min 0.5 s = 9 min 59.5 s -> 10 min
        assertThat(retry).contains(Duration.ofMinutes(10));
    }

    @Test
    void retryAfterIsNeverBelowOneSecond() {
        failLogins("a@x.com", "10.0.0.1", 10);
        clock.advance(WINDOW.minusMillis(1));

        assertThat(throttle.loginBlockedFor("a@x.com", "10.0.0.1"))
                .hasValueSatisfying(d -> assertThat(d).isEqualTo(Duration.ofSeconds(1)));
    }

    @Test
    void theBlockEndsWhenTheWindowPasses() {
        failLogins("a@x.com", "10.0.0.1", 10);
        clock.advance(WINDOW.minusSeconds(1));
        assertThat(throttle.loginBlockedFor("a@x.com", "10.0.0.1")).isPresent();

        clock.advance(Duration.ofSeconds(1));

        assertThat(throttle.loginBlockedFor("a@x.com", "10.0.0.1")).isEmpty();
    }

    @Test
    void failuresOutsideTheWindowDoNotAccumulate() {
        failLogins("a@x.com", "10.0.0.1", 9);
        clock.advance(WINDOW);

        failLogins("a@x.com", "10.0.0.1", 9);

        assertThat(throttle.loginBlockedFor("a@x.com", "10.0.0.1")).isEmpty();
    }

    @Test
    void blockedAttemptsDoNotExtendTheWindow() {
        failLogins("a@x.com", "10.0.0.1", 10);
        clock.advance(Duration.ofMinutes(10));
        // An attacker (or the owner) keeps trying while blocked: the checks
        // do not push the release time further away.
        assertThat(throttle.loginBlockedFor("a@x.com", "10.0.0.1")).isPresent();
        clock.advance(Duration.ofMinutes(5));

        assertThat(throttle.loginBlockedFor("a@x.com", "10.0.0.1")).isEmpty();
    }

    @Test
    void aSuccessfulLoginResetsTheUsernameCounterButNotTheAddressCounter() {
        failLogins("a@x.com", "10.0.0.1", 9);

        throttle.recordLoginSuccess("a@x.com");
        failLogins("a@x.com", "10.0.0.1", 9);

        // 18 failures in total, but the username counter restarted after the success.
        assertThat(throttle.loginBlockedFor("a@x.com", "10.0.0.1")).isEmpty();
        // The address counter kept all 18: 32 more failures reach its 50.
        for (int i = 0; i < 31; i++) {
            throttle.recordLoginFailure("u" + i + "@x.com", "10.0.0.1");
        }
        assertThat(throttle.loginBlockedFor("novo@x.com", "10.0.0.1")).isEmpty();
        throttle.recordLoginFailure("ultimo@x.com", "10.0.0.1");
        assertThat(throttle.loginBlockedFor("novo@x.com", "10.0.0.1")).isPresent();
    }

    @Test
    void claimIsBlockedByTheGlobalKeyFromAnyAddress() {
        for (int i = 0; i < 10; i++) {
            throttle.recordClaimFailure("10.0.1." + i);
        }

        assertThat(throttle.claimBlockedFor("10.0.1.200")).isPresent();
    }

    @Test
    void claimIsBlockedByTheAddressKeyAloneOnceTheGlobalWindowHasClosed() {
        // The global window opens at the first claim failure from anywhere...
        throttle.recordClaimFailure("10.0.1.200");
        clock.advance(Duration.ofMinutes(14));
        // ...and the address window of 10.0.1.1 opens 14 minutes later.
        for (int i = 0; i < 9; i++) {
            throttle.recordClaimFailure("10.0.1.1");
        }
        assertThat(throttle.claimBlockedFor("10.0.1.1")).isPresent(); // global: 10 failures
        throttle.recordClaimFailure("10.0.1.1"); // the address key reaches its own 10

        // Global window closed; the address window (opened at +14 min) is still open.
        clock.advance(Duration.ofMinutes(1).plusSeconds(1));

        assertThat(throttle.claimBlockedFor("10.0.1.1")).isPresent();
        assertThat(throttle.claimBlockedFor("10.0.1.77")).isEmpty();
    }

    @Test
    void theGlobalClaimKeyExpiresWithItsWindow() {
        for (int i = 0; i < 10; i++) {
            throttle.recordClaimFailure("10.0.1." + i);
        }
        assertThat(throttle.claimBlockedFor("10.0.1.200")).isPresent();

        clock.advance(WINDOW);

        assertThat(throttle.claimBlockedFor("10.0.1.200")).isEmpty();
    }

    @Test
    void aFloodOfOneFailureKeysNeverReleasesABlockedKey() {
        LoginThrottle small = new LoginThrottle(clock, 10, 50, 10, WINDOW, 20);
        for (int i = 0; i < 10; i++) {
            small.recordClaimFailure("10.0.1." + i);
            small.recordLoginFailure("victim@x.com", "10.9.9.9");
        }
        assertThat(small.claimBlockedFor("10.0.1.200")).isPresent();
        assertThat(small.loginBlockedFor("victim@x.com", "10.8.8.8")).isPresent();

        // 200 addresses x 50 e-mails: far more keys than the map can hold.
        for (int i = 0; i < 500; i++) {
            small.recordLoginFailure("flood" + i + "@x.com", "10.1." + (i / 250) + "." + (i % 250));
        }

        assertThat(small.claimBlockedFor("10.0.1.200")).isPresent();
        assertThat(small.loginBlockedFor("victim@x.com", "10.8.8.8")).isPresent();
        assertThat(small.size()).isLessThanOrEqualTo(20);
    }

    @Test
    void blockedKeysKeepTheirWholeWindowUnderAFloodAndThenRelease() {
        LoginThrottle small = new LoginThrottle(clock, 10, 50, 10, WINDOW, 20);
        failLoginsOn(small, "victim@x.com", "10.9.9.9", 10);
        clock.advance(WINDOW.minusSeconds(1));
        for (int i = 0; i < 500; i++) {
            small.recordLoginFailure("flood" + i + "@x.com", "10.1." + (i / 250) + "." + (i % 250));
        }
        assertThat(small.loginBlockedFor("victim@x.com", "10.8.8.8")).isPresent();

        clock.advance(Duration.ofSeconds(1));

        assertThat(small.loginBlockedFor("victim@x.com", "10.8.8.8")).isEmpty();
    }

    @Test
    void aSuccessThatRacedPastTheCheckDoesNotReleaseABlockedUsername() {
        failLogins("a@x.com", "10.0.0.1", 10);

        throttle.recordLoginSuccess("a@x.com");

        assertThat(throttle.loginBlockedFor("a@x.com", "10.0.0.2")).isPresent();
    }

    private void failLoginsOn(LoginThrottle target, String email, String address, int times) {
        for (int i = 0; i < times; i++) {
            target.recordLoginFailure(email, address);
        }
    }

    @Test
    void claimAndLoginCountersAreIndependent() {
        failLogins("a@x.com", "10.0.0.1", 10);
        assertThat(throttle.claimBlockedFor("10.0.0.1")).isEmpty();

        for (int i = 0; i < 10; i++) {
            throttle.recordClaimFailure("10.0.0.2");
        }
        assertThat(throttle.loginBlockedFor("b@x.com", "10.0.0.2")).isEmpty();
    }

    @Test
    void aLoginSuccessDoesNotResetTheClaimCounters() {
        for (int i = 0; i < 10; i++) {
            throttle.recordClaimFailure("10.0.1.1");
        }

        throttle.recordLoginSuccess("a@x.com");

        assertThat(throttle.claimBlockedFor("10.0.1.1")).isPresent();
    }

    @Test
    void theMapNeverGrowsPastItsCap() {
        LoginThrottle small = new LoginThrottle(clock, 10, 50, 10, WINDOW, 20);

        for (int i = 0; i < 500; i++) {
            small.recordLoginFailure("user" + i + "@x.com", "10.0." + (i / 250) + "." + (i % 250));
        }

        assertThat(small.size()).isLessThanOrEqualTo(20);
    }

    @Test
    void whenFullExpiredEntriesAreEvictedBeforeLiveOnes() {
        LoginThrottle small = new LoginThrottle(clock, 2, 50, 10, WINDOW, 4);
        // Two keys (email + address) per failure: "old" fills two slots.
        small.recordLoginFailure("old@x.com", "10.0.0.1");
        small.recordLoginFailure("old@x.com", "10.0.0.1");
        clock.advance(WINDOW);
        // "live" entries are created after "old" expired.
        small.recordLoginFailure("live@x.com", "10.0.0.2");
        small.recordLoginFailure("live@x.com", "10.0.0.2");
        // A new key now needs room: the two expired slots go first.
        small.recordLoginFailure("other@x.com", "10.0.0.3");

        assertThat(small.size()).isLessThanOrEqualTo(4);
        assertThat(small.loginBlockedFor("live@x.com", "10.0.0.2")).isPresent();
    }

    @Test
    void whenFullAndNothingExpiredTheOldestNonBlockedEntryGoesFirstAndBlockedNever() {
        LoginThrottle small = new LoginThrottle(clock, 2, 50, 10, WINDOW, 4);
        // The oldest entries of all are a blocked e-mail and its address.
        failLoginsOn(small, "blocked@x.com", "10.0.0.1", 2); // 2 entries, e-mail blocked
        clock.advance(Duration.ofSeconds(1));
        small.recordLoginFailure("young@x.com", "10.0.0.2"); // 4 entries, full
        clock.advance(Duration.ofSeconds(1));

        small.recordLoginFailure("newest@x.com", "10.0.0.3"); // needs room

        assertThat(small.size()).isLessThanOrEqualTo(4);
        // The oldest entry overall is blocked, so it stays...
        assertThat(small.loginBlockedFor("blocked@x.com", "10.0.0.9")).isPresent();
        // ...the newest non-blocked ones survived (a second failure blocks them)...
        small.recordLoginFailure("newest@x.com", "10.0.0.3");
        assertThat(small.loginBlockedFor("newest@x.com", "10.0.0.9")).isPresent();
        // ...and the oldest non-blocked one was dropped: its count restarted.
        small.recordLoginFailure("young@x.com", "10.0.0.2");
        assertThat(small.loginBlockedFor("young@x.com", "10.0.0.9")).isEmpty();
    }

    @Test
    void whenOnlyBlockedEntriesRemainNewKeysAreRefusedAndTheMapStaysInsideItsCap() {
        LoginThrottle small = new LoginThrottle(clock, 2, 2, 10, WINDOW, 4);
        failLoginsOn(small, "a@x.com", "10.0.0.1", 2); // e-mail + address, both blocked
        failLoginsOn(small, "b@x.com", "10.0.0.2", 2); // 4 entries, all blocked

        failLoginsOn(small, "c@x.com", "10.0.0.3", 5);

        assertThat(small.size()).isEqualTo(4);
        // The refused key was not recorded: it never reached its limit.
        assertThat(small.loginBlockedFor("c@x.com", "10.0.0.3")).isEmpty();
        assertThat(small.loginBlockedFor("a@x.com", "10.0.0.9")).isPresent();
        assertThat(small.loginBlockedFor("b@x.com", "10.0.0.9")).isPresent();
    }

    @Test
    void anOverflowFreesRoomInABatchInsteadOfOneEntryPerFailure() {
        LoginThrottle small = new LoginThrottle(clock, 10, 50, 10, WINDOW, 100);
        for (int i = 0; i < 50; i++) {
            small.recordLoginFailure("u" + i + "@x.com", "10.0.0." + i); // 100 entries
        }
        assertThat(small.size()).isEqualTo(100);

        small.recordLoginFailure("overflow@x.com", "10.0.1.1");
        int afterOverflow = small.size();
        assertThat(afterOverflow).isLessThanOrEqualTo(95);

        // Room is left for the next failures: no eviction on each one.
        for (int i = 0; i < 3; i++) {
            small.recordLoginFailure("next" + i + "@x.com", "10.0.2." + i);
        }
        assertThat(small.size()).isEqualTo(afterOverflow + 6);
    }

    @Test
    void everyStoredKeyIsFixedSizeWhateverTheUsernameLength() {
        String shortName = "a".repeat(10);
        String longName = "b".repeat(100_000);

        throttle.recordLoginFailure(shortName, "10.0.0.1");
        throttle.recordLoginFailure(longName, "10.0.0.1");
        throttle.recordLoginFailure(longName + "c", "10.0.0.1");

        java.util.Set<String> usernameKeys = throttle.keys().stream()
                .filter(key -> key.startsWith("login:username:"))
                .collect(java.util.stream.Collectors.toSet());
        assertThat(usernameKeys).hasSize(3);
        // "login:username:" + SHA-256 in hex; lengths and flags only, so a
        // failure never prints a 100 KB key.
        assertThat(usernameKeys.stream().map(String::length).distinct().toList())
                .containsExactly("login:username:".length() + 64);
        assertThat(usernameKeys.stream().anyMatch(key -> key.contains(shortName))).isFalse();
        assertThat(usernameKeys.stream().anyMatch(key -> key.contains("bbbbbbbb"))).isFalse();
    }

    @Test
    void releasingTheLoginBlockClearsThatUsernameOnlyAndNeverAnAddress() {
        failLogins("a@x.com", "10.0.0.1", 10);
        failLogins("b@x.com", "10.0.0.2", 10);
        for (int i = 0; i < 40; i++) {
            throttle.recordLoginFailure("u" + i + "@x.com", "10.0.0.1");
        }

        throttle.releaseLogin("a@x.com");

        assertThat(throttle.loginBlockedFor("a@x.com", "10.0.0.9")).isEmpty();
        assertThat(throttle.loginBlockedFor("a@x.com", "10.0.0.1")).isPresent();
        assertThat(throttle.loginBlockedFor("b@x.com", "10.0.0.9")).isPresent();
    }

    @Test
    void recoveryKeysAreDigestsAndItsOwnAddresses() {
        RecoveryThrottle recovery = new RecoveryThrottle(clock, 10, 50, WINDOW, 1000);
        String name = "segredo".repeat(1_000);

        recovery.recordFailure(name, "10.0.0.1");

        assertThat(recovery.keys()).hasSize(2).contains("recover:address:10.0.0.1");
        assertThat(recovery.keys()).filteredOn(key -> key.startsWith("recover:username:"))
                .singleElement()
                .satisfies(key -> assertThat(key)
                        .hasSize("recover:username:".length() + 64)
                        .doesNotContain("segredo"));
        assertThat(throttle.keys()).isEmpty();
    }

    @Test
    void blockingAndResetStillWorkWithDigestKeysForLongUsernames() {
        String longName = "c".repeat(100_000);
        failLogins(longName, "10.0.0.1", 10);

        assertThat(throttle.loginBlockedFor(longName, "10.0.0.2")).isPresent();
        assertThat(throttle.loginBlockedFor(longName + "d", "10.0.0.2")).isEmpty();

        String other = "d".repeat(5_000);
        failLogins(other, "10.0.0.3", 9);
        throttle.recordLoginSuccess(other);
        failLogins(other, "10.0.0.3", 9);
        assertThat(throttle.loginBlockedFor(other, "10.0.0.4")).isEmpty();
    }

    @Test
    void concurrentFailuresAreAllCounted() throws Exception {
        int threads = 8;
        int perThread = 6; // 48 failures in total on one address
        ExecutorService pool = Executors.newFixedThreadPool(threads);
        CountDownLatch go = new CountDownLatch(1);
        try {
            for (int t = 0; t < threads; t++) {
                int id = t;
                pool.submit(() -> {
                    go.await();
                    for (int i = 0; i < perThread; i++) {
                        throttle.recordLoginFailure("t" + id + "-" + i + "@x.com", "10.0.0.1");
                    }
                    return null;
                });
            }
            go.countDown();
        } finally {
            pool.shutdown();
            assertThat(pool.awaitTermination(10, java.util.concurrent.TimeUnit.SECONDS)).isTrue();
        }
        assertThat(throttle.loginBlockedFor("x@x.com", "10.0.0.1")).isEmpty();

        throttle.recordLoginFailure("y@x.com", "10.0.0.1");
        throttle.recordLoginFailure("z@x.com", "10.0.0.1");

        assertThat(throttle.loginBlockedFor("x@x.com", "10.0.0.1")).isPresent();
    }
}
