package com.finora.api.creditcard.adjustment;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.List;
import java.util.Optional;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface InvoiceAdjustmentRepository extends JpaRepository<InvoiceAdjustment, Long> {

    Optional<InvoiceAdjustment> findByIdAndInvoiceIdAndUserId(Long id, Long invoiceId, Long userId);

    List<InvoiceAdjustment> findAllByInvoiceIdAndUserIdOrderByIdAsc(Long invoiceId, Long userId);

    /**
     * Net active adjustment of one invoice: debits positive, credits negative.
     */
    @Query("""
            select coalesce(sum(case when a.kind in (
                        com.finora.api.creditcard.adjustment.AdjustmentKind.FEE,
                        com.finora.api.creditcard.adjustment.AdjustmentKind.INTEREST,
                        com.finora.api.creditcard.adjustment.AdjustmentKind.OTHER_DEBIT)
                    then a.amount else -a.amount end), 0)
            from InvoiceAdjustment a
            where a.invoice.id = :invoiceId
              and a.userId = :userId
              and a.status = com.finora.api.creditcard.adjustment.AdjustmentStatus.ACTIVE
            """)
    BigDecimal sumActiveNetByInvoice(@Param("invoiceId") Long invoiceId, @Param("userId") Long userId);

    /** Per-invoice net active adjustments for a card: [invoiceId, net]. */
    @Query("""
            select a.invoice.id,
                   sum(case when a.kind in (
                           com.finora.api.creditcard.adjustment.AdjustmentKind.FEE,
                           com.finora.api.creditcard.adjustment.AdjustmentKind.INTEREST,
                           com.finora.api.creditcard.adjustment.AdjustmentKind.OTHER_DEBIT)
                       then a.amount else -a.amount end)
            from InvoiceAdjustment a
            where a.invoice.card.id = :cardId
              and a.userId = :userId
              and a.status = com.finora.api.creditcard.adjustment.AdjustmentStatus.ACTIVE
            group by a.invoice.id
            """)
    List<Object[]> sumActiveNetGroupedByInvoice(@Param("cardId") Long cardId, @Param("userId") Long userId);

    /** Per-invoice net active adjustments across every card of one user: [invoiceId, net]. */
    @Query("""
            select a.invoice.id,
                   sum(case when a.kind in (
                           com.finora.api.creditcard.adjustment.AdjustmentKind.FEE,
                           com.finora.api.creditcard.adjustment.AdjustmentKind.INTEREST,
                           com.finora.api.creditcard.adjustment.AdjustmentKind.OTHER_DEBIT)
                       then a.amount else -a.amount end)
            from InvoiceAdjustment a
            where a.userId = :userId
              and a.status = com.finora.api.creditcard.adjustment.AdjustmentStatus.ACTIVE
            group by a.invoice.id
            """)
    List<Object[]> sumActiveNetGroupedByInvoiceForUser(@Param("userId") Long userId);

    /** Net active adjustment of one card (part of the used-limit formula). */
    @Query("""
            select coalesce(sum(case when a.kind in (
                        com.finora.api.creditcard.adjustment.AdjustmentKind.FEE,
                        com.finora.api.creditcard.adjustment.AdjustmentKind.INTEREST,
                        com.finora.api.creditcard.adjustment.AdjustmentKind.OTHER_DEBIT)
                    then a.amount else -a.amount end), 0)
            from InvoiceAdjustment a
            where a.invoice.card.id = :cardId
              and a.userId = :userId
              and a.status = com.finora.api.creditcard.adjustment.AdjustmentStatus.ACTIVE
            """)
    BigDecimal sumActiveNetByCard(@Param("cardId") Long cardId, @Param("userId") Long userId);

    /** Net active adjustment of the user across all invoices. */
    @Query("""
            select coalesce(sum(case when a.kind in (
                        com.finora.api.creditcard.adjustment.AdjustmentKind.FEE,
                        com.finora.api.creditcard.adjustment.AdjustmentKind.INTEREST,
                        com.finora.api.creditcard.adjustment.AdjustmentKind.OTHER_DEBIT)
                    then a.amount else -a.amount end), 0)
            from InvoiceAdjustment a
            where a.userId = :userId
              and a.status = com.finora.api.creditcard.adjustment.AdjustmentStatus.ACTIVE
            """)
    BigDecimal sumActiveNetByUser(@Param("userId") Long userId);

    /**
     * Net active adjustments of the user grouped by the billing card's
     * currency: {@code [currency, net]}.
     */
    @Query("""
            select a.invoice.card.currency,
                   sum(case when a.kind in (
                           com.finora.api.creditcard.adjustment.AdjustmentKind.FEE,
                           com.finora.api.creditcard.adjustment.AdjustmentKind.INTEREST,
                           com.finora.api.creditcard.adjustment.AdjustmentKind.OTHER_DEBIT)
                       then a.amount else -a.amount end)
            from InvoiceAdjustment a
            where a.userId = :userId
              and a.status = com.finora.api.creditcard.adjustment.AdjustmentStatus.ACTIVE
            group by a.invoice.card.currency
            """)
    List<Object[]> sumActiveNetGroupedByCurrency(@Param("userId") Long userId);

    /** Net active adjustment recognized in a month (invoice reference month). */
    @Query("""
            select coalesce(sum(case when a.kind in (
                        com.finora.api.creditcard.adjustment.AdjustmentKind.FEE,
                        com.finora.api.creditcard.adjustment.AdjustmentKind.INTEREST,
                        com.finora.api.creditcard.adjustment.AdjustmentKind.OTHER_DEBIT)
                    then a.amount else -a.amount end), 0)
            from InvoiceAdjustment a
            where a.userId = :userId
              and a.status = com.finora.api.creditcard.adjustment.AdjustmentStatus.ACTIVE
              and a.invoice.referenceMonth = :referenceMonth
            """)
    BigDecimal sumActiveNetByMonth(@Param("userId") Long userId,
                                   @Param("referenceMonth") LocalDate referenceMonth);

    /** Categorized net active adjustments of a month: [categoryId, name, net]. */
    @Query("""
            select a.category.id, a.category.name,
                   sum(case when a.kind in (
                           com.finora.api.creditcard.adjustment.AdjustmentKind.FEE,
                           com.finora.api.creditcard.adjustment.AdjustmentKind.INTEREST,
                           com.finora.api.creditcard.adjustment.AdjustmentKind.OTHER_DEBIT)
                       then a.amount else -a.amount end)
            from InvoiceAdjustment a
            where a.userId = :userId
              and a.status = com.finora.api.creditcard.adjustment.AdjustmentStatus.ACTIVE
              and a.category is not null
              and a.invoice.referenceMonth = :referenceMonth
            group by a.category.id, a.category.name
            """)
    List<Object[]> sumActiveNetGroupedByCategory(@Param("userId") Long userId,
                                                 @Param("referenceMonth") LocalDate referenceMonth);

    /**
     * Net active adjustments per month and card currency across a window:
     * {@code [referenceMonth, currency, net]}.
     */
    @Query("""
            select a.invoice.referenceMonth, a.invoice.card.currency,
                   sum(case when a.kind in (
                           com.finora.api.creditcard.adjustment.AdjustmentKind.FEE,
                           com.finora.api.creditcard.adjustment.AdjustmentKind.INTEREST,
                           com.finora.api.creditcard.adjustment.AdjustmentKind.OTHER_DEBIT)
                       then a.amount else -a.amount end)
            from InvoiceAdjustment a
            where a.userId = :userId
              and a.status = com.finora.api.creditcard.adjustment.AdjustmentStatus.ACTIVE
              and a.invoice.referenceMonth >= :fromMonth
              and a.invoice.referenceMonth <= :toMonth
            group by a.invoice.referenceMonth, a.invoice.card.currency
            """)
    List<Object[]> sumActiveNetGroupedByMonthAndCurrency(@Param("userId") Long userId,
                                                         @Param("fromMonth") LocalDate fromMonth,
                                                         @Param("toMonth") LocalDate toMonth);

    /**
     * Net active adjustments per invoice month, category and card currency across
     * a window: {@code [referenceMonth, categoryId, categoryName, currency, net]}.
     *
     * <p>The category is an explicit {@code LEFT JOIN} and there is deliberately
     * no {@code category is not null} filter: a credit adjustment may have no
     * category, and dropping it would make the per-category sums disagree with
     * the monthly total. Such a row comes back with a {@code null} category.
     */
    @Query("""
            select a.invoice.referenceMonth, c.id, c.name, a.invoice.card.currency,
                   sum(case when a.kind in (
                           com.finora.api.creditcard.adjustment.AdjustmentKind.FEE,
                           com.finora.api.creditcard.adjustment.AdjustmentKind.INTEREST,
                           com.finora.api.creditcard.adjustment.AdjustmentKind.OTHER_DEBIT)
                       then a.amount else -a.amount end)
            from InvoiceAdjustment a
            left join a.category c
            where a.userId = :userId
              and a.status = com.finora.api.creditcard.adjustment.AdjustmentStatus.ACTIVE
              and a.invoice.referenceMonth >= :fromMonth
              and a.invoice.referenceMonth <= :toMonth
            group by a.invoice.referenceMonth, c.id, c.name, a.invoice.card.currency
            """)
    List<Object[]> sumActiveNetGroupedByMonthCategoryAndCurrency(
            @Param("userId") Long userId,
            @Param("fromMonth") LocalDate fromMonth,
            @Param("toMonth") LocalDate toMonth);

    /**
     * Categorized net active adjustments of a month by card currency:
     * {@code [categoryId, categoryName, currency, net]}.
     */
    @Query("""
            select a.category.id, a.category.name, a.invoice.card.currency,
                   sum(case when a.kind in (
                           com.finora.api.creditcard.adjustment.AdjustmentKind.FEE,
                           com.finora.api.creditcard.adjustment.AdjustmentKind.INTEREST,
                           com.finora.api.creditcard.adjustment.AdjustmentKind.OTHER_DEBIT)
                       then a.amount else -a.amount end)
            from InvoiceAdjustment a
            where a.userId = :userId
              and a.status = com.finora.api.creditcard.adjustment.AdjustmentStatus.ACTIVE
              and a.category is not null
              and a.invoice.referenceMonth = :referenceMonth
            group by a.category.id, a.category.name, a.invoice.card.currency
            """)
    List<Object[]> sumActiveNetGroupedByCategoryAndCurrency(
            @Param("userId") Long userId,
            @Param("referenceMonth") LocalDate referenceMonth);

    /** Net active adjustment of one category in one invoice month (budgets). */
    @Query("""
            select coalesce(sum(case when a.kind in (
                        com.finora.api.creditcard.adjustment.AdjustmentKind.FEE,
                        com.finora.api.creditcard.adjustment.AdjustmentKind.INTEREST,
                        com.finora.api.creditcard.adjustment.AdjustmentKind.OTHER_DEBIT)
                    then a.amount else -a.amount end), 0)
            from InvoiceAdjustment a
            where a.userId = :userId
              and a.status = com.finora.api.creditcard.adjustment.AdjustmentStatus.ACTIVE
              and a.category.id = :categoryId
              and a.invoice.referenceMonth = :referenceMonth
            """)
    BigDecimal sumActiveNetByCategoryAndMonth(@Param("userId") Long userId,
                                              @Param("categoryId") Long categoryId,
                                              @Param("referenceMonth") LocalDate referenceMonth);
}
