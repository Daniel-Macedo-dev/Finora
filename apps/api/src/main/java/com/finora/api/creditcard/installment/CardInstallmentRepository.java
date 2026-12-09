package com.finora.api.creditcard.installment;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.List;
import org.springframework.data.jpa.repository.EntityGraph;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface CardInstallmentRepository extends JpaRepository<CardInstallment, Long> {

    List<CardInstallment> findAllByPurchaseIdAndUserIdOrderBySequenceNumberAsc(
            Long purchaseId, Long userId);

    /** Invoice lines expose purchase and category data, so both are fetched upfront. */
    @EntityGraph(attributePaths = {"purchase", "purchase.category"})
    List<CardInstallment> findAllByInvoiceIdAndUserIdOrderByPurchasePurchaseDateAscIdAsc(
            Long invoiceId, Long userId);

    /** Active charge total of one invoice (cancelled installments excluded). */
    @Query("""
            select coalesce(sum(i.amount), 0)
            from CardInstallment i
            where i.invoice.id = :invoiceId
              and i.userId = :userId
              and i.status = com.finora.api.creditcard.installment.InstallmentStatus.ACTIVE
            """)
    BigDecimal sumActiveByInvoice(@Param("invoiceId") Long invoiceId, @Param("userId") Long userId);

    /** Per-invoice active totals for a card: [invoiceId, total, count]. */
    @Query("""
            select i.invoice.id, sum(i.amount), count(i)
            from CardInstallment i
            where i.invoice.card.id = :cardId
              and i.userId = :userId
              and i.status = com.finora.api.creditcard.installment.InstallmentStatus.ACTIVE
            group by i.invoice.id
            """)
    List<Object[]> sumActiveGroupedByInvoice(@Param("cardId") Long cardId, @Param("userId") Long userId);

    /** All active installment obligations of one card (consumes credit limit). */
    @Query("""
            select coalesce(sum(i.amount), 0)
            from CardInstallment i
            where i.invoice.card.id = :cardId
              and i.userId = :userId
              and i.status = com.finora.api.creditcard.installment.InstallmentStatus.ACTIVE
            """)
    BigDecimal sumActiveByCard(@Param("cardId") Long cardId, @Param("userId") Long userId);

    /** Every active installment obligation of the user, across all cards and months. */
    @Query("""
            select coalesce(sum(i.amount), 0)
            from CardInstallment i
            where i.userId = :userId
              and i.status = com.finora.api.creditcard.installment.InstallmentStatus.ACTIVE
            """)
    BigDecimal sumActiveByUser(@Param("userId") Long userId);

    /** Card expense recognized in a month: active installments of that invoice month. */
    @Query("""
            select coalesce(sum(i.amount), 0)
            from CardInstallment i
            where i.userId = :userId
              and i.status = com.finora.api.creditcard.installment.InstallmentStatus.ACTIVE
              and i.invoice.referenceMonth = :referenceMonth
            """)
    BigDecimal sumActiveByMonth(@Param("userId") Long userId,
                                @Param("referenceMonth") LocalDate referenceMonth);

    /**
     * Card expense recognized per month and currency across a window:
     * {@code [referenceMonth, currency, total]}.
     *
     * <p>The currency is the card's, which is the authority for everything it
     * bills. One query covers the dashboard trend and the current and previous
     * month at once.
     */
    @Query("""
            select i.invoice.referenceMonth, i.invoice.card.currency, sum(i.amount)
            from CardInstallment i
            where i.userId = :userId
              and i.status = com.finora.api.creditcard.installment.InstallmentStatus.ACTIVE
              and i.invoice.referenceMonth >= :fromMonth
              and i.invoice.referenceMonth <= :toMonth
            group by i.invoice.referenceMonth, i.invoice.card.currency
            """)
    List<Object[]> sumActiveGroupedByMonthAndCurrency(@Param("userId") Long userId,
                                                      @Param("fromMonth") LocalDate fromMonth,
                                                      @Param("toMonth") LocalDate toMonth);

    /**
     * Card expense recognized per invoice month, category and card currency
     * across a window: {@code [referenceMonth, categoryId, categoryName, currency,
     * total]}. The caller converts each group at {@code min(end of the reference
     * month, today)}, since an installment has no date of its own.
     */
    @Query("""
            select i.invoice.referenceMonth, c.id, c.name, i.invoice.card.currency,
                   sum(i.amount)
            from CardInstallment i
            join i.purchase p
            left join p.category c
            where i.userId = :userId
              and i.status = com.finora.api.creditcard.installment.InstallmentStatus.ACTIVE
              and i.invoice.referenceMonth >= :fromMonth
              and i.invoice.referenceMonth <= :toMonth
            group by i.invoice.referenceMonth, c.id, c.name, i.invoice.card.currency
            """)
    List<Object[]> sumActiveGroupedByMonthCategoryAndCurrency(
            @Param("userId") Long userId,
            @Param("fromMonth") LocalDate fromMonth,
            @Param("toMonth") LocalDate toMonth);

    /**
     * Active installment totals of a month by category and card currency:
     * {@code [categoryId, categoryName, currency, total]}.
     */
    @Query("""
            select i.purchase.category.id, i.purchase.category.name,
                   i.invoice.card.currency, sum(i.amount)
            from CardInstallment i
            where i.userId = :userId
              and i.status = com.finora.api.creditcard.installment.InstallmentStatus.ACTIVE
              and i.invoice.referenceMonth = :referenceMonth
            group by i.purchase.category.id, i.purchase.category.name, i.invoice.card.currency
            """)
    List<Object[]> sumActiveGroupedByCategoryAndCurrency(
            @Param("userId") Long userId,
            @Param("referenceMonth") LocalDate referenceMonth);

    /**
     * Every active installment obligation of the user grouped by the billing
     * card's currency: {@code [currency, total]}.
     *
     * <p>The currency-blind {@link #sumActiveByUser} adds obligations of cards
     * that may bill in different denominations. This is its grouped
     * counterpart, still a single query.
     */
    @Query("""
            select i.invoice.card.currency, sum(i.amount)
            from CardInstallment i
            where i.userId = :userId
              and i.status = com.finora.api.creditcard.installment.InstallmentStatus.ACTIVE
            group by i.invoice.card.currency
            """)
    List<Object[]> sumActiveGroupedByCurrency(@Param("userId") Long userId);

    /** Active installments of one category in one invoice month (budget consumption). */
    @Query("""
            select coalesce(sum(i.amount), 0)
            from CardInstallment i
            where i.userId = :userId
              and i.status = com.finora.api.creditcard.installment.InstallmentStatus.ACTIVE
              and i.purchase.category.id = :categoryId
              and i.invoice.referenceMonth = :referenceMonth
            """)
    BigDecimal sumActiveByCategoryAndMonth(@Param("userId") Long userId,
                                           @Param("categoryId") Long categoryId,
                                           @Param("referenceMonth") LocalDate referenceMonth);

    /** Active installment totals of a month grouped by category: [id, name, total]. */
    @Query("""
            select i.purchase.category.id, i.purchase.category.name, sum(i.amount)
            from CardInstallment i
            where i.userId = :userId
              and i.status = com.finora.api.creditcard.installment.InstallmentStatus.ACTIVE
              and i.invoice.referenceMonth = :referenceMonth
            group by i.purchase.category.id, i.purchase.category.name
            """)
    List<Object[]> sumActiveGroupedByCategory(@Param("userId") Long userId,
                                              @Param("referenceMonth") LocalDate referenceMonth);

    /** Future active installment totals by month, from a month on: [month, total]. */
    @Query("""
            select i.invoice.referenceMonth, sum(i.amount)
            from CardInstallment i
            where i.userId = :userId
              and i.status = com.finora.api.creditcard.installment.InstallmentStatus.ACTIVE
              and i.invoice.referenceMonth >= :fromMonth
            group by i.invoice.referenceMonth
            order by i.invoice.referenceMonth
            """)
    List<Object[]> sumActiveByMonthFrom(@Param("userId") Long userId,
                                        @Param("fromMonth") LocalDate fromMonth);

    boolean existsByInvoiceIdAndStatus(Long invoiceId, InstallmentStatus status);

    /** True when any invoice holding an active installment of the purchase already closed. */
    @Query("""
            select count(i) > 0
            from CardInstallment i
            where i.purchase.id = :purchaseId
              and i.status = com.finora.api.creditcard.installment.InstallmentStatus.ACTIVE
              and i.invoice.closingDate < :today
            """)
    boolean existsActiveWithClosedInvoice(@Param("purchaseId") Long purchaseId,
                                          @Param("today") LocalDate today);

    int countByInvoiceIdAndUserIdAndStatus(Long invoiceId, Long userId, InstallmentStatus status);

    /** Per-invoice active totals across every card of one user: [invoiceId, total]. */
    @Query("""
            select i.invoice.id, sum(i.amount)
            from CardInstallment i
            where i.userId = :userId
              and i.status = com.finora.api.creditcard.installment.InstallmentStatus.ACTIVE
            group by i.invoice.id
            """)
    List<Object[]> sumActiveGroupedByInvoiceForUser(@Param("userId") Long userId);
}
