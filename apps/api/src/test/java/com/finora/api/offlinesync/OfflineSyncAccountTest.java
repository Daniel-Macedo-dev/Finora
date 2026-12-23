package com.finora.api.offlinesync;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.finora.api.category.CategoryType;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.ResultActions;

/**
 * A batch may name the account that owns the queue it came from. The browser's
 * cookie can belong to someone else by the time the queue is sent, and then
 * nothing in the batch may be applied to that other account.
 *
 * <p>The named id only ever refuses: the owner of what is written is still the
 * session's.
 */
class OfflineSyncAccountTest extends OfflineSyncTestSupport {

    private static final long NO_SUCH_ACCOUNT = 987_654_321L;

    @Autowired
    private MutationReceiptRepository receipts;

    private TestUser session;
    private TestUser other;
    private Long category;

    @BeforeEach
    void setUp() throws Exception {
        session = registerUser("Sessao");
        other = registerUser("Outra");
        category = categoryId(session, "Alimentação", CategoryType.EXPENSE);
    }

    @Test
    void aBatchOfAnotherAccountIsRefusedWholeAndLeavesNoTrace() throws Exception {
        UUID first = UUID.randomUUID();
        UUID second = UUID.randomUUID();

        syncAs(other.id(), envelope(first, "Primeira"), envelope(second, "Segunda"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("SYNC_ACCOUNT_MISMATCH"));

        assertTransactions(session, 0);
        assertTransactions(other, 0);
        for (UUID mutationId : new UUID[] {first, second}) {
            assertThat(receipts.findByUserIdAndClientMutationId(session.id(), mutationId)).isEmpty();
            assertThat(receipts.findByUserIdAndClientMutationId(other.id(), mutationId)).isEmpty();
        }
    }

    @Test
    void theRefusalDoesNotSayWhetherTheNamedAccountExists() throws Exception {
        String envelope = envelope(UUID.randomUUID(), "Mercado");

        String existing = syncAs(other.id(), envelope)
                .andExpect(status().isConflict())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        String unknown = syncAs(NO_SUCH_ACCOUNT, envelope)
                .andExpect(status().isConflict())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);

        assertThat(unknown).isEqualTo(existing);
    }

    @Test
    void aBatchNamingTheSessionAccountIsApplied() throws Exception {
        UUID mutationId = UUID.randomUUID();

        syncAs(session.id(), envelope(mutationId, "Mercado"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.results[0].status").value("APPLIED"));

        assertTransactions(session, 1);
        assertThat(receipts.findByUserIdAndClientMutationId(session.id(), mutationId)).isPresent();
    }

    @Test
    void aBatchNamingNoAccountIsAppliedAsBefore() throws Exception {
        String envelope = envelope(UUID.randomUUID(), "Mercado");

        sync(session, envelope)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.results[0].status").value("APPLIED"));
        // The name is not part of the mutation: the same receipt answers either way.
        syncAs(session.id(), envelope)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.results[0].status").value("ALREADY_APPLIED"));

        assertTransactions(session, 1);
    }

    private String envelope(UUID mutationId, String description) {
        return create(mutationId, "TRANSACTION", UUID.randomUUID(),
                transactionPayload(category, "42.00", description));
    }

    private ResultActions syncAs(long ownerUserId, String... envelopes) throws Exception {
        return mockMvc.perform(post(SYNC_PATH)
                .cookie(session.session()).with(csrf())
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"ownerUserId\":%d,\"mutations\":[%s]}"
                        .formatted(ownerUserId, String.join(",", envelopes))));
    }

    private void assertTransactions(TestUser user, int expected) throws Exception {
        mockMvc.perform(get("/api/transactions").cookie(user.session()).param("month", "2026-07"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.totalElements").value(expected));
    }
}
