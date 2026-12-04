package com.finora.api.settings;

import jakarta.persistence.LockModeType;
import java.util.Optional;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface SettingsRepository extends JpaRepository<AppSettings, Long> {

    /** Plain read, for readers: takes no lock. */
    Optional<AppSettings> findByUserId(Long userId);

    /**
     * The user's settings row, locked exclusively ({@code FOR UPDATE}) until the
     * transaction ends. Used by the base-currency switch, so that probing the
     * ledger and changing the base cannot interleave with a base-dependent write.
     */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select s from AppSettings s where s.userId = :userId")
    Optional<AppSettings> findByUserIdForUpdate(@Param("userId") Long userId);

    /**
     * The user's settings row, locked shared ({@code FOR SHARE}) until the
     * transaction ends. Shared locks do not conflict with each other, so
     * base-dependent writers never queue behind one another; they only wait
     * for, and are waited on by, the exclusive lock of the switch.
     */
    @Lock(LockModeType.PESSIMISTIC_READ)
    @Query("select s from AppSettings s where s.userId = :userId")
    Optional<AppSettings> findByUserIdForShare(@Param("userId") Long userId);
}
