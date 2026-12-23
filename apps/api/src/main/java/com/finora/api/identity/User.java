package com.finora.api.identity;

import com.finora.api.common.persistence.AuditableEntity;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.util.Locale;

@Entity
@Table(name = "users")
public class User extends AuditableEntity {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(name = "display_name", nullable = false, length = 100)
    private String displayName;

    /** Always stored normalized (trimmed, lower-case). */
    @Column(nullable = false, length = 255)
    private String username;

    // The credential columns are never written by an entity flush: a stale
    // copy in another transaction would otherwise put an old secret back. They
    // change only through the compare-and-set updates of UserRepository.
    @Column(name = "password_hash", nullable = false, length = 100, updatable = false)
    private String passwordHash;

    @Column(name = "recovery_code_hash", length = 100, updatable = false)
    private String recoveryCodeHash;

    /** Bumped by every credential write; what those writes compare against. */
    @Column(name = "credentials_version", nullable = false, updatable = false)
    private long credentialsVersion;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false, length = 30)
    private UserStatus status;

    protected User() {
    }

    public User(String displayName, String username, String passwordHash, UserStatus status) {
        this(displayName, username, passwordHash, null, status);
    }

    public User(String displayName, String username, String passwordHash,
                String recoveryCodeHash, UserStatus status) {
        this.displayName = displayName;
        this.username = normalizeUsername(username);
        this.passwordHash = passwordHash;
        this.recoveryCodeHash = recoveryCodeHash;
        this.status = status;
    }

    /** Canonical username form used everywhere: trimmed and lower-cased. */
    public static String normalizeUsername(String username) {
        return username == null ? null : username.trim().toLowerCase(Locale.ROOT);
    }

    /** A text with a NUL names no account, and PostgreSQL refuses it in a query. */
    static boolean canNameAnAccount(String username) {
        return username.indexOf('\0') < 0;
    }

    public Long getId() {
        return id;
    }

    public String getDisplayName() {
        return displayName;
    }

    public void setDisplayName(String displayName) {
        this.displayName = displayName;
    }

    public String getUsername() {
        return username;
    }

    public String getPasswordHash() {
        return passwordHash;
    }

    public String getRecoveryCodeHash() {
        return recoveryCodeHash;
    }

    public long getCredentialsVersion() {
        return credentialsVersion;
    }

    public UserStatus getStatus() {
        return status;
    }

    public void setStatus(UserStatus status) {
        this.status = status;
    }
}
