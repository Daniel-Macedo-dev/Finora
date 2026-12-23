package com.finora.api.identity;

import com.finora.api.common.error.BusinessRuleException;
import com.finora.api.common.error.ConflictException;
import java.time.Clock;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
@Transactional
public class ProfileService {

    private final UserRepository users;
    private final PasswordEncoder passwordEncoder;
    private final CurrentUserProvider currentUser;
    private final JdbcTemplate jdbc;
    private final Clock clock;

    public ProfileService(UserRepository users,
                          PasswordEncoder passwordEncoder,
                          CurrentUserProvider currentUser,
                          JdbcTemplate jdbc,
                          Clock clock) {
        this.users = users;
        this.passwordEncoder = passwordEncoder;
        this.currentUser = currentUser;
        this.jdbc = jdbc;
        this.clock = clock;
    }

    public User updateDisplayName(String displayName) {
        User user = current();
        user.setDisplayName(displayName.trim());
        return user;
    }

    /**
     * Changes the password after verifying the current one; the recovery code
     * stays. Every other session of this user ends in the same transaction;
     * only the session performing the change stays authenticated. If ending
     * them fails, the password does not change.
     */
    public User changePassword(String currentPassword, String newPassword, String currentSessionId) {
        User user = current();
        if (!passwordEncoder.matches(currentPassword, user.getPasswordHash())) {
            throw new BusinessRuleException("CURRENT_PASSWORD_INVALID", "Senha atual incorreta.");
        }
        if (users.replacePassword(user.getId(), user.getCredentialsVersion(),
                passwordEncoder.encode(newPassword), clock.instant()) == 0) {
            throw new ConflictException("CREDENTIALS_CHANGED",
                    "Seus dados de acesso mudaram em outra sessão. Tente de novo.");
        }
        // Plain SQL on purpose: the session repository works in a transaction
        // of its own, which needs a second connection while this one is held
        // and would not be undone with the password. The attributes go with
        // their session (ON DELETE CASCADE).
        jdbc.update("DELETE FROM spring_session WHERE principal_name = ? AND session_id <> ?",
                user.getUsername(), currentSessionId);
        return current();
    }

    private User current() {
        return users.findById(currentUser.currentUserId()).orElseThrow();
    }
}
