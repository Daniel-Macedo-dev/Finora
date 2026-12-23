package com.finora.api.identity;

import com.finora.api.category.Category;
import com.finora.api.category.CategoryRepository;
import com.finora.api.common.error.BusinessRuleException;
import com.finora.api.notification.NotificationPreferences;
import com.finora.api.notification.NotificationPreferencesRepository;
import com.finora.api.settings.AppSettings;
import com.finora.api.settings.SettingsRepository;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Creates a fully initialized user atomically: identity row, per-user default
 * categories and per-user settings. If any step fails the whole registration
 * rolls back — no partially initialized user can exist.
 */
@Service
public class RegistrationService {

    private final UserRepository users;
    private final CategoryRepository categories;
    private final SettingsRepository settings;
    private final NotificationPreferencesRepository notificationPreferences;
    private final PasswordEncoder passwordEncoder;
    private final RecoveryCodes recoveryCodes;

    public RegistrationService(UserRepository users,
                               CategoryRepository categories,
                               SettingsRepository settings,
                               NotificationPreferencesRepository notificationPreferences,
                               PasswordEncoder passwordEncoder,
                               RecoveryCodes recoveryCodes) {
        this.users = users;
        this.categories = categories;
        this.settings = settings;
        this.notificationPreferences = notificationPreferences;
        this.passwordEncoder = passwordEncoder;
        this.recoveryCodes = recoveryCodes;
    }

    @Transactional
    AccountWithRecoveryCode register(String displayName, String username, String rawPassword) {
        String normalized = User.normalizeUsername(username);
        if (users.existsByUsername(normalized)) {
            throw usernameTaken();
        }
        String code = recoveryCodes.generate();
        User user = users.save(new User(
                displayName.trim(),
                normalized,
                passwordEncoder.encode(rawPassword),
                passwordEncoder.encode(code),
                UserStatus.ACTIVE));
        initializeUserData(user.getId());
        return new AccountWithRecoveryCode(user, RecoveryCodes.grouped(code));
    }

    static BusinessRuleException usernameTaken() {
        return new BusinessRuleException("USERNAME_ALREADY_TAKEN", "Este usuário já existe.");
    }

    /** Also used by the legacy claim flow when the pending owner lacks defaults. */
    void initializeUserData(Long userId) {
        for (DefaultCategoryCatalog.CategoryDefinition definition : DefaultCategoryCatalog.DEFAULTS) {
            categories.save(new Category(userId, definition.name(), definition.type(), true));
        }
        settings.save(AppSettings.withDefaults(userId));
        notificationPreferences.save(NotificationPreferences.withDefaults(userId));
    }
}
