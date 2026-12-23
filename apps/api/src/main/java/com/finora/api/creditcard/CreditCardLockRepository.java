package com.finora.api.creditcard;

import java.util.Optional;

/** The one way to lock a card; part of {@link CreditCardRepository}. */
public interface CreditCardLockRepository {

    /**
     * Owner-scoped lookup that takes a pessimistic write lock on the card row
     * and returns the card as it is once the lock is held. Serializes
     * limit-consuming operations (purchase creation, wishlist execution,
     * cancellation): two concurrent purchases cannot both read a stale
     * available limit and overspend the card.
     *
     * <p>A card the transaction had already loaded is reloaded, so the limit,
     * cycle days and archived flag committed while waiting for the lock are
     * the ones that apply. Needs a transaction.
     */
    Optional<CreditCard> findByIdAndUserIdForUpdate(Long id, Long userId);
}
