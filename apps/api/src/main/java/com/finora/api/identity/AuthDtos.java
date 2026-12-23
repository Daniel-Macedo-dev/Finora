package com.finora.api.identity;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.time.Instant;

/**
 * The requests that carry secrets override {@code toString}: a record prints
 * every component, and these objects may reach a log.
 */
public final class AuthDtos {

    /** Rule for new accounts only; a login merely looks the text up. */
    private static final String NEW_USERNAME = "[a-z0-9._-]{3,32}";
    private static final String NEW_USERNAME_MESSAGE =
            "O usuário deve ter de 3 a 32 caracteres: letras sem acento, números, ponto, "
                    + "hífen ou sublinhado.";

    private AuthDtos() {
    }

    public record RegisterRequest(
            @NotBlank(message = "Informe seu nome.")
            @Size(max = 100, message = "O nome pode ter no máximo 100 caracteres.")
            String displayName,

            @NotNull(message = NEW_USERNAME_MESSAGE)
            @Pattern(regexp = NEW_USERNAME, message = NEW_USERNAME_MESSAGE)
            String username,

            @NotBlank(message = "Informe a senha.")
            @Size(min = 8, max = 72, message = "A senha deve ter entre 8 e 72 caracteres.")
            @PasswordBytes
            String password) {

        public RegisterRequest {
            // The rule applies to the form that gets stored.
            username = User.normalizeUsername(username);
        }

        @Override
        public String toString() {
            return "RegisterRequest[redacted]";
        }
    }

    public record LoginRequest(
            // Bounded: the throttle derives its key from this value.
            @NotBlank(message = "Informe seu usuário.")
            @Size(max = 255, message = "O usuário pode ter no máximo 255 caracteres.")
            String username,

            @NotBlank(message = "Informe a senha.")
            String password) {

        public LoginRequest {
            // Surrounding spaces are noise and never count towards the limit.
            username = username != null ? username.trim() : null;
        }

        @Override
        public String toString() {
            return "LoginRequest[redacted]";
        }
    }

    public record RecoverRequest(
            @NotBlank(message = "Informe seu usuário.")
            @Size(max = 255, message = "O usuário pode ter no máximo 255 caracteres.")
            String username,

            // Present is enough: any other defect is the generic 401.
            @NotNull(message = "Informe o código de recuperação.")
            String recoveryCode,

            @NotBlank(message = "Informe a nova senha.")
            @Size(min = 8, max = 72, message = "A nova senha deve ter entre 8 e 72 caracteres.")
            @PasswordBytes
            String newPassword) {

        public RecoverRequest {
            username = username != null ? username.trim() : null;
        }

        @Override
        public String toString() {
            return "RecoverRequest[redacted]";
        }
    }

    public record ClaimLegacyRequest(
            @NotBlank(message = "Informe o código de migração.")
            String token,

            @NotBlank(message = "Informe seu nome.")
            @Size(max = 100, message = "O nome pode ter no máximo 100 caracteres.")
            String displayName,

            @NotNull(message = NEW_USERNAME_MESSAGE)
            @Pattern(regexp = NEW_USERNAME, message = NEW_USERNAME_MESSAGE)
            String username,

            @NotBlank(message = "Informe a senha.")
            @Size(min = 8, max = 72, message = "A senha deve ter entre 8 e 72 caracteres.")
            @PasswordBytes
            String password) {

        public ClaimLegacyRequest {
            username = User.normalizeUsername(username);
        }

        @Override
        public String toString() {
            return "ClaimLegacyRequest[redacted]";
        }
    }

    public record UserResponse(
            Long id,
            String displayName,
            String username,
            boolean hasRecoveryCode,
            Instant createdAt) {

        public static UserResponse from(User user) {
            return new UserResponse(
                    user.getId(),
                    user.getDisplayName(),
                    user.getUsername(),
                    user.getRecoveryCodeHash() != null,
                    user.getCreatedAt());
        }
    }

    /** {@link UserResponse} plus the code, for the answer that creates it. */
    public record AccountCreatedResponse(
            Long id,
            String displayName,
            String username,
            boolean hasRecoveryCode,
            Instant createdAt,
            String recoveryCode) {

        static AccountCreatedResponse from(AccountWithRecoveryCode account) {
            UserResponse user = UserResponse.from(account.user());
            return new AccountCreatedResponse(user.id(), user.displayName(), user.username(),
                    user.hasRecoveryCode(), user.createdAt(), account.recoveryCode());
        }

        @Override
        public String toString() {
            return "AccountCreatedResponse[redacted]";
        }
    }

    public record RecoveryCodeResponse(String recoveryCode) {

        @Override
        public String toString() {
            return "RecoveryCodeResponse[redacted]";
        }
    }
}
