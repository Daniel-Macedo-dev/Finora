package com.finora.api.creditcard.payment;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import org.springframework.data.jpa.repository.EntityGraph;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface InvoicePaymentRepository extends JpaRepository<InvoicePayment, Long> {

    Optional<InvoicePayment> findByIdAndInvoiceIdAndUserId(Long id, Long invoiceId, Long userId);

    /** Payment lines expose the paying account's name, so it is fetched upfront. */
    @EntityGraph(attributePaths = {"account"})
    List<InvoicePayment> findAllByInvoiceIdAndUserIdOrderByPaidOnAscIdAsc(Long invoiceId, Long userId);

    /** Amount already settled on one invoice (reversed payments excluded). */
    @Query("""
            select coalesce(sum(p.amount), 0)
            from InvoicePayment p
            where p.invoice.id = :invoiceId
              and p.userId = :userId
              and p.status = com.finora.api.creditcard.payment.PaymentStatus.COMPLETED
            """)
    BigDecimal sumCompletedByInvoice(@Param("invoiceId") Long invoiceId, @Param("userId") Long userId);

    /** Per-invoice completed payment totals for a card: [invoiceId, total]. */
    @Query("""
            select p.invoice.id, sum(p.amount)
            from InvoicePayment p
            where p.invoice.card.id = :cardId
              and p.userId = :userId
              and p.status = com.finora.api.creditcard.payment.PaymentStatus.COMPLETED
            group by p.invoice.id
            """)
    List<Object[]> sumCompletedGroupedByInvoice(@Param("cardId") Long cardId, @Param("userId") Long userId);

    /** Per-invoice completed payment totals across every card of one user: [invoiceId, total]. */
    @Query("""
            select p.invoice.id, sum(p.amount)
            from InvoicePayment p
            where p.userId = :userId
              and p.status = com.finora.api.creditcard.payment.PaymentStatus.COMPLETED
            group by p.invoice.id
            """)
    List<Object[]> sumCompletedGroupedByInvoiceForUser(@Param("userId") Long userId);

    /** Everything already paid on one card (restores its available limit). */
    @Query("""
            select coalesce(sum(p.amount), 0)
            from InvoicePayment p
            where p.invoice.card.id = :cardId
              and p.userId = :userId
              and p.status = com.finora.api.creditcard.payment.PaymentStatus.COMPLETED
            """)
    BigDecimal sumCompletedByCard(@Param("cardId") Long cardId, @Param("userId") Long userId);

    /**
     * Completed payments grouped by the paid card's currency:
     * {@code [currency, total]}.
     *
     * <p>A payment can only reduce obligations denominated the way it was made.
     * Subtracting a payment in reais from charges billed in dollars would invent
     * a discount that never happened, which is why the netting has to be done
     * per currency rather than on one scalar.
     */
    @Query("""
            select p.invoice.card.currency, coalesce(sum(p.amount), 0)
            from InvoicePayment p
            where p.userId = :userId
              and p.status = com.finora.api.creditcard.payment.PaymentStatus.COMPLETED
            group by p.invoice.card.currency
            """)
    List<Object[]> sumCompletedGroupedByCurrency(@Param("userId") Long userId);

    /**
     * Cash that invoice payments have taken out of one account by the end of
     * {@code through} (reduces its balance). A payment dated later has not
     * moved money yet.
     */
    @Query("""
            select coalesce(sum(p.amount), 0)
            from InvoicePayment p
            where p.account.id = :accountId
              and p.userId = :userId
              and p.status = com.finora.api.creditcard.payment.PaymentStatus.COMPLETED
              and p.paidOn <= :through
            """)
    BigDecimal sumCompletedByAccount(@Param("accountId") Long accountId, @Param("userId") Long userId,
                                     @Param("through") LocalDate through);

    /**
     * Settled invoice cash per account in a single query: {@code [accountId, total]}.
     * The batched counterpart of {@link #sumCompletedByAccount}, so an overview
     * of N accounts costs one query rather than N.
     */
    @Query("""
            select p.account.id, coalesce(sum(p.amount), 0)
            from InvoicePayment p
            where p.userId = :userId
              and p.status = com.finora.api.creditcard.payment.PaymentStatus.COMPLETED
              and p.paidOn <= :through
            group by p.account.id
            """)
    java.util.List<Object[]> sumCompletedGroupedByAccount(@Param("userId") Long userId,
                                                          @Param("through") LocalDate through);

    /**
     * Payments still to leave a non-archived account: dated after {@code after}
     * and up to {@code through}.
     */
    @EntityGraph(attributePaths = {"account", "invoice", "invoice.card"})
    @Query("""
            select p from InvoicePayment p
            where p.userId = :userId
              and p.status = com.finora.api.creditcard.payment.PaymentStatus.COMPLETED
              and p.account.archived = false
              and p.paidOn > :after
              and p.paidOn <= :through
            order by p.paidOn asc, p.id asc
            """)
    List<InvoicePayment> findCompletedInWindow(@Param("userId") Long userId,
                                               @Param("after") LocalDate after,
                                               @Param("through") LocalDate through);

    boolean existsByAccountId(Long accountId);

    /** Payments from one account in a period, to compare with its statement. */
    List<InvoicePayment> findAllByUserIdAndAccountIdAndStatusAndPaidOnBetween(
            Long userId, Long accountId, PaymentStatus status, LocalDate from, LocalDate to);

    /** Payments matched by statement rows, with the card that names each one. */
    @EntityGraph(attributePaths = {"invoice", "invoice.card"})
    List<InvoicePayment> findAllByUserIdAndIdIn(Long userId, Collection<Long> ids);

    /** True when any invoice holding an active installment of this purchase has a completed payment. */
    @Query("""
            select count(p) > 0
            from InvoicePayment p
            where p.status = com.finora.api.creditcard.payment.PaymentStatus.COMPLETED
              and p.invoice.id in (
                  select i.invoice.id from CardInstallment i
                  where i.purchase.id = :purchaseId
                    and i.status = com.finora.api.creditcard.installment.InstallmentStatus.ACTIVE)
            """)
    boolean existsCompletedForPurchaseInvoices(@Param("purchaseId") Long purchaseId);
}
