package com.finora.api.identity;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doAnswer;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.finora.api.AbstractIntegrationTest;
import com.finora.api.account.Account;
import com.finora.api.account.AccountRepository;
import com.finora.api.account.AccountType;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

@TestPropertySource(properties = "finora.legacy-claim.token=token-de-teste-9f2a")
class LegacyClaimFlowTest extends AbstractIntegrationTest {

    private static final String TOKEN = "token-de-teste-9f2a";

    @Autowired
    private AccountRepository accounts;

    @Autowired
    private JdbcTemplate jdbc;

    @MockitoSpyBean
    private PasswordEncoder passwordEncoder;

    private User pending;

    @BeforeEach
    void createPendingLegacyOwnerWithData() {
        // Simulates the post-V4 state of a database that had v1 data.
        pending = userRepository.save(new User(
                "Dados anteriores do Finora", "legacy@finora.local", "unclaimable",
                UserStatus.PENDING_LEGACY_CLAIM));
        accounts.save(new Account(pending.getId(), "Conta antiga", AccountType.CHECKING,
                new BigDecimal("2500.00"), 0));
    }

    private ResultActions claim(String token, String username, String password) throws Exception {
        return mockMvc.perform(post("/api/auth/claim-legacy")
                .with(csrf())
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(Map.of("token", token,
                        "displayName", "Dono Real", "username", username,
                        "password", password))));
    }

    @Test
    void pendingLegacyUserCannotAuthenticate() throws Exception {
        mockMvc.perform(post("/api/auth/login")
                        .with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"username": "legacy@finora.local", "password": "unclaimable"}
                                """))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value("AUTH_INVALID_CREDENTIALS"));
    }

    @Test
    void claimWithValidTokenTransfersIdentityAndKeepsData() throws Exception {
        jdbc.update("update users set email = 'antigo@finora.test' where id = ?", pending.getId());

        MvcResult claim = claim(TOKEN, "  Dono.Real ", "senha-segura-1")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.displayName").value("Dono Real"))
                .andExpect(jsonPath("$.username").value("dono.real"))
                .andExpect(jsonPath("$.hasRecoveryCode").value(true))
                .andExpect(jsonPath("$.email").doesNotExist())
                .andReturn();
        String code = objectMapper
                .readTree(claim.getResponse().getContentAsString(StandardCharsets.UTF_8))
                .get("recoveryCode").asString();
        assertThat(code).matches("[0-9A-HJKMNP-TV-Z]{5}(-[0-9A-HJKMNP-TV-Z]{5}){3}");

        // Same identity id: financial rows keep pointing at it with no rewrites.
        User claimed = userRepository.findById(pending.getId()).orElseThrow();
        assertThat(claimed.getStatus()).isEqualTo(UserStatus.ACTIVE);
        assertThat(accounts.findAllByUserIdOrderByDisplayOrderAscNameAsc(pending.getId()))
                .extracting(Account::getName)
                .containsExactly("Conta antiga");
        assertThat(jdbc.queryForObject("select email from users where id = ?",
                String.class, pending.getId())).isEqualTo("antigo@finora.test");
        assertThat(jdbc.queryForObject("select recovery_code_hash from users where id = ?",
                String.class, pending.getId()))
                .startsWith("$2").doesNotContain(code).doesNotContain(code.replace("-", ""));

        // Claim establishes an authenticated session that sees the old data.
        var session = sessionCookieFrom(claim);
        mockMvc.perform(get("/api/accounts").cookie(session))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].name").value("Conta antiga"));
        mockMvc.perform(get("/api/auth/me").cookie(session))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.recoveryCode").doesNotExist());

        // The flow is one-time: no pending user remains.
        claim(TOKEN, "outro.dono", "senha-segura-1")
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("LEGACY_CLAIM_UNAVAILABLE"));
    }

    @Test
    void claimRejectsBadUsernameWith400() throws Exception {
        claim(TOKEN, "dono@finora.test", "senha-segura-1")
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.errors.length()").value(1))
                .andExpect(jsonPath("$.errors[0].field").value("username"))
                .andExpect(jsonPath("$.errors[0].message").value(
                        "O usuário deve ter de 3 a 32 caracteres: letras sem acento, números, "
                                + "ponto, hífen ou sublinhado."));
        assertThat(userRepository.findById(pending.getId()).orElseThrow().getStatus())
                .isEqualTo(UserStatus.PENDING_LEGACY_CLAIM);
    }

    @Test
    void claimDuplicateUsernameAnswers422() throws Exception {
        TestUser existing = registerUser();

        claim(TOKEN, existing.username().toUpperCase(), "senha-segura-1")
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("USERNAME_ALREADY_TAKEN"))
                .andExpect(jsonPath("$.detail").value("Este usuário já existe."));

        assertThat(userRepository.findById(pending.getId()).orElseThrow().getStatus())
                .isEqualTo(UserStatus.PENDING_LEGACY_CLAIM);
    }

    @ParameterizedTest
    @CsvSource({"7,400", "8,200", "72,200", "73,400"})
    void claimAcceptsOnlyEightToSeventyTwoCharacterPasswords(int length, int expected)
            throws Exception {
        claim(TOKEN, "dono.limite", "a".repeat(length)).andExpect(status().is(expected));
    }

    @Test
    void claimWithWrongTokenIsRejectedAndTransfersNothing() throws Exception {
        claim("token-errado", "invasor", "senha-segura-1")
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("LEGACY_CLAIM_INVALID"));

        assertThat(userRepository.findById(pending.getId()).orElseThrow().getStatus())
                .isEqualTo(UserStatus.PENDING_LEGACY_CLAIM);
    }

    /** Real commits: both claims must run in their own transactions. */
    @Test
    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    void twoSimultaneousClaimsLeaveOneWinner() throws Exception {
        try (RaceGate gate = new RaceGate()) {
            doAnswer(invocation -> {
                gate.pause();
                return invocation.callRealMethod();
            }).when(passwordEncoder).encode(any());

            List<MvcResult> results = gate.race(
                    () -> claim(TOKEN, "dona.primeira", "senha-da-primeira-1").andReturn(),
                    () -> claim(TOKEN, "dono.segundo", "senha-do-segundo-1").andReturn());

            MvcResult winner = results.get(0);
            MvcResult loser = results.get(1);
            assertThat(winner.getResponse().getStatus()).isEqualTo(200);
            assertThat(loser.getResponse().getStatus()).isEqualTo(422);
            String lost = loser.getResponse().getContentAsString(StandardCharsets.UTF_8);
            assertThat(lost).contains("LEGACY_CLAIM_UNAVAILABLE").doesNotContain("recoveryCode");

            assertThat(jdbc.queryForObject("select username from users where id = ?",
                    String.class, pending.getId())).isEqualTo("dona.primeira");
            assertThat(passwordEncoder.matches("senha-da-primeira-1", jdbc.queryForObject(
                    "select password_hash from users where id = ?",
                    String.class, pending.getId()))).isTrue();
        } finally {
            jdbc.update("delete from accounts where user_id = ?", pending.getId());
            jdbc.update("delete from users where id = ?", pending.getId());
        }
    }

    @Test
    void ordinaryRegistrationDoesNotInheritLegacyData() throws Exception {
        // "First to register wins the old data" must NOT be the behavior.
        TestUser newcomer = registerUser("Registrante Comum");
        mockMvc.perform(get("/api/accounts").cookie(newcomer.session()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(0));
    }
}
