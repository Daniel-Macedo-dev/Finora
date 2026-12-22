package com.finora.api.offlinesync;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doAnswer;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.finora.api.category.CategoryType;
import com.finora.api.goal.GoalService;
import com.finora.api.transaction.TransactionService;
import com.finora.api.wishlist.PriceHistoryService;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.stubbing.Answer;
import org.springframework.http.MediaType;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import tools.jackson.databind.JsonNode;

/**
 * A DELETE that commits in the middle of a replayed UPDATE or DELETE.
 *
 * <p>The interleaving is forced, not timed: a spy lets the real lookup run and
 * then deletes the target through the public API on another thread, so the
 * delete is committed by another transaction before the replay takes its next
 * step.
 */
class OfflineSyncVanishedTargetTest extends OfflineSyncTestSupport {

    @MockitoSpyBean
    private ResourceResolver resolver;

    @MockitoSpyBean
    private TransactionService transactionService;

    @MockitoSpyBean
    private GoalService goalService;

    @MockitoSpyBean
    private PriceHistoryService priceHistoryService;

    private TestUser user;
    private Long foodCategory;

    @BeforeEach
    void setUp() throws Exception {
        user = registerUser();
        foodCategory = categoryId(user, "Alimentação", CategoryType.EXPENSE);
    }

    // Deleted between the handler's lookup and the service's lookup.

    @Test
    void anUpdateWhoseTransactionVanishesAfterTheLookupIsARemoteDelete() throws Exception {
        long id = createTransactionOnline(user, foodCategory, "10.00", "Original");
        doAnswer(thenDelete("/api/transactions/{id}", id))
                .when(resolver).findTransaction(any(), any());

        assertRemoteDeleted(replay(update(UUID.randomUUID(), "TRANSACTION", id, 0,
                transactionPayload(foodCategory, "20.00", "Editada"))));
    }

    @Test
    void aDeleteWhoseTransactionVanishesAfterTheLookupIsARemoteDelete() throws Exception {
        long id = createTransactionOnline(user, foodCategory, "10.00", "Original");
        doAnswer(thenDelete("/api/transactions/{id}", id))
                .when(resolver).findTransaction(any(), any());

        assertRemoteDeleted(replay(deleteMutation(UUID.randomUUID(), "TRANSACTION", id, 0)));
    }

    @Test
    void anUpdateWhoseGoalVanishesAfterTheLookupIsARemoteDelete() throws Exception {
        long id = createGoalOnline("Reserva");
        doAnswer(thenDelete("/api/goals/{id}", id))
                .when(resolver).findGoal(any(), any());

        assertRemoteDeleted(replay(update(UUID.randomUUID(), "GOAL", id, 0, """
                {"name":"Viagem","targetAmount":900.00}
                """)));
    }

    @Test
    void aDeleteWhoseWishlistItemVanishesAfterTheLookupIsARemoteDelete() throws Exception {
        long id = createWishlistItemOnline(user, "Notebook");
        doAnswer(thenDelete("/api/wishlist/{id}", id))
                .when(resolver).findWishlistItem(any(), any());

        assertRemoteDeleted(replay(deleteMutation(UUID.randomUUID(), "WISHLIST_ITEM", id, 0)));
    }

    // Deleted after the service's lookup, before the write reaches the database.

    @Test
    void anUpdateWhoseTransactionVanishesBeforeTheWriteIsARemoteDelete() throws Exception {
        long id = createTransactionOnline(user, foodCategory, "10.00", "Original");
        doAnswer(thenDelete("/api/transactions/{id}", id))
                .when(transactionService).update(any(), any());

        assertRemoteDeleted(replay(update(UUID.randomUUID(), "TRANSACTION", id, 0,
                transactionPayload(foodCategory, "20.00", "Editada"))));
    }

    @Test
    void aDeleteWhoseGoalVanishesBeforeTheWriteIsARemoteDelete() throws Exception {
        long id = createGoalOnline("Reserva");
        doAnswer(thenDelete("/api/goals/{id}", id))
                .when(goalService).delete(any());

        assertRemoteDeleted(replay(deleteMutation(UUID.randomUUID(), "GOAL", id, 0)));
    }

    // The item takes its observations with it, so the chosen option is missing
    // only because the observation being edited is gone too.
    @Test
    void anObservationRemovedWithItsItemBeforeTheOptionLookupIsARemoteDelete() throws Exception {
        long itemId = createWishlistItemOnline(user, "Notebook");
        long optionId = postForId("/api/wishlist/%d/options".formatted(itemId),
                "{\"merchant\":\"Loja\",\"kind\":\"CASH\",\"basePrice\":100.00}");
        long snapshotId = postForId("/api/wishlist/%d/price-snapshots".formatted(itemId), """
                {"clientRequestId":"%s","merchant":"Loja","paymentKind":"CASH",
                 "basePrice":100.00,"observedOn":"2026-07-15","updateLinkedOption":false}
                """.formatted(UUID.randomUUID()));
        doAnswer(thenDelete("/api/wishlist/{id}", itemId))
                .when(priceHistoryService).get(any(), any());

        assertRemoteDeleted(replay(update(UUID.randomUUID(), "PRICE_SNAPSHOT", snapshotId, 0, """
                {"purchaseOption":{"serverId":%d},"merchant":"Loja","paymentKind":"CASH",
                 "basePrice":90.00,"observedOn":"2026-07-15"}
                """.formatted(optionId))));
    }

    // Same removal, with the option named by the identity it got offline: a
    // missing client id normally means "wait for the parent", which never comes.
    @Test
    void anObservationRemovedWithItsItemIsNotReportedAsAMissingDependency() throws Exception {
        long itemId = createWishlistItemOnline(user, "Notebook");
        UUID optionClientId = UUID.randomUUID();
        replay(create(UUID.randomUUID(), "PURCHASE_OPTION", optionClientId, """
                {"item":{"serverId":%d},"merchant":"Loja","kind":"CASH","basePrice":100.00}
                """.formatted(itemId)));
        long snapshotId = postForId("/api/wishlist/%d/price-snapshots".formatted(itemId), """
                {"clientRequestId":"%s","merchant":"Loja","paymentKind":"CASH",
                 "basePrice":100.00,"observedOn":"2026-07-15","updateLinkedOption":false}
                """.formatted(UUID.randomUUID()));
        doAnswer(thenDelete("/api/wishlist/{id}", itemId))
                .when(priceHistoryService).get(any(), any());

        assertRemoteDeleted(replay(update(UUID.randomUUID(), "PRICE_SNAPSHOT", snapshotId, 0, """
                {"purchaseOption":{"clientResourceId":"%s"},"merchant":"Loja","paymentKind":"CASH",
                 "basePrice":90.00,"observedOn":"2026-07-15"}
                """.formatted(optionClientId))));
    }

    // Only the reference is gone: the target is still there to be edited.

    @Test
    void aCategoryVanishingUnderAnExistingTransactionStaysAMissingReference() throws Exception {
        long id = createTransactionOnline(user, foodCategory, "10.00", "Original");
        long spare = postForId("/api/categories", "{\"name\":\"Passageira\",\"type\":\"EXPENSE\"}");
        doAnswer(thenDelete("/api/categories/{id}", spare))
                .when(resolver).findTransaction(any(), any());

        JsonNode result = replay(update(UUID.randomUUID(), "TRANSACTION", id, 0,
                transactionPayload(spare, "20.00", "Editada")));

        assertThat(result.get("status").stringValue()).isEqualTo("REJECTED");
        assertThat(result.get("error").get("code").stringValue())
                .isEqualTo("SYNC_REFERENCE_NOT_FOUND");
    }

    @Test
    void aForeignRecordAnswersExactlyLikeOneThatVanished() throws Exception {
        long id = createTransactionOnline(user, foodCategory, "10.00", "Do dono");
        TestUser intruder = registerUser("Intruso");
        Long intruderCategory = categoryId(intruder, "Alimentação", CategoryType.EXPENSE);

        JsonNode foreign = syncResults(intruder, update(UUID.randomUUID(), "TRANSACTION", id, 0,
                transactionPayload(intruderCategory, "1.00", "Alheia"))).get(0);
        doAnswer(thenDelete("/api/transactions/{id}", id))
                .when(resolver).findTransaction(any(), any());
        JsonNode vanished = replay(update(UUID.randomUUID(), "TRANSACTION", id, 0,
                transactionPayload(foodCategory, "20.00", "Editada")));

        assertRemoteDeleted(vanished);
        for (String field : new String[] {
                "conflictType", "serverVersion", "serverSnapshot", "resolutionOptions"}) {
            assertThat(foreign.get("conflict").get(field))
                    .as(field)
                    .isEqualTo(vanished.get("conflict").get(field));
        }
    }

    /** Runs the real call, then commits the deletion elsewhere, once. */
    private Answer<Object> thenDelete(String path, long id) {
        AtomicBoolean deleted = new AtomicBoolean();
        return invocation -> {
            Object real = invocation.callRealMethod();
            if (deleted.compareAndSet(false, true)) {
                CompletableFuture.runAsync(() -> deleteOnline(path, id)).join();
            }
            return real;
        };
    }

    private void deleteOnline(String path, long id) {
        try {
            mockMvc.perform(delete(path, id).cookie(user.session()).with(csrf()))
                    .andExpect(status().isNoContent());
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    private JsonNode replay(String envelope) throws Exception {
        return syncResults(user, envelope).get(0);
    }

    private static void assertRemoteDeleted(JsonNode result) {
        assertThat(result.get("status").stringValue()).as(result.toString()).isEqualTo("CONFLICT");
        assertThat(result.get("conflict").get("conflictType").stringValue())
                .isEqualTo("REMOTE_DELETED");
    }

    private long createGoalOnline(String name) throws Exception {
        return postForId("/api/goals",
                "{\"name\":\"%s\",\"targetAmount\":500.00}".formatted(name));
    }

    private long postForId(String path, String payload) throws Exception {
        String body = mockMvc.perform(post(path)
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(payload))
                .andExpect(status().isCreated())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        return objectMapper.readTree(body).get("id").asLong();
    }
}
