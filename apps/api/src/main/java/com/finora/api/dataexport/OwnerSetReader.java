package com.finora.api.dataexport;

import com.finora.api.account.Account;
import com.finora.api.category.Category;
import com.finora.api.creditcard.CreditCard;
import com.finora.api.dataexport.ExportRows.AccountRow;
import com.finora.api.dataexport.ExportRows.CategoryRow;
import com.finora.api.dataexport.ExportRows.CreditCardRow;
import com.finora.api.dataexport.ExportRows.GoalRow;
import com.finora.api.dataexport.ExportRows.WishlistRow;
import com.finora.api.goal.Goal;
import com.finora.api.wishlist.WishlistItem;
import jakarta.persistence.EntityManager;
import java.util.List;
import java.util.function.Function;
import org.springframework.stereotype.Component;

/**
 * Keyset readers of the five small sets (accounts, categories, credit cards,
 * goals, wishlist). Each call returns the owner's rows with {@code id > afterId},
 * by id, at most {@code limit}; no repository of another domain is touched.
 * Must be called inside a transaction.
 */
@Component
public class OwnerSetReader {

    private final EntityManager entityManager;

    public OwnerSetReader(EntityManager entityManager) {
        this.entityManager = entityManager;
    }

    public List<AccountRow> accounts(Long userId, long afterId, int limit) {
        return read(Account.class, "", userId, afterId, limit, AccountRow::from);
    }

    public List<CategoryRow> categories(Long userId, long afterId, int limit) {
        return read(Category.class, "", userId, afterId, limit, CategoryRow::from);
    }

    public List<CreditCardRow> creditCards(Long userId, long afterId, int limit) {
        return read(CreditCard.class, "left join fetch e.defaultPaymentAccount",
                userId, afterId, limit, CreditCardRow::from);
    }

    public List<GoalRow> goals(Long userId, long afterId, int limit) {
        return read(Goal.class, "", userId, afterId, limit, GoalRow::from);
    }

    public List<WishlistRow> wishlist(Long userId, long afterId, int limit) {
        return read(WishlistItem.class, "left join fetch e.category",
                userId, afterId, limit, WishlistRow::from);
    }

    private <E, R> List<R> read(Class<E> entity, String fetch, Long userId, long afterId,
            int limit, Function<E, R> toRow) {
        return entityManager.createQuery(
                        "select e from " + entity.getSimpleName() + " e " + fetch
                                + " where e.userId = :userId and e.id > :afterId order by e.id",
                        entity)
                .setParameter("userId", userId)
                .setParameter("afterId", afterId)
                .setMaxResults(limit)
                .getResultList()
                .stream()
                .map(toRow)
                .toList();
    }
}
