package com.finora.api.desktop;

import static org.springframework.security.web.servlet.util.matcher.PathPatternRequestMatcher.pathPattern;

import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Profile;
import org.springframework.core.annotation.Order;
import org.springframework.http.HttpMethod;
import org.springframework.security.config.Customizer;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.annotation.web.configurers.HeadersConfigurer;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.util.matcher.AndRequestMatcher;
import org.springframework.security.web.util.matcher.NegatedRequestMatcher;
import org.springframework.security.web.util.matcher.OrRequestMatcher;
import org.springframework.security.web.util.matcher.RequestMatcher;

/**
 * The extra filter chain of the {@code desktop} profile. It matches what the
 * API chain must not own: GET/HEAD outside {@code /api} and {@code /error}
 * (the web build), plus {@code POST /desktop/shutdown}. Both are public and
 * stateless, with CSRF off for these requests only; the shutdown request is
 * guarded by its own token. Everything else, {@code /api} included, keeps
 * going through the unchanged chain of {@code SecurityConfig}.
 */
@Configuration(proxyBeanMethods = false)
@Profile("desktop")
class DesktopWebSecurityConfig {

    @Bean
    @Order(1)
    SecurityFilterChain desktopWebSecurityFilterChain(HttpSecurity http) throws Exception {
        RequestMatcher notApi = new NegatedRequestMatcher(new OrRequestMatcher(
                pathPattern("/api/**"), pathPattern("/error")));
        RequestMatcher staticReads = new AndRequestMatcher(notApi, new OrRequestMatcher(
                pathPattern(HttpMethod.GET, "/**"), pathPattern(HttpMethod.HEAD, "/**")));
        RequestMatcher shutdown = pathPattern(HttpMethod.POST, "/desktop/shutdown");

        http
                .securityMatcher(new OrRequestMatcher(staticReads, shutdown))
                .authorizeHttpRequests(authorize -> authorize.anyRequest().permitAll())
                .csrf(csrf -> csrf.disable())
                .sessionManagement(sessions -> sessions
                        .sessionCreationPolicy(SessionCreationPolicy.STATELESS))
                // The resource handler sets its own Cache-Control (no-cache for
                // sw.js and index.html, immutable for the hashed assets).
                .headers(headers -> headers
                        .cacheControl(HeadersConfigurer.CacheControlConfig::disable))
                .requestCache(cache -> cache.disable())
                .logout(logout -> logout.disable())
                .formLogin(form -> form.disable())
                .httpBasic(basic -> basic.disable());
        return http.build();
    }
}
