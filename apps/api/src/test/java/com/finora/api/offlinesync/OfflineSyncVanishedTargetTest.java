package com.finora.api.offlinesync;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mockingDetails;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.finora.api.category.CategoryType;
import com.finora.api.goal.GoalService;
import com.finora.api.transaction.TransactionService;
import com.finora.api.wishlist.PriceHistoryService;
import com.finora.api.wishlist.PriceSnapshotRepository;
import com.finora.api.wishlist.PurchaseOptionRepository;
import com.finora.api.wishlist.WishlistItemRepository;
import com.finora.api.wishlist.WishlistService;
import jakarta.persistence.EntityNotFoundException;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.stream.Stream;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockito.stubbing.Answer;
import org.springframework.http.MediaType;
import org.springframework.orm.jpa.JpaObjectRetrievalFailureException;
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

    @MockitoSpyBean
    private WishlistService wishlistService;

    @MockitoSpyBean
    private WishlistItemRepository itemRepository;

    @MockitoSpyBean
    private PurchaseOptionRepository optionRepository;

    @MockitoSpyBean
    private PriceSnapshotRepository snapshotRepository;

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

    // Children: every lookup a purchase option or an observation goes through,
    // with the record itself or the item that owns it deleted right after.

    /** A point in the replay, and which call of the stubbed method reaches it. */
    private enum Step {
        OPTION_HANDLER_LOOKUP(1),
        OPTION_SERVICE_LOOKUP(1),
        OPTION_SERVICE_UPDATED(1),
        SNAPSHOT_HANDLER_LOOKUP(1),
        SNAPSHOT_SHOWN_ITEM_LOOKUP(1),
        SNAPSHOT_SHOWN_LOOKUP(1),
        SNAPSHOT_SERVICE_ITEM_LOOKUP(2),
        SNAPSHOT_SERVICE_LOOKUP(2),
        SNAPSHOT_SERVICE_OPTION_LOOKUP(1),
        SNAPSHOT_SERVICE_UPDATED(1),
        SNAPSHOT_SERVICE_DELETED(1);

        private final int call;

        Step(int call) {
            this.call = call;
        }
    }

    static Stream<Arguments> childRaces() {
        return Stream.of(
                races(SyncOperation.UPDATE, Step.OPTION_HANDLER_LOOKUP,
                        Step.OPTION_SERVICE_LOOKUP, Step.OPTION_SERVICE_UPDATED),
                // No later point for an option DELETE: the service writes it
                // itself, and the row lock then holds any other delete back.
                races(SyncOperation.DELETE, Step.OPTION_HANDLER_LOOKUP,
                        Step.OPTION_SERVICE_LOOKUP),
                races(SyncOperation.UPDATE, Step.SNAPSHOT_HANDLER_LOOKUP,
                        Step.SNAPSHOT_SHOWN_ITEM_LOOKUP, Step.SNAPSHOT_SHOWN_LOOKUP,
                        Step.SNAPSHOT_SERVICE_ITEM_LOOKUP, Step.SNAPSHOT_SERVICE_LOOKUP,
                        Step.SNAPSHOT_SERVICE_OPTION_LOOKUP, Step.SNAPSHOT_SERVICE_UPDATED),
                races(SyncOperation.DELETE, Step.SNAPSHOT_HANDLER_LOOKUP,
                        Step.SNAPSHOT_SHOWN_ITEM_LOOKUP, Step.SNAPSHOT_SHOWN_LOOKUP,
                        Step.SNAPSHOT_SERVICE_ITEM_LOOKUP, Step.SNAPSHOT_SERVICE_LOOKUP,
                        Step.SNAPSHOT_SERVICE_DELETED))
                .flatMap(races -> races);
    }

    private static Stream<Arguments> races(SyncOperation operation, Step... steps) {
        return Stream.of(steps).flatMap(step -> Stream.of("CHILD", "PARENT")
                .map(vanishing -> Arguments.of(operation, step, vanishing)));
    }

    @ParameterizedTest(name = "{0} at {1}, {2} deleted")
    @MethodSource("childRaces")
    void aChildOrItsItemVanishingMidReplayIsARemoteDelete(
            SyncOperation operation, Step step, String vanishing) throws Exception {
        long itemId = createWishlistItemOnline(user, "Notebook");
        long optionId = createOptionOnline(itemId);
        boolean option = step.name().startsWith("OPTION");
        long targetId = option ? optionId : createSnapshotOnline(itemId);

        AtomicBoolean fired = new AtomicBoolean();
        Runnable deletion = () -> {
            fired.set(true);
            if (vanishing.equals("PARENT")) {
                deleteOnline("/api/wishlist/{id}", itemId);
            } else if (option) {
                deleteOnline("/api/wishlist/" + itemId + "/options/{id}", targetId);
            } else {
                deleteOnline("/api/wishlist/" + itemId + "/price-snapshots/{id}", targetId);
            }
        };
        arm(step, afterCall(step.call, deletion));

        String type = option ? "PURCHASE_OPTION" : "PRICE_SNAPSHOT";
        String payload = option
                ? """
                  {"item":{"serverId":%d},"merchant":"Nova","kind":"CASH","basePrice":90.00}
                  """.formatted(itemId)
                : """
                  {"purchaseOption":{"serverId":%d},"merchant":"Loja","paymentKind":"CASH",
                   "basePrice":90.00,"observedOn":"2026-07-15"}
                  """.formatted(optionId);
        JsonNode result = replay(operation == SyncOperation.UPDATE
                ? update(UUID.randomUUID(), type, targetId, 0, payload)
                : deleteMutation(UUID.randomUUID(), type, targetId, 0));

        assertThat(fired).as("the deletion happened mid-replay").isTrue();
        assertRemoteDeleted(result);
    }

    private void arm(Step step, Answer<Object> answer) {
        switch (step) {
            case OPTION_HANDLER_LOOKUP ->
                    doAnswer(answer).when(resolver).findPurchaseOption(any(), any());
            case OPTION_SERVICE_LOOKUP, SNAPSHOT_SERVICE_OPTION_LOOKUP ->
                    doAnswer(answer).when(optionRepository)
                            .findByIdAndItemIdAndItemUserId(any(), any(), any());
            case OPTION_SERVICE_UPDATED ->
                    doAnswer(answer).when(wishlistService).updateOption(any(), any(), any());
            case SNAPSHOT_HANDLER_LOOKUP ->
                    doAnswer(answer).when(resolver).findPriceSnapshot(any(), any());
            case SNAPSHOT_SHOWN_ITEM_LOOKUP, SNAPSHOT_SERVICE_ITEM_LOOKUP ->
                    doAnswer(answer).when(itemRepository).findByIdAndUserId(any(), any());
            case SNAPSHOT_SHOWN_LOOKUP, SNAPSHOT_SERVICE_LOOKUP ->
                    doAnswer(answer).when(snapshotRepository)
                            .findByIdAndItemIdAndUserId(any(), any(), any());
            case SNAPSHOT_SERVICE_UPDATED ->
                    doAnswer(answer).when(priceHistoryService).update(any(), any(), any());
            case SNAPSHOT_SERVICE_DELETED ->
                    doAnswer(answer).when(priceHistoryService).delete(any(), any());
        }
    }

    // A reference Hibernate fails to load, raw or translated by Spring.

    static Stream<RuntimeException> unloadableReferences() {
        return Stream.of(new EntityNotFoundException("No row for com.finora.Entity"),
                new JpaObjectRetrievalFailureException(
                        new EntityNotFoundException("No row for com.finora.Entity")));
    }

    @ParameterizedTest
    @MethodSource("unloadableReferences")
    void anUnloadableReferenceUnderAnExistingTargetStaysAMissingReference(
            RuntimeException failure) throws Exception {
        long itemId = createWishlistItemOnline(user, "Notebook");
        long optionId = createOptionOnline(itemId);
        doThrow(failure).when(wishlistService).updateOption(any(), any(), any());

        JsonNode result = replay(update(UUID.randomUUID(), "PURCHASE_OPTION", optionId, 0, """
                {"item":{"serverId":%d},"merchant":"Nova","kind":"CASH","basePrice":90.00}
                """.formatted(itemId)));

        assertThat(result.get("status").stringValue()).isEqualTo("REJECTED");
        assertThat(result.get("error").get("code").stringValue())
                .isEqualTo("SYNC_REFERENCE_NOT_FOUND");
        assertThat(result.get("error").get("detail").stringValue()).doesNotContain("com.finora");
    }

    @ParameterizedTest
    @MethodSource("unloadableReferences")
    void anUnloadableReferenceUnderAVanishedTargetIsARemoteDelete(RuntimeException failure)
            throws Exception {
        long itemId = createWishlistItemOnline(user, "Notebook");
        long optionId = createOptionOnline(itemId);
        doAnswer(invocation -> {
            CompletableFuture.runAsync(() -> deleteOnline("/api/wishlist/{id}", itemId)).join();
            throw failure;
        }).when(wishlistService).updateOption(any(), any(), any());

        assertRemoteDeleted(replay(update(UUID.randomUUID(), "PURCHASE_OPTION", optionId, 0, """
                {"item":{"serverId":%d},"merchant":"Nova","kind":"CASH","basePrice":90.00}
                """.formatted(itemId))));
    }

    // A domain rule refusing the edit of a record that is no longer there.

    @ParameterizedTest
    @ValueSource(booleans = {true, false})
    void aRuleRefusalYieldsToTheDeletionOfItsTarget(boolean deleted) throws Exception {
        long itemId = createWishlistItemOnline(user, "Notebook");
        long optionId = createOptionOnline(itemId);
        if (deleted) {
            doAnswer(afterCall(1, () -> deleteOnline(
                    "/api/wishlist/" + itemId + "/options/{id}", optionId)))
                    .when(optionRepository).findByIdAndItemIdAndItemUserId(any(), any(), any());
        }

        JsonNode result = replay(update(UUID.randomUUID(), "PURCHASE_OPTION", optionId, 0, """
                {"item":{"serverId":%d},"merchant":"Nova","kind":"CASH","basePrice":90.00,
                 "installmentCount":2,"installmentAmount":45.00}
                """.formatted(itemId)));

        if (deleted) {
            assertRemoteDeleted(result);
        } else {
            assertThat(result.get("status").stringValue()).isEqualTo("REJECTED");
            assertThat(result.get("error").get("code").stringValue())
                    .isEqualTo("OPTION_CASH_WITH_INSTALLMENTS");
        }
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
        return afterCall(1, () -> deleteOnline(path, id));
    }

    /** Runs the real call; after the given one, runs the deletion on another thread. */
    private static Answer<Object> afterCall(int call, Runnable deletion) {
        AtomicInteger calls = new AtomicInteger();
        return invocation -> {
            // The spy's own default answer: callRealMethod() cannot reach the
            // implementation behind a repository proxy.
            Object real = mockingDetails(invocation.getMock()).getMockCreationSettings()
                    .getDefaultAnswer().answer(invocation);
            if (calls.incrementAndGet() == call) {
                CompletableFuture.runAsync(deletion).join();
            }
            return real;
        };
    }

    private long createOptionOnline(long itemId) throws Exception {
        return postForId("/api/wishlist/%d/options".formatted(itemId),
                "{\"merchant\":\"Loja\",\"kind\":\"CASH\",\"basePrice\":100.00}");
    }

    private long createSnapshotOnline(long itemId) throws Exception {
        return postForId("/api/wishlist/%d/price-snapshots".formatted(itemId), """
                {"clientRequestId":"%s","merchant":"Loja","paymentKind":"CASH",
                 "basePrice":100.00,"observedOn":"2026-07-15","updateLinkedOption":false}
                """.formatted(UUID.randomUUID()));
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
