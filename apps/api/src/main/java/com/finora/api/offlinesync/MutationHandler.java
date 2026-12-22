package com.finora.api.offlinesync;

import com.finora.api.common.money.CurrencyCode;
import com.finora.api.offlinesync.OfflineSyncDtos.ResourceTarget;
import java.util.UUID;
import tools.jackson.databind.JsonNode;

/**
 * Applies one resource type's offline mutations.
 *
 * <p>Dispatch is an explicit registry keyed by {@link SyncResourceType} — never
 * reflection, never a class name from the request. A handler that does not
 * exist simply cannot be reached.
 *
 * <p>Handlers reuse the domain services that already own the financial rules;
 * they exist to translate a queued envelope into those calls and to enforce the
 * offline-specific guards (ownership of referenced resources, optimistic
 * version comparison, protected-record refusal). They never restate a financial
 * rule and never call a controller.
 */
public interface MutationHandler {

    SyncResourceType resourceType();

    /**
     * Parses, validates and normalizes the raw payload into the canonical typed
     * form used both for the request fingerprint and for the mutation itself.
     *
     * <p>Pure by contract: no database access, no clock, no randomness. Two
     * calls with the same bytes must produce equal objects, otherwise a retry
     * could be mistaken for a different request.
     *
     * @return a record; {@code null} when the operation carries no payload
     * @throws SyncRejectedException when the payload is malformed or invalid
     */
    Object canonicalize(SyncOperation operation, JsonNode payload);

    /**
     * Whether this mutation's outcome depends on the user's base currency: the
     * server would denominate the written row in the base because the payload
     * names neither a currency nor an account that carries one. Such a mutation
     * is only safe to replay under the base the client saw when queuing it.
     *
     * <p>Pure, like {@link #canonicalize}: decided from the operation and the
     * canonical payload alone. Defaults to {@code false}; only handlers whose
     * writes can fall back to the base override it.
     */
    default boolean baseSensitive(SyncOperation operation, Object canonicalPayload) {
        return false;
    }

    /**
     * Checks the records this mutation names besides its own target, in the
     * order {@link #apply} meets them, and throws what a replay would answer
     * for the first one that is gone. Asked only after a failure that such a
     * deletion can explain. Defaults to naming nothing.
     *
     * @throws SyncRejectedException      when a named record no longer exists
     * @throws DependencyMissingException when a referenced offline parent is absent
     */
    default void requireReferences(Long userId, SyncOperation operation,
                                   Object canonicalPayload, ResourceResolver resolver) {
    }

    /**
     * Performs the mutation inside the caller's transaction.
     *
     * @throws SyncConflictException      when server state moved on
     * @throws SyncRejectedException      when a domain rule or ownership refuses it
     * @throws DependencyMissingException when a referenced offline parent is absent
     */
    AppliedMutation apply(MutationCommand command);

    /**
     * What actually happened, as the client needs to see it.
     *
     * @param clientResourceId the stable client identity, echoed for CREATE
     * @param resourceId       the server id (retained for DELETE as an audit anchor)
     * @param version          the new optimistic version, null after DELETE
     * @param result           the resource's public representation, null after DELETE
     */
    record AppliedMutation(UUID clientResourceId, Long resourceId, Long version, Object result) {
    }

    /**
     * One mutation, ready to apply.
     *
     * @param userId      always from the authenticated session, never the request
     * @param baseVersion the version the offline edit saw; null for CREATE
     * @param payload     the canonical object this handler produced
     * @param flush       forces pending changes to the database. An update must
     *                    call this before reading the new optimistic version:
     *                    Hibernate assigns it at flush time, so a version read
     *                    beforehand is the old one — and a client that stored it
     *                    would conflict with itself on its next edit.
     * @param observedBase the base currency the client saw when it queued this
     *                    mutation ({@code envelope.baseCurrency}, BRL when absent).
     *                    Amounts in the payload are denominated in it.
     */
    record MutationCommand(Long userId,
                           SyncOperation operation,
                           ResourceTarget target,
                           Long baseVersion,
                           Object payload,
                           ResourceResolver resolver,
                           Runnable flush,
                           CurrencyCode observedBase) {

        /**
         * Refuses a child created under a base other than the currency of the item
         * it attaches to. The amounts were typed in {@link #observedBase}; storing
         * them on an item denominated in another currency would silently reread
         * them there. Compared with the item, not with the current base, so an item
         * created online in another currency is covered too.
         *
         * @throws SyncConflictException BASE_CURRENCY_CHANGED, nothing written
         */
        public void requireItemCurrency(CurrencyCode itemCurrency) {
            if (observedBase != itemCurrency) {
                throw MutationExecutor.baseCurrencyConflict(
                        ("Esta operação foi criada offline com a moeda base %s, mas o item "
                                + "está em %s. Revise os valores na moeda do item e envie "
                                + "novamente, ou descarte a operação local.")
                                .formatted(observedBase, itemCurrency));
            }
        }
    }
}
