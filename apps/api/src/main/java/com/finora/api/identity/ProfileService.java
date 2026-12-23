package com.finora.api.identity;

import com.finora.api.common.error.BusinessRuleException;
import com.finora.api.common.error.ConflictException;
import java.time.Clock;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.session.FindByIndexNameSessionRepository;
import org.springframework.session.Session;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
@Transactional
public class ProfileService {

    private final UserRepository users;
    private final PasswordEncoder passwordEncoder;
    private final CurrentUserProvider currentUser;
    private final FindByIndexNameSessionRepository<? extends Session> sessions;
    private final Clock clock;

    public ProfileService(UserRepository users,
                          PasswordEncoder passwordEncoder,
                          CurrentUserProvider currentUser,
                          FindByIndexNameSessionRepository<? extends Session> sessions,
                          Clock clock) {
        this.users = users;
        this.passwordEncoder = passwordEncoder;
        this.currentUser = currentUser;
        this.sessions = sessions;
        this.clock = clock;
    }

    public User updateDisplayName(String displayName) {
        User user = current();
        user.setDisplayName(displayName.trim());
        return user;
    }

    /**
     * Changes the password after verifying the current one; the recovery code
     * stays. Every other session of this user is invalidated through the JDBC
     * session store; only the session performing the change stays authenticated.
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
        sessions.findByPrincipalName(user.getUsername()).keySet().stream()
                .filter(sessionId -> !sessionId.equals(currentSessionId))
                .forEach(sessions::deleteById);
        return current();
    }

    private User current() {
        return users.findById(currentUser.currentUserId()).orElseThrow();
    }
}
