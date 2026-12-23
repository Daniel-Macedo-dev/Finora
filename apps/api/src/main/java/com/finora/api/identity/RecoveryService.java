package com.finora.api.identity;

import com.finora.api.common.error.BusinessRuleException;
import com.finora.api.common.error.RecoveryInvalidException;
import java.time.Clock;
import java.util.Optional;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** Redeeming a recovery code, and issuing a new one from the profile. */
@Service
@Transactional
public class RecoveryService {

    private final UserRepository users;
    private final PasswordEncoder passwordEncoder;
    private final RecoveryCodes recoveryCodes;
    private final CurrentUserProvider currentUser;
    private final JdbcTemplate jdbc;
    private final Clock clock;
    /** Compared against when there is no code to verify, so the work is the same. */
    private final String dummyHash;

    public RecoveryService(UserRepository users,
                           PasswordEncoder passwordEncoder,
                           RecoveryCodes recoveryCodes,
                           CurrentUserProvider currentUser,
                           JdbcTemplate jdbc,
                           Clock clock) {
        this.users = users;
        this.passwordEncoder = passwordEncoder;
        this.recoveryCodes = recoveryCodes;
        this.currentUser = currentUser;
        this.jdbc = jdbc;
        this.clock = clock;
        this.dummyHash = passwordEncoder.encode(UUID.randomUUID().toString());
    }

    /**
     * Sets the new password, spends the code and ends every session, all in one
     * transaction. Returns the code that replaces the spent one.
     *
     * @param canonicalCode a code of valid shape ({@link RecoveryCodes#canonical})
     */
    String recover(String normalizedUsername, String canonicalCode, String newPassword) {
        Optional<User> account = Optional.of(normalizedUsername)
                .filter(User::canNameAnAccount)
                .flatMap(users::findByUsername)
                .filter(user -> user.getStatus() == UserStatus.ACTIVE
                        && user.getRecoveryCodeHash() != null);
        boolean matches = passwordEncoder.matches(canonicalCode,
                account.map(User::getRecoveryCodeHash).orElse(dummyHash));
        if (!matches || account.isEmpty()) {
            throw new RecoveryInvalidException();
        }
        User user = account.get();
        String code = recoveryCodes.generate();
        int written = users.replacePasswordAndRecoveryCode(user.getId(),
                user.getCredentialsVersion(), passwordEncoder.encode(newPassword),
                passwordEncoder.encode(code), clock.instant());
        if (written == 0) {
            throw new RecoveryInvalidException();
        }
        // Plain SQL on purpose: the session repository deletes in a transaction
        // of its own, which would not be undone with the rest. The attributes
        // go with their session (ON DELETE CASCADE).
        jdbc.update("DELETE FROM spring_session WHERE principal_name = ?", user.getUsername());
        return RecoveryCodes.grouped(code);
    }

    /** A new code for the signed-in user; other sessions stay open. */
    String regenerate(String currentPassword) {
        User user = users.findById(currentUser.currentUserId()).orElseThrow();
        if (!passwordEncoder.matches(currentPassword, user.getPasswordHash())) {
            throw new BusinessRuleException("CURRENT_PASSWORD_INVALID", "Senha atual incorreta.");
        }
        String code = recoveryCodes.generate();
        if (users.replaceRecoveryCode(user.getId(), user.getCredentialsVersion(),
                passwordEncoder.encode(code), clock.instant()) == 0) {
            throw new BusinessRuleException("RECOVERY_CODE_CHANGED",
                    "O código de recuperação mudou. Atualize a página e tente de novo.");
        }
        return RecoveryCodes.grouped(code);
    }
}
