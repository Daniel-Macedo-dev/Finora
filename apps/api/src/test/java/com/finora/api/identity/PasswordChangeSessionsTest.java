package com.finora.api.identity;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doAnswer;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import com.finora.api.AbstractIntegrationTest;
import jakarta.servlet.http.Cookie;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;

/**
 * Changing the password ends the other sessions in the same transaction. Real
 * commits, and a pool small enough for a second connection per request to run
 * it dry.
 */
@TestPropertySource(properties = {
        "spring.datasource.hikari.maximum-pool-size=3",
        "spring.datasource.hikari.connection-timeout=5000",
})
@Transactional(propagation = Propagation.NOT_SUPPORTED)
class PasswordChangeSessionsTest extends AbstractIntegrationTest {

    private static final int POOL_SIZE = 3;
    private static final String NEW_PASSWORD = "senha-trocada-456";

    @Autowired
    private JdbcTemplate jdbc;

    @MockitoSpyBean
    private PasswordEncoder passwordEncoder;

    @AfterEach
    void dropInjectedFailure() {
        jdbc.execute("drop trigger if exists fail_later_session_delete on spring_session");
    }

    private MvcResult changePassword(Cookie session, String current, String next)
            throws Exception {
        return mockMvc.perform(post("/api/profile/password")
                        .cookie(session).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(
                                Map.of("currentPassword", current, "newPassword", next))))
                .andReturn();
    }

    private MvcResult login(String username, String password) throws Exception {
        return mockMvc.perform(post("/api/auth/login").with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(
                                Map.of("username", username, "password", password))))
                .andReturn();
    }

    private int statusOf(MvcResult result) {
        return result.getResponse().getStatus();
    }

    private int me(Cookie session) throws Exception {
        return statusOf(mockMvc.perform(get("/api/auth/me").cookie(session)).andReturn());
    }

    private Map<String, Object> credentials(Long userId) {
        return jdbc.queryForMap(
                "select password_hash, credentials_version from users where id = ?", userId);
    }

    @Test
    void moreSimultaneousChangesThanThePoolHasConnectionsAllSucceed() throws Exception {
        List<TestUser> people = new ArrayList<>();
        for (int i = 0; i < 8; i++) {
            people.add(registerUser());
        }
        // Holds the first changes until every connection belongs to one of them.
        CountDownLatch poolTaken = new CountDownLatch(POOL_SIZE);
        doAnswer(invocation -> {
            poolTaken.countDown();
            poolTaken.await(10, TimeUnit.SECONDS);
            return invocation.callRealMethod();
        }).when(passwordEncoder).encode(any());

        CountDownLatch start = new CountDownLatch(1);
        List<String> outcomes = new ArrayList<>();
        try (ExecutorService threads = Executors.newFixedThreadPool(people.size())) {
            List<Future<String>> requests = people.stream()
                    .map(person -> threads.submit(() -> {
                        start.await();
                        try {
                            return String.valueOf(statusOf(changePassword(
                                    person.session(), person.password(), NEW_PASSWORD)));
                        } catch (Exception ex) {
                            return ex.getMessage();
                        }
                    }))
                    .toList();
            start.countDown();
            for (Future<String> request : requests) {
                outcomes.add(request.get(60, TimeUnit.SECONDS));
            }
        }

        assertThat(outcomes).hasSize(people.size()).containsOnly("200");
    }

    @Test
    void aFailureWhileEndingTheOtherSessionsLeavesEverythingAsItWas() throws Exception {
        TestUser user = registerUser();
        Cookie second = sessionCookieFrom(login(user.username(), user.password()));
        Cookie third = sessionCookieFrom(login(user.username(), user.password()));
        Map<String, Object> before = credentials(user.id());
        // One of the two other sessions can be removed; the next removal fails.
        jdbc.execute("""
                create or replace function fail_later_session_delete() returns trigger
                language plpgsql as $$
                begin
                    if (select count(*) from spring_session
                            where principal_name = old.principal_name) < 3 then
                        raise exception 'injected failure';
                    end if;
                    return old;
                end $$
                """);
        jdbc.execute("create trigger fail_later_session_delete before delete on spring_session "
                + "for each row when (old.principal_name = '" + user.username() + "') "
                + "execute function fail_later_session_delete()");

        assertThatThrownBy(() -> changePassword(user.session(), user.password(), NEW_PASSWORD))
                .rootCause().hasMessageContaining("injected failure");

        jdbc.execute("drop trigger fail_later_session_delete on spring_session");
        assertThat(credentials(user.id())).isEqualTo(before);
        assertThat(me(user.session())).isEqualTo(200);
        assertThat(me(second)).isEqualTo(200);
        assertThat(me(third)).isEqualTo(200);
        assertThat(statusOf(login(user.username(), user.password()))).isEqualTo(200);
        assertThat(statusOf(login(user.username(), NEW_PASSWORD))).isEqualTo(401);
    }

    @Test
    void theSameChangeSentAgainIsRefusedAndTheNewPasswordStands() throws Exception {
        TestUser user = registerUser();
        assertThat(statusOf(changePassword(user.session(), user.password(), NEW_PASSWORD)))
                .isEqualTo(200);

        MvcResult again = changePassword(user.session(), user.password(), NEW_PASSWORD);

        assertThat(statusOf(again)).isEqualTo(422);
        JsonNode problem = objectMapper.readTree(
                again.getResponse().getContentAsString(StandardCharsets.UTF_8));
        assertThat(problem.get("code").asString()).isEqualTo("CURRENT_PASSWORD_INVALID");
        assertThat(problem.get("detail").asString()).isEqualTo("Senha atual incorreta.");
        assertThat(statusOf(login(user.username(), NEW_PASSWORD))).isEqualTo(200);
        assertThat(statusOf(login(user.username(), user.password()))).isEqualTo(401);
    }
}
