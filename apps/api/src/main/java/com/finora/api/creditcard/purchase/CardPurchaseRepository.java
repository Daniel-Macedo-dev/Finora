package com.finora.api.creditcard.purchase;

import java.util.Collection;
import java.util.List;
import java.util.Optional;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface CardPurchaseRepository extends JpaRepository<CardPurchase, Long> {

    Optional<CardPurchase> findByIdAndCardIdAndUserId(Long id, Long cardId, Long userId);

    Page<CardPurchase> findAllByCardIdAndUserIdOrderByPurchaseDateDescIdDesc(
            Long cardId, Long userId, Pageable pageable);

    List<CardPurchase> findTop5ByUserIdAndStatusOrderByPurchaseDateDescIdDesc(
            Long userId, PurchaseStatus status);

    Optional<CardPurchase> findByWishlistItemIdAndUserId(Long wishlistItemId, Long userId);

    /** Guard for card archival/deletion decisions. */
    boolean existsByCardId(Long cardId);

    boolean existsByCategoryId(Long categoryId);

    /** The card a purchase is on, loading neither: safe to read before the card lock. */
    @Query("select p.card.id from CardPurchase p where p.id = :id and p.userId = :userId")
    Optional<Long> findCardId(@Param("id") Long id, @Param("userId") Long userId);

    interface PurchaseCard {
        Long getPurchaseId();

        Long getCardId();
    }

    /** {@link #findCardId} for a whole list at once; ids of another owner are left out. */
    @Query("""
            select p.id as purchaseId, p.card.id as cardId
            from CardPurchase p
            where p.id in :ids and p.userId = :userId
            """)
    List<PurchaseCard> findCardIds(@Param("ids") Collection<Long> ids,
                                   @Param("userId") Long userId);

    /** Ids of the invoices that hold this purchase's active installments. */
    @Query("""
            select distinct i.invoice.id
            from CardInstallment i
            where i.purchase.id = :purchaseId
              and i.status = com.finora.api.creditcard.installment.InstallmentStatus.ACTIVE
            """)
    List<Long> activeInvoiceIds(@Param("purchaseId") Long purchaseId);
}
