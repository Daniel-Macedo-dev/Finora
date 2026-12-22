package com.finora.api.offlinesync;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mockingDetails;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.finora.api.account.AccountRepository;
import com.finora.api.budget.BudgetRepository;
import com.finora.api.category.CategoryRepository;
import com.finora.api.category.CategoryType;
import com.finora.api.creditcard.CreditCardRepository;
import com.finora.api.goal.GoalRepository;
import com.finora.api.transaction.TransactionRepository;
import com.finora.api.transaction.TransactionService;
import com.finora.api.wishlist.PriceSnapshotRepository;
import com.finora.api.wishlist.PurchaseOptionRepository;
import com.finora.api.wishlist.WishlistItemRepository;
import com.finora.api.wishlist.WishlistService;
import jakarta.persistence.EntityManager;
import jakarta.persistence.PersistenceContext;
import java.nio.charset.StandardCharsets;
import java.sql.SQLException;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.stream.Stream;
import org.hibernate.JDBCException;
import org.hibernate.exception.ConstraintViolationException;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.MethodSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockito.stubbing.Answer;
import org.postgresql.util.PSQLException;
import org.postgresql.util.ServerErrorMessage;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.dao.CannotAcquireLockException;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.MediaType;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;

/**
 * The database refusing a replayed write: something the mutation names was
 * deleted while it ran, or a rule of the schema holds the record in place.
 *
 * <p>As in {@link OfflineSyncVanishedTargetTest}, the interleaving is forced:
 * a spy lets the real call run and then deletes through the public API on
 * another thread, so the delete is committed before the replay writes.
 */
class OfflineSyncDeletedReferenceTest extends OfflineSyncTestSupport {

    @MockitoSpyBean
    private ResourceResolver resolver;

    @MockitoSpyBean
    private TransactionService transactionService;

    @MockitoSpyBean
    private WishlistService wishlistService;

    @MockitoSpyBean
    private CategoryRepository categories;

    @MockitoSpyBean
    private AccountRepository accounts;

    @MockitoSpyBean
    private CreditCardRepository cards;

    @MockitoSpyBean
    private WishlistItemRepository items;

    @MockitoSpyBean
    private PurchaseOptionRepository options;

    @MockitoSpyBean
    private BudgetRepository budgets;

    @Autowired
    private TransactionRepository transactions;

    @Autowired
    private GoalRepository goals;

    @Autowired
    private PriceSnapshotRepository snapshots;

    @Autowired
    private MutationReceiptRepository receipts;

    @PersistenceContext
    private EntityManager entityManager;

    private TestUser user;
    private Long foodCategory;

    @BeforeEach
    void setUp() throws Exception {
        user = registerUser();
        foodCategory = categoryId(user, "Alimentação", CategoryType.EXPENSE);
    }

    // Category.

    @Test
    void aTransactionUpdateToACategoryDeletedBeforeTheFlush() throws Exception {
        long id = createTransactionOnline(user, foodCategory, "10.00", "Original");
        long spare = createCategory();
        doAnswer(afterCall(1, () -> deleteOnline("/api/categories/{id}", spare)))
                .when(transactionService).update(any(), any());
        UUID mutationId = UUID.randomUUID();

        JsonNode result = settle(mutationId, update(mutationId, "TRANSACTION", id, 0,
                transactionPayload(spare, "20.00", "Editada")));

        assertMissingReference(result, "Categoria", spare);
        assertThat(getJson("/api/transactions/" + id).get("description").stringValue())
                .isEqualTo("Original");
    }

    @Test
    void aTransactionCreatedInACategoryDeletedBeforeTheInsert() throws Exception {
        long spare = createCategory();
        doAnswer(afterCall(1, () -> deleteOnline("/api/categories/{id}", spare)))
                .when(categories).findByIdAndUserId(any(), any());
        UUID mutationId = UUID.randomUUID();
        UUID clientId = UUID.randomUUID();

        JsonNode result = settle(mutationId, create(mutationId, "TRANSACTION", clientId,
                transactionPayload(spare, "20.00", "Nova")));

        assertMissingReference(result, "Categoria", spare);
        assertThat(transactions.findByUserIdAndClientResourceId(user.id(), clientId)).isEmpty();
    }

    // A budget's category cannot change, and an existing budget holds its
    // category in place, so only the CREATE can lose it.
    @Test
    void aBudgetCreatedInACategoryDeletedBeforeTheInsert() throws Exception {
        long spare = createCategory();
        doAnswer(afterCall(1, () -> deleteOnline("/api/categories/{id}", spare)))
                .when(categories).findByIdAndUserId(any(), any());
        UUID mutationId = UUID.randomUUID();
        UUID clientId = UUID.randomUUID();

        JsonNode result = settle(mutationId,
                create(mutationId, "BUDGET", clientId, budgetPayload("2026-07", spare)));

        assertMissingReference(result, "Categoria", spare);
        assertThat(budgets.findByUserIdAndClientResourceId(user.id(), clientId)).isEmpty();
    }

    @Test
    void aWishlistItemCreatedInACategoryDeletedBeforeTheInsert() throws Exception {
        long spare = createCategory();
        doAnswer(afterCall(1, () -> deleteOnline("/api/categories/{id}", spare)))
                .when(categories).findByIdAndUserId(any(), any());
        UUID mutationId = UUID.randomUUID();
        UUID clientId = UUID.randomUUID();

        JsonNode result = settle(mutationId,
                create(mutationId, "WISHLIST_ITEM", clientId, itemPayload("Notebook", spare)));

        assertMissingReference(result, "Categoria", spare);
        assertThat(items.findByUserIdAndClientResourceId(user.id(), clientId)).isEmpty();
    }

    @Test
    void aWishlistItemUpdateToACategoryDeletedBeforeTheFlush() throws Exception {
        long itemId = createWishlistItemOnline(user, "Notebook");
        long spare = createCategory();
        doAnswer(afterCall(1, () -> deleteOnline("/api/categories/{id}", spare)))
                .when(wishlistService).update(any(), any());
        UUID mutationId = UUID.randomUUID();

        JsonNode result = settle(mutationId, update(mutationId, "WISHLIST_ITEM", itemId, 0,
                itemPayload("Editado", spare)));

        assertMissingReference(result, "Categoria", spare);
        assertThat(getJson("/api/wishlist/" + itemId).get("name").stringValue())
                .isEqualTo("Notebook");
    }

    // Account.

    @Test
    void aTransactionUpdateToAnAccountDeletedBeforeTheFlush() throws Exception {
        long id = createTransactionOnline(user, foodCategory, "10.00", "Original");
        long account = createAccount();
        doAnswer(afterCall(1, () -> deleteOnline("/api/accounts/{id}", account)))
                .when(transactionService).update(any(), any());
        UUID mutationId = UUID.randomUUID();

        JsonNode result = settle(mutationId, update(mutationId, "TRANSACTION", id, 0,
                accountPayload(account, "Editada")));

        assertMissingReference(result, "Conta", account);
        assertThat(getJson("/api/transactions/" + id).get("description").stringValue())
                .isEqualTo("Original");
    }

    @Test
    void aTransactionCreatedInAnAccountDeletedBeforeTheInsert() throws Exception {
        long account = createAccount();
        doAnswer(afterCall(1, () -> deleteOnline("/api/accounts/{id}", account)))
                .when(accounts).findByIdAndUserId(any(), any());
        UUID mutationId = UUID.randomUUID();
        UUID clientId = UUID.randomUUID();

        JsonNode result = settle(mutationId,
                create(mutationId, "TRANSACTION", clientId, accountPayload(account, "Nova")));

        assertMissingReference(result, "Conta", account);
        assertThat(transactions.findByUserIdAndClientResourceId(user.id(), clientId)).isEmpty();
    }

    // Credit card.

    @Test
    void aPurchaseOptionCreatedWithACardDeletedBeforeTheInsert() throws Exception {
        long itemId = createWishlistItemOnline(user, "Notebook");
        long card = createCard();
        doAnswer(afterCall(1, () -> deleteOnline("/api/credit-cards/{id}", card)))
                .when(cards).findByIdAndUserId(any(), any());
        UUID mutationId = UUID.randomUUID();
        UUID clientId = UUID.randomUUID();

        JsonNode result = settle(mutationId,
                create(mutationId, "PURCHASE_OPTION", clientId, cardOptionPayload(itemId, card)));

        assertMissingReference(result, "Cartão", card);
        assertThat(options.findByUserIdAndClientResourceId(user.id(), clientId)).isEmpty();
    }

    @Test
    void aPurchaseOptionUpdateToACardDeletedBeforeTheFlush() throws Exception {
        long itemId = createWishlistItemOnline(user, "Notebook");
        long optionId = createOptionOnline(itemId);
        long card = createCard();
        doAnswer(afterCall(1, () -> deleteOnline("/api/credit-cards/{id}", card)))
                .when(wishlistService).updateOption(any(), any(), any());
        UUID mutationId = UUID.randomUUID();

        JsonNode result = settle(mutationId, update(mutationId, "PURCHASE_OPTION", optionId, 0,
                cardOptionPayload(itemId, card)));

        assertMissingReference(result, "Cartão", card);
        assertThat(getJson("/api/wishlist/" + itemId).get("options").get(0)
                .get("merchant").stringValue()).isEqualTo("Loja");
    }

    // Parent wishlist item of a new child, deleted after the handler or the
    // service already found it.

    static Stream<Arguments> orphanedChildren() {
        return Stream.of("PURCHASE_OPTION", "PRICE_SNAPSHOT")
                .flatMap(type -> Stream.of("HANDLER", "SERVICE")
                        .flatMap(point -> Stream.of(true, false)
                                .map(byClientId -> Arguments.of(type, point, byClientId))));
    }

    @ParameterizedTest(name = "{0}, item deleted after the {1} lookup, by client id: {2}")
    @MethodSource("orphanedChildren")
    void aChildWhoseItemIsDeletedMidReplay(String type, String point, boolean byClientId)
            throws Exception {
        UUID itemClientId = UUID.randomUUID();
        replay(create(UUID.randomUUID(), "WISHLIST_ITEM", itemClientId,
                "{\"name\":\"Notebook\",\"priority\":\"HIGH\"}"));
        long itemId = items.findByUserIdAndClientResourceId(user.id(), itemClientId)
                .orElseThrow().getId();
        String parent = byClientId
                ? "{\"clientResourceId\":\"%s\"}".formatted(itemClientId)
                : "{\"serverId\":%d}".formatted(itemId);
        AtomicBoolean fired = new AtomicBoolean();
        Runnable deletion = () -> {
            fired.set(true);
            deleteOnline("/api/wishlist/{id}", itemId);
        };
        if (point.equals("HANDLER")) {
            doAnswer(afterCall(1, deletion)).when(resolver).findWishlistItem(any(), any());
        } else {
            // By server id the handler's own lookup is the first call.
            doAnswer(afterCall(byClientId ? 1 : 2, deletion))
                    .when(items).findByIdAndUserId(any(), any());
        }
        UUID mutationId = UUID.randomUUID();
        UUID clientId = UUID.randomUUID();
        String payload = type.equals("PURCHASE_OPTION")
                ? """
                  {"item":%s,"merchant":"Loja","kind":"CASH","basePrice":90.00}
                  """.formatted(parent)
                : """
                  {"item":%s,"merchant":"Loja","paymentKind":"CASH","basePrice":90.00,
                   "observedOn":"2026-07-15"}
                  """.formatted(parent);

        JsonNode result = settle(mutationId, create(mutationId, type, clientId, payload));

        assertThat(fired).isTrue();
        assertMissingParent(result, byClientId);
        assertThat(options.findByUserIdAndClientResourceId(user.id(), clientId)).isEmpty();
        assertThat(snapshots.findByUserIdAndClientRequestId(user.id(), clientId)).isEmpty();
    }

    // Purchase option an observation is linked to.

    @ParameterizedTest(name = "already linked: {0}, by client id: {1}")
    @CsvSource({"true,false", "true,true", "false,false", "false,true"})
    void aSnapshotUpdateWhoseOptionIsDeletedMidReplay(boolean linked, boolean byClientId)
            throws Exception {
        long itemId = createWishlistItemOnline(user, "Notebook");
        UUID optionClientId = UUID.randomUUID();
        long optionId = createOptionOffline(itemId, optionClientId);
        long snapshotId = createSnapshotOnline(itemId, linked ? optionId : null);
        doAnswer(afterCall(1,
                () -> deleteOnline("/api/wishlist/" + itemId + "/options/{id}", optionId)))
                .when(options).findByIdAndItemIdAndItemUserId(any(), any(), any());
        UUID mutationId = UUID.randomUUID();

        JsonNode result = settle(mutationId, update(mutationId, "PRICE_SNAPSHOT", snapshotId, 0,
                linkedSnapshotPayload(optionReference(optionId, optionClientId, byClientId))));

        assertMissingParent(result, byClientId);
        assertThat(snapshots.findById(snapshotId).orElseThrow().getBasePrice())
                .isEqualByComparingTo("100.00");
    }

    @ParameterizedTest(name = "by client id: {0}")
    @ValueSource(booleans = {true, false})
    void aSnapshotCreatedForAnOptionDeletedBeforeTheInsert(boolean byClientId) throws Exception {
        long itemId = createWishlistItemOnline(user, "Notebook");
        UUID optionClientId = UUID.randomUUID();
        long optionId = createOptionOffline(itemId, optionClientId);
        doAnswer(afterCall(1,
                () -> deleteOnline("/api/wishlist/" + itemId + "/options/{id}", optionId)))
                .when(options).findByIdAndItemIdAndItemUserId(any(), any(), any());
        UUID mutationId = UUID.randomUUID();
        UUID clientId = UUID.randomUUID();

        JsonNode result = settle(mutationId, create(mutationId, "PRICE_SNAPSHOT", clientId, """
                {"item":{"serverId":%d},"purchaseOption":%s,"merchant":"Loja",
                 "paymentKind":"CASH","basePrice":90.00,"observedOn":"2026-07-15"}
                """.formatted(itemId,
                optionReference(optionId, optionClientId, byClientId))));

        assertMissingParent(result, byClientId);
        assertThat(snapshots.findByUserIdAndClientRequestId(user.id(), clientId)).isEmpty();
    }

    // A record another ledger still points at.

    @Test
    void deletingAPurchasedWishlistItemSaysItIsStillInUse() throws Exception {
        long itemId = postForId("/api/wishlist", itemPayload("Notebook", foodCategory));
        long optionId = createOptionOnline(itemId);
        mockMvc.perform(post("/api/wishlist/{id}/purchase", itemId)
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"optionId\":%d}".formatted(optionId)))
                .andExpect(status().is2xxSuccessful());
        long version = getJson("/api/wishlist/" + itemId).get("version").asLong();
        UUID mutationId = UUID.randomUUID();

        JsonNode result = settle(mutationId,
                deleteMutation(mutationId, "WISHLIST_ITEM", itemId, version));

        assertStillInUse(result);
        assertThat(getJson("/api/wishlist/" + itemId).get("options").size()).isEqualTo(1);
    }

    // RESOURCE_ALREADY_EXISTS is kept for the same client resource sent twice.

    @ParameterizedTest
    @ValueSource(strings = {"TRANSACTION", "BUDGET", "GOAL", "WISHLIST_ITEM", "PURCHASE_OPTION"})
    void theSameClientResourceCreatedTwiceAlreadyExists(String type) throws Exception {
        long itemId = createWishlistItemOnline(user, "Notebook");
        UUID clientId = UUID.randomUUID();
        replay(create(UUID.randomUUID(), type, clientId, payloadOf(type, "2026-07", itemId)));
        UUID mutationId = UUID.randomUUID();

        // Another month, so a budget collides on the identity and not on its key.
        JsonNode result = settle(mutationId,
                create(mutationId, type, clientId, payloadOf(type, "2026-08", itemId)));

        assertAlreadyExists(result);
    }

    @Test
    void aBudgetForTheSameMonthAndCategoryCreatedMidReplayAlreadyExists() throws Exception {
        // The handler asks first, the service second.
        doAnswer(afterCall(2, () -> createOnline("/api/budgets",
                budgetPayload("2026-07", foodCategory))))
                .when(budgets).findByUserIdAndMonthRefAndCategoryId(any(), any(), any());
        UUID mutationId = UUID.randomUUID();
        UUID clientId = UUID.randomUUID();

        JsonNode result = replay(create(mutationId, "BUDGET", clientId,
                budgetPayload("2026-07", foodCategory)));

        assertAlreadyExists(result);
        assertThat(budgets.findByUserIdAndClientResourceId(user.id(), clientId)).isEmpty();
        assertThat(receipts.findByUserIdAndClientMutationId(user.id(), mutationId)).isEmpty();
    }

    // Any database error: the deletion of the mutation's own target outranks it.

    private enum DatabaseError {
        RAW_CONSTRAINT,
        TRANSLATED_CONSTRAINT,
        SERIALIZATION,
        TRANSLATED_LOCK,
        ABORTED_TRANSACTION;

        private boolean integrity() {
            return this == RAW_CONSTRAINT || this == TRANSLATED_CONSTRAINT;
        }
    }

    private void fail(DatabaseError error) {
        SQLException refused = new SQLException("refused", "23503");
        SQLException aborted = new SQLException("retry", "40001");
        switch (error) {
            case RAW_CONSTRAINT -> throw new ConstraintViolationException(
                    "refused", refused, "fk_unmapped");
            case TRANSLATED_CONSTRAINT -> throw new DataIntegrityViolationException("refused",
                    new ConstraintViolationException("refused", refused, "fk_unmapped"));
            case SERIALIZATION -> throw new JDBCException("retry", aborted);
            case TRANSLATED_LOCK -> throw new CannotAcquireLockException("retry", aborted);
            // A real one: PostgreSQL refuses everything else in this transaction.
            case ABORTED_TRANSACTION ->
                    entityManager.createNativeQuery("select 1/0").getSingleResult();
        }
    }

    static Stream<Arguments> databaseErrors() {
        return Stream.of(DatabaseError.values()).flatMap(error ->
                Stream.of(SyncOperation.UPDATE, SyncOperation.DELETE)
                        .map(operation -> Arguments.of(error, operation)));
    }

    @ParameterizedTest(name = "{0} on {1}")
    @MethodSource("databaseErrors")
    void aDatabaseErrorUnderAVanishedTargetIsARemoteDelete(
            DatabaseError error, SyncOperation operation) throws Exception {
        long id = createTransactionOnline(user, foodCategory, "10.00", "Original");
        AtomicBoolean armed = new AtomicBoolean(true);
        Answer<Object> answer = invocation -> {
            // The online delete goes through this same service method.
            if (!armed.getAndSet(false)) {
                return realCall(invocation);
            }
            CompletableFuture.runAsync(() -> deleteOnline("/api/transactions/{id}", id)).join();
            fail(error);
            return null;
        };
        arm(operation, answer);
        UUID mutationId = UUID.randomUUID();

        JsonNode result = settle(mutationId, transactionMutation(operation, mutationId, id));

        assertThat(result.get("status").stringValue()).as(result.toString()).isEqualTo("CONFLICT");
        assertThat(result.get("conflict").get("conflictType").stringValue())
                .isEqualTo("REMOTE_DELETED");
    }

    @ParameterizedTest(name = "{0} on {1}")
    @MethodSource("databaseErrors")
    void aDatabaseErrorUnderAnExistingTargetKeepsItsOwnAnswer(
            DatabaseError error, SyncOperation operation) throws Exception {
        long id = createTransactionOnline(user, foodCategory, "10.00", "Original");
        arm(operation, invocation -> {
            fail(error);
            return null;
        });
        String envelope = transactionMutation(operation, UUID.randomUUID(), id);

        if (error.integrity()) {
            assertStillInUse(replay(envelope));
        } else {
            // Passing trouble stays a server error, which the client retries.
            assertThatThrownBy(() -> sync(user, envelope))
                    .rootCause().isInstanceOf(SQLException.class)
                    .hasMessageNotContaining("current transaction is aborted");
        }
        assertThat(getJson("/api/transactions/" + id).get("description").stringValue())
                .isEqualTo("Original");
    }

    // A server with Portuguese messages: Hibernate reads the constraint's name
    // out of the English text, so here only the driver still has it.

    @ParameterizedTest(name = "{0} ({1}), translated by Spring: {2}")
    @CsvSource({
            "uq_budgets_user_month_category,23505,false",
            "uq_budgets_user_month_category,23505,true",
            "fk_transactions_category,23503,false",
            "fk_transactions_category,23503,true"})
    @SuppressWarnings("deprecation")
    void aConstraintNamedOnlyByTheDriverStillDecidesTheAnswer(
            String constraint, String sqlState, boolean translated) throws Exception {
        long id = createTransactionOnline(user, foodCategory, "10.00", "Original");
        PSQLException driver = new PSQLException(new ServerErrorMessage(
                "SERROR\0C" + sqlState + "\0Mo comando viola a restrição \"" + constraint
                        + "\"\0n" + constraint + "\0"));
        RuntimeException refused = new ConstraintViolationException("refused", driver, null);
        RuntimeException thrown = translated
                ? new DataIntegrityViolationException("refused", refused)
                : refused;
        arm(SyncOperation.UPDATE, invocation -> {
            throw thrown;
        });
        UUID mutationId = UUID.randomUUID();

        JsonNode result = settle(mutationId,
                transactionMutation(SyncOperation.UPDATE, mutationId, id));

        if (sqlState.equals("23505")) {
            assertAlreadyExists(result);
        } else {
            assertStillInUse(result);
        }
    }

    private void arm(SyncOperation operation, Answer<Object> answer) {
        if (operation == SyncOperation.UPDATE) {
            doAnswer(answer).when(transactionService).update(any(), any());
        } else {
            doAnswer(answer).when(transactionService).delete(any());
        }
    }

    private String transactionMutation(SyncOperation operation, UUID mutationId, long id) {
        return operation == SyncOperation.UPDATE
                ? update(mutationId, "TRANSACTION", id, 0,
                        transactionPayload(foodCategory, "20.00", "Editada"))
                : deleteMutation(mutationId, "TRANSACTION", id, 0);
    }

    // What every refused mutation owes the person, whatever refused it.

    /**
     * Replays the mutation beside an unrelated one, then again on its own: the
     * neighbour applies, nothing is recorded, the answer is stable and speaks no
     * database or Java.
     */
    private JsonNode settle(UUID mutationId, String envelope) throws Exception {
        UUID neighbour = UUID.randomUUID();
        JsonNode results = syncResults(user, envelope, create(UUID.randomUUID(), "GOAL",
                neighbour, "{\"name\":\"Vizinha\",\"targetAmount\":500.00}"));
        JsonNode first = results.get(0);

        assertThat(results.get(1).get("status").stringValue()).isEqualTo("APPLIED");
        assertThat(goals.findByUserIdAndClientResourceId(user.id(), neighbour)).isPresent();
        assertThat(comparable(replay(envelope))).isEqualTo(comparable(first));
        assertThat(receipts.findByUserIdAndClientMutationId(user.id(), mutationId)).isEmpty();
        assertThat(first.toString())
                .doesNotContainPattern("fk_|uq_|_fkey|SQL|Exception|org\\.|com\\.");
        return first;
    }

    /**
     * A deleted target is described in general words by the replay that runs
     * into the deletion, and by name from then on. The answer is the same.
     */
    private static JsonNode comparable(JsonNode result) {
        JsonNode copy = result.deepCopy();
        if (copy.path("conflict").path("conflictType").asString("").equals("REMOTE_DELETED")) {
            ((ObjectNode) copy.get("conflict")).remove("detail");
        }
        return copy;
    }

    private static void assertError(JsonNode result, String status, String code) {
        assertThat(result.get("status").stringValue()).as(result.toString()).isEqualTo(status);
        assertThat(result.get("error").get("code").stringValue()).isEqualTo(code);
    }

    private static void assertMissingReference(JsonNode result, String resource, long id) {
        assertError(result, "REJECTED", "SYNC_REFERENCE_NOT_FOUND");
        assertThat(result.get("error").get("detail").stringValue())
                .isEqualTo(resource + " não encontrado(a): " + id);
    }

    private static void assertMissingParent(JsonNode result, boolean byClientId) {
        if (byClientId) {
            assertError(result, "DEPENDENCY_MISSING", "SYNC_DEPENDENCY_MISSING");
        } else {
            assertError(result, "REJECTED", "SYNC_DEPENDENCY_NOT_FOUND");
        }
    }

    private static void assertStillInUse(JsonNode result) {
        assertError(result, "REJECTED", "SYNC_CONFLICTING_WRITE");
        assertThat(result.get("error").get("detail").stringValue())
                .isEqualTo("A operação conflita com outros dados no servidor e não foi aplicada.");
    }

    private static void assertAlreadyExists(JsonNode result) {
        assertThat(result.get("status").stringValue()).as(result.toString()).isEqualTo("CONFLICT");
        assertThat(result.get("conflict").get("conflictType").stringValue())
                .isEqualTo("RESOURCE_ALREADY_EXISTS");
    }

    // Fixtures.

    private String payloadOf(String type, String month, long itemId) {
        return switch (type) {
            case "TRANSACTION" -> transactionPayload(foodCategory, "20.00", "Repetida");
            case "BUDGET" -> budgetPayload(month, foodCategory);
            case "GOAL" -> "{\"name\":\"Reserva\",\"targetAmount\":500.00}";
            case "WISHLIST_ITEM" -> "{\"name\":\"Fone\",\"priority\":\"LOW\"}";
            default -> """
                    {"item":{"serverId":%d},"merchant":"Loja","kind":"CASH","basePrice":90.00}
                    """.formatted(itemId);
        };
    }

    private static String budgetPayload(String month, long categoryId) {
        return "{\"month\":\"%s\",\"categoryId\":%d,\"limitAmount\":900.00}"
                .formatted(month, categoryId);
    }

    private static String itemPayload(String name, long categoryId) {
        return "{\"name\":\"%s\",\"priority\":\"HIGH\",\"categoryId\":%d}"
                .formatted(name, categoryId);
    }

    private String accountPayload(long accountId, String description) {
        return """
                {"type":"EXPENSE","amount":20.00,"description":"%s","date":"2026-07-15",
                 "categoryId":%d,"accountId":%d}
                """.formatted(description, foodCategory, accountId);
    }

    private static String cardOptionPayload(long itemId, long cardId) {
        return """
                {"item":{"serverId":%d},"merchant":"Nova","kind":"INSTALLMENT","basePrice":90.00,
                 "installmentCount":2,"installmentAmount":45.00,"creditCardId":%d}
                """.formatted(itemId, cardId);
    }

    private static String optionReference(long serverId, UUID clientId, boolean byClientId) {
        return byClientId
                ? "{\"clientResourceId\":\"%s\"}".formatted(clientId)
                : "{\"serverId\":%d}".formatted(serverId);
    }

    private static String linkedSnapshotPayload(String option) {
        return """
                {"purchaseOption":%s,"merchant":"Loja","paymentKind":"CASH",
                 "basePrice":90.00,"observedOn":"2026-07-15"}
                """.formatted(option);
    }

    private long createCategory() throws Exception {
        return postForId("/api/categories", "{\"name\":\"Passageira\",\"type\":\"EXPENSE\"}");
    }

    private long createAccount() throws Exception {
        return postForId("/api/accounts",
                "{\"name\":\"Passageira\",\"type\":\"CHECKING\",\"openingBalance\":0}");
    }

    private long createCard() throws Exception {
        return postForId("/api/credit-cards", """
                {"name":"Passageiro","brand":"VISA","creditLimit":1000.00,
                 "closingDay":1,"dueDay":10}
                """);
    }

    private long createOptionOnline(long itemId) throws Exception {
        return postForId("/api/wishlist/%d/options".formatted(itemId),
                "{\"merchant\":\"Loja\",\"kind\":\"CASH\",\"basePrice\":100.00}");
    }

    private long createOptionOffline(long itemId, UUID clientId) throws Exception {
        replay(create(UUID.randomUUID(), "PURCHASE_OPTION", clientId, """
                {"item":{"serverId":%d},"merchant":"Loja","kind":"CASH","basePrice":100.00}
                """.formatted(itemId)));
        return options.findByUserIdAndClientResourceId(user.id(), clientId).orElseThrow().getId();
    }

    private long createSnapshotOnline(long itemId, Long optionId) throws Exception {
        return postForId("/api/wishlist/%d/price-snapshots".formatted(itemId), """
                {"clientRequestId":"%s","purchaseOptionId":%s,"merchant":"Loja",
                 "paymentKind":"CASH","basePrice":100.00,"observedOn":"2026-07-15",
                 "updateLinkedOption":false}
                """.formatted(UUID.randomUUID(), optionId));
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

    private void createOnline(String path, String payload) {
        try {
            postForId(path, payload);
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    private JsonNode getJson(String path) throws Exception {
        String body = mockMvc.perform(get(path).cookie(user.session()))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        return objectMapper.readTree(body);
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

    /**
     * The spy's own default answer: callRealMethod() cannot reach the
     * implementation behind a repository proxy.
     */
    private static Object realCall(org.mockito.invocation.InvocationOnMock invocation)
            throws Throwable {
        return mockingDetails(invocation.getMock()).getMockCreationSettings()
                .getDefaultAnswer().answer(invocation);
    }

    /** Runs the real call; after the given one, runs the other writer on another thread. */
    private static Answer<Object> afterCall(int call, Runnable otherWriter) {
        AtomicInteger calls = new AtomicInteger();
        return invocation -> {
            Object real = realCall(invocation);
            if (calls.incrementAndGet() == call) {
                CompletableFuture.runAsync(otherWriter).join();
            }
            return real;
        };
    }
}
