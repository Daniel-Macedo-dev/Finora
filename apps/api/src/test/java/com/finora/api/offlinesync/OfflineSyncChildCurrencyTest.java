package com.finora.api.offlinesync;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import tools.jackson.databind.JsonNode;

/**
 * A queued purchase option or price observation carries amounts typed in the
 * base currency its device saw. It may only be attached to an item denominated
 * in that same currency: the amounts are never silently reread in another one.
 *
 * <p>The comparison is against the <em>item's</em> currency, not the current
 * base, so it also protects an item that was created online in a currency other
 * than the base.
 */
class OfflineSyncChildCurrencyTest extends OfflineSyncTestSupport {

    private static final String OPTION = "PURCHASE_OPTION";
    private static final String SNAPSHOT = "PRICE_SNAPSHOT";

    @Autowired
    private MutationReceiptRepository receipts;

    private TestUser user;

    @BeforeEach
    void setUp() throws Exception {
        user = registerUser();
    }

    // ---- the stale-child case --------------------------------------------

    @ParameterizedTest
    @ValueSource(strings = {OPTION, SNAPSHOT})
    void aChildQueuedUnderBrlIsRefusedOnceItsItemWasRetriedUnderUsd(String childType)
            throws Exception {
        changeBaseTo(user, "USD");
        UUID itemId = UUID.randomUUID();
        String itemPayload = "{\"name\":\"Notebook\",\"priority\":\"HIGH\"}";

        // The item itself is the first conflict; the user resolves it under USD.
        assertConflictBaseChanged(syncResults(user, withBase(
                create(UUID.randomUUID(), "WISHLIST_ITEM", itemId, itemPayload), "BRL")).get(0));
        JsonNode retried = syncResults(user, withBase(
                create(UUID.randomUUID(), "WISHLIST_ITEM", itemId, itemPayload), "USD")).get(0);
        assertThat(retried.get("status").stringValue()).isEqualTo("APPLIED");
        long itemServerId = retried.get("resourceId").asLong();
        mockMvc.perform(get("/api/wishlist/{id}", itemServerId).cookie(user.session()))
                .andExpect(jsonPath("$.currency").value("USD"));

        // The child, still queued under BRL, must not land on the USD item.
        UUID mutationId = UUID.randomUUID();
        JsonNode child = syncResults(user, withBase(
                childCreate(childType, mutationId, itemRef(itemId)), "BRL")).get(0);

        assertConflictBaseChanged(child);
        assertThat(optionIds(child.get("conflict").get("resolutionOptions")))
                .containsExactlyInAnyOrder("EDIT_AND_RETRY", "DISCARD_LOCAL");
        assertThat(child.get("conflict").get("detail").stringValue())
                .contains("BRL").contains("USD");
        assertThat(childCount(childType, itemServerId)).as("nothing written").isZero();
        assertThat(receipts.findByUserIdAndClientMutationId(user.id(), mutationId))
                .as("no receipt: the refusal is not a decision to remember").isEmpty();
    }

    @ParameterizedTest
    @ValueSource(strings = {OPTION, SNAPSHOT})
    void aChildWithNoBaseCurrencyIsReadAsBrlAndRefusedOnAUsdItem(String childType)
            throws Exception {
        long itemServerId = usdItemApplied();

        JsonNode child = syncResults(user, childCreate(childType, UUID.randomUUID(),
                "{\"serverId\":%d}".formatted(itemServerId))).get(0);

        assertConflictBaseChanged(child);
        assertThat(childCount(childType, itemServerId)).isZero();
    }

    // ---- the child agrees with its item ----------------------------------

    @ParameterizedTest
    @ValueSource(strings = {OPTION, SNAPSHOT})
    void aChildQueuedUnderTheItemCurrencyApplies(String childType) throws Exception {
        long itemServerId = usdItemApplied();

        JsonNode child = syncResults(user, withBase(childCreate(childType, UUID.randomUUID(),
                "{\"serverId\":%d}".formatted(itemServerId)), "USD")).get(0);

        assertThat(child.get("status").stringValue()).isEqualTo("APPLIED");
        assertThat(childCount(childType, itemServerId)).isEqualTo(1);
    }

    @ParameterizedTest
    @ValueSource(strings = {OPTION, SNAPSHOT})
    void aLegacyChildWithNoBaseCurrencyAppliesOnABrlItemUnderTheBrlBase(String childType)
            throws Exception {
        long itemServerId = createWishlistItemOnline(user, "Notebook");

        JsonNode child = syncResults(user, childCreate(childType, UUID.randomUUID(),
                "{\"serverId\":%d}".formatted(itemServerId))).get(0);

        assertThat(child.get("status").stringValue()).isEqualTo("APPLIED");
        assertThat(childCount(childType, itemServerId)).isEqualTo(1);
    }

    @ParameterizedTest
    @ValueSource(strings = {OPTION, SNAPSHOT})
    void aChildOfAnItemCreatedOnlineInAnotherCurrencyFollowsTheItemNotTheBase(String childType)
            throws Exception {
        long itemServerId = createEurItemOnline();
        String itemRef = "{\"serverId\":%d}".formatted(itemServerId);

        // The base is BRL, and so is what a legacy or BRL-queued child saw.
        assertConflictBaseChanged(syncResults(user,
                childCreate(childType, UUID.randomUUID(), itemRef)).get(0));
        assertConflictBaseChanged(syncResults(user, withBase(
                childCreate(childType, UUID.randomUUID(), itemRef), "BRL")).get(0));
        assertThat(childCount(childType, itemServerId)).isZero();

        JsonNode agreeing = syncResults(user, withBase(
                childCreate(childType, UUID.randomUUID(), itemRef), "EUR")).get(0);
        assertThat(agreeing.get("status").stringValue()).isEqualTo("APPLIED");
        assertThat(childCount(childType, itemServerId)).isEqualTo(1);
    }

    // ---- other rules stay where they were --------------------------------

    @ParameterizedTest
    @ValueSource(strings = {OPTION, SNAPSHOT})
    void anotherOwnersItemIsStillNotFoundBeforeAnyCurrencyComparison(String childType)
            throws Exception {
        TestUser owner = registerUser("Dono");
        long theirItem = createWishlistItemOnline(owner, "Notebook do dono");

        // A base that disagrees with the item on purpose: if the currency check
        // ran first, the answer would differ from the plain "not there".
        JsonNode attempt = syncResults(user, withBase(childCreate(childType, UUID.randomUUID(),
                "{\"serverId\":%d}".formatted(theirItem)), "EUR")).get(0);

        assertThat(attempt.get("status").stringValue()).isEqualTo("REJECTED");
        assertThat(attempt.get("error").get("code").stringValue())
                .isEqualTo("SYNC_DEPENDENCY_NOT_FOUND");
        assertThat(childCount(owner, childType, theirItem)).isZero();
    }

    // ---- helpers ---------------------------------------------------------

    private static String itemRef(UUID clientResourceId) {
        return "{\"clientResourceId\":\"%s\"}".formatted(clientResourceId);
    }

    private static String childCreate(String childType, UUID mutationId, String itemRef) {
        String payload = childType.equals(OPTION)
                ? """
                  {"item":%s,"merchant":"Loja","kind":"CASH","basePrice":100.00}
                  """.formatted(itemRef)
                : """
                  {"item":%s,"merchant":"Loja","paymentKind":"CASH","basePrice":100.00,
                   "observedOn":"2026-07-15"}
                  """.formatted(itemRef);
        return create(mutationId, childType, UUID.randomUUID(), payload);
    }

    private static List<String> optionIds(JsonNode options) {
        return options.valueStream().map(JsonNode::stringValue).toList();
    }

    private void assertConflictBaseChanged(JsonNode result) {
        assertThat(result.get("status").stringValue()).isEqualTo("CONFLICT");
        assertThat(result.get("conflict").get("conflictType").stringValue())
                .isEqualTo("BASE_CURRENCY_CHANGED");
    }

    /** A USD item: the base moved to USD first, then the item was created under it. */
    private long usdItemApplied() throws Exception {
        changeBaseTo(user, "USD");
        JsonNode item = syncResults(user, withBase(create(UUID.randomUUID(), "WISHLIST_ITEM",
                UUID.randomUUID(), "{\"name\":\"Notebook\",\"priority\":\"HIGH\"}"), "USD")).get(0);
        assertThat(item.get("status").stringValue()).isEqualTo("APPLIED");
        return item.get("resourceId").asLong();
    }

    private long createEurItemOnline() throws Exception {
        String body = mockMvc.perform(post("/api/wishlist")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"Notebook\",\"priority\":\"HIGH\",\"currency\":\"EUR\"}"))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.currency").value("EUR"))
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        return objectMapper.readTree(body).get("id").asLong();
    }

    private int childCount(String childType, long itemServerId) throws Exception {
        return childCount(user, childType, itemServerId);
    }

    /** Counts the item's children through the public API, as its owner sees them. */
    private int childCount(TestUser owner, String childType, long itemServerId) throws Exception {
        if (childType.equals(OPTION)) {
            String body = mockMvc.perform(get("/api/wishlist/{id}", itemServerId)
                            .cookie(owner.session()))
                    .andExpect(status().isOk())
                    .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
            return objectMapper.readTree(body).get("options").size();
        }
        String body = mockMvc.perform(get("/api/wishlist/{id}/price-snapshots", itemServerId)
                        .cookie(owner.session()))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        return objectMapper.readTree(body).get("content").size();
    }
}
