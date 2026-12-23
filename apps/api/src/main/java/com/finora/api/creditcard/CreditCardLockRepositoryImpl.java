package com.finora.api.creditcard;

import jakarta.persistence.EntityManager;
import jakarta.persistence.LockModeType;
import java.util.Optional;

class CreditCardLockRepositoryImpl implements CreditCardLockRepository {

    private final EntityManager entityManager;

    CreditCardLockRepositoryImpl(EntityManager entityManager) {
        this.entityManager = entityManager;
    }

    @Override
    public Optional<CreditCard> findByIdAndUserIdForUpdate(Long id, Long userId) {
        Optional<CreditCard> card = entityManager
                .createQuery("select c from CreditCard c where c.id = :id and c.userId = :userId",
                        CreditCard.class)
                .setParameter("id", id)
                .setParameter("userId", userId)
                .setLockMode(LockModeType.PESSIMISTIC_WRITE)
                .getResultStream()
                .findFirst();
        // The query alone keeps the values of an already loaded instance. It
        // has flushed any pending change of the card, so the reload keeps it.
        card.ifPresent(locked -> entityManager.refresh(locked, LockModeType.PESSIMISTIC_WRITE));
        return card;
    }
}
