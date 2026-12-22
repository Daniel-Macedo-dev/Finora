package com.finora.api.identity;

import java.util.Optional;
import java.util.UUID;
import org.springframework.security.authentication.AuthenticationProvider;
import org.springframework.security.authentication.BadCredentialsException;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.Authentication;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Component;

/**
 * Username and password login. Every failure costs exactly one BCrypt
 * comparison: against the account's hash when an active account exists, and
 * against a dummy hash otherwise, so unknown, disabled and pending accounts
 * look like a wrong password.
 */
@Component
class CredentialsAuthenticationProvider implements AuthenticationProvider {

    private final UserRepository users;
    private final PasswordEncoder passwordEncoder;
    private final String dummyHash;

    CredentialsAuthenticationProvider(UserRepository users, PasswordEncoder passwordEncoder) {
        this.users = users;
        this.passwordEncoder = passwordEncoder;
        this.dummyHash = passwordEncoder.encode(UUID.randomUUID().toString());
    }

    @Override
    public Authentication authenticate(Authentication authentication) {
        String username = User.normalizeUsername(authentication.getName());
        Optional<User> account = Optional.of(username)
                .filter(User::canNameAnAccount)
                .flatMap(users::findByUsername)
                .filter(user -> user.getStatus() == UserStatus.ACTIVE);
        boolean matches = passwordEncoder.matches((String) authentication.getCredentials(),
                account.map(User::getPasswordHash).orElse(dummyHash));
        if (!matches || account.isEmpty()) {
            throw new BadCredentialsException("Credenciais inválidas.");
        }
        AuthenticatedUser principal = new AuthenticatedUser(account.get());
        return UsernamePasswordAuthenticationToken.authenticated(
                principal, null, principal.getAuthorities());
    }

    @Override
    public boolean supports(Class<?> authentication) {
        return UsernamePasswordAuthenticationToken.class.isAssignableFrom(authentication);
    }
}
