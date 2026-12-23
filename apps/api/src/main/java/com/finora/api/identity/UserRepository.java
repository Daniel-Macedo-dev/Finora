package com.finora.api.identity;

import java.time.Instant;
import java.util.Optional;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;

/**
 * The credential updates are compare-and-set on {@code credentialsVersion}:
 * each returns 0 when another writer got there first, and its caller must then
 * answer with a failure. They clear the persistence context, so an entity read
 * before the call is detached and stale.
 */
public interface UserRepository extends JpaRepository<User, Long> {

    /** Callers must pass an already-normalized username ({@link User#normalizeUsername}). */
    Optional<User> findByUsername(String username);

    boolean existsByUsername(String username);

    Optional<User> findFirstByStatus(UserStatus status);

    Page<User> findAllByStatus(UserStatus status, Pageable pageable);

    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("""
            update User u set u.passwordHash = :passwordHash,
                u.credentialsVersion = u.credentialsVersion + 1, u.updatedAt = :now
            where u.id = :id and u.credentialsVersion = :version
            """)
    int replacePassword(Long id, long version, String passwordHash, Instant now);

    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("""
            update User u set u.recoveryCodeHash = :recoveryCodeHash,
                u.credentialsVersion = u.credentialsVersion + 1, u.updatedAt = :now
            where u.id = :id and u.credentialsVersion = :version
            """)
    int replaceRecoveryCode(Long id, long version, String recoveryCodeHash, Instant now);

    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("""
            update User u set u.passwordHash = :passwordHash,
                u.recoveryCodeHash = :recoveryCodeHash,
                u.credentialsVersion = u.credentialsVersion + 1, u.updatedAt = :now
            where u.id = :id and u.credentialsVersion = :version
            """)
    int replacePasswordAndRecoveryCode(
            Long id, long version, String passwordHash, String recoveryCodeHash, Instant now);

    /** Turns the pending legacy account into an active one, at most once. */
    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("""
            update User u set u.displayName = :displayName, u.username = :username,
                u.passwordHash = :passwordHash, u.recoveryCodeHash = :recoveryCodeHash,
                u.status = com.finora.api.identity.UserStatus.ACTIVE,
                u.credentialsVersion = u.credentialsVersion + 1, u.updatedAt = :now
            where u.id = :id
                and u.status = com.finora.api.identity.UserStatus.PENDING_LEGACY_CLAIM
            """)
    int claimPending(Long id, String displayName, String username, String passwordHash,
                     String recoveryCodeHash, Instant now);
}
