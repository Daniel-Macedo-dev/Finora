package com.finora.api.transaction;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.EntityGraph;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.JpaSpecificationExecutor;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface TransactionRepository
        extends JpaRepository<Transaction, Long>, JpaSpecificationExecutor<Transaction> {

    Optional<Transaction> findByIdAndUserId(Long id, Long userId);

    /** Owner-scoped: another user's client identity resolves to empty. */
    Optional<Transaction> findByUserIdAndClientResourceId(Long userId, UUID clientResourceId);

    /**
     * Owner-scoped lookup with a pessimistic write lock. The legacy-conversion
     * engine claims the source row with this before re-checking eligibility,
     * so two concurrent conversions (or a conversion racing a reversal)
     * serialize instead of double-writing.
     */
    @org.springframework.data.jpa.repository.Lock(jakarta.persistence.LockModeType.PESSIMISTIC_WRITE)
    @Query("""
            select t from Transaction t
            where t.id = :id and t.userId = :userId
            """)
    Optional<Transaction> findByIdAndUserIdForUpdate(@Param("id") Long id,
                                                     @Param("userId") Long userId);

    /** Guards for delete protection; the parent id is always owner-verified first. */
    boolean existsByAccountId(Long accountId);

    boolean existsByCategoryId(Long categoryId);

    // Every financial aggregate below excludes financially inactive rows: a
    // transaction replaced by an active legacy-credit conversion is an audit
    // record — the generated card installments carry its expense instead.

    @Query("""
            select coalesce(sum(t.amount), 0)
            from Transaction t
            where t.userId = :userId
              and t.type = com.finora.api.transaction.TransactionType.EXPENSE
              and t.financiallyActive = true
              and t.category.id = :categoryId
              and t.occurredOn >= :from
              and t.occurredOn <= :to
            """)
    BigDecimal sumExpensesByCategoryAndPeriod(@Param("userId") Long userId,
                                              @Param("categoryId") Long categoryId,
                                              @Param("from") LocalDate from,
                                              @Param("to") LocalDate to);

    /**
     * Monthly totals of a window split by type and currency:
     * {@code [year, month, type, currency, total]}.
     *
     * <p>One query answers the whole dashboard trend as well as the current and
     * previous month's income and expenses. Grouping by currency in the database
     * is what keeps a USD row from being added to a BRL one on the way out.
     */
    @Query("""
            select year(t.occurredOn), month(t.occurredOn), t.type, t.currency, sum(t.amount)
            from Transaction t
            where t.userId = :userId
              and t.financiallyActive = true
              and t.occurredOn >= :from
              and t.occurredOn <= :to
            group by year(t.occurredOn), month(t.occurredOn), t.type, t.currency
            """)
    List<Object[]> sumGroupedByMonthTypeAndCurrency(@Param("userId") Long userId,
                                                    @Param("from") LocalDate from,
                                                    @Param("to") LocalDate to);

    /**
     * Daily totals of a window split by type and currency:
     * {@code [date, type, currency, total]}.
     *
     * <p>A conversion needs the day each amount happened (the rate in force that
     * day), so the grain is the date. The result is bounded by 2 types × 8
     * currencies × the days of the window, never by the number of transactions.
     */
    @Query("""
            select t.occurredOn, t.type, t.currency, sum(t.amount)
            from Transaction t
            where t.userId = :userId
              and t.financiallyActive = true
              and t.occurredOn >= :from
              and t.occurredOn <= :to
            group by t.occurredOn, t.type, t.currency
            """)
    List<Object[]> sumGroupedByDateTypeAndCurrency(@Param("userId") Long userId,
                                                   @Param("from") LocalDate from,
                                                   @Param("to") LocalDate to);

    /**
     * The same daily totals split by category too:
     * {@code [date, type, categoryId, categoryName, currency, total]}. The
     * category is an explicit {@code LEFT JOIN}, so a transaction without one
     * lands in a {@code null} category instead of vanishing from the sums.
     */
    @Query("""
            select t.occurredOn, t.type, c.id, c.name, t.currency, sum(t.amount)
            from Transaction t
            left join t.category c
            where t.userId = :userId
              and t.financiallyActive = true
              and t.occurredOn >= :from
              and t.occurredOn <= :to
            group by t.occurredOn, t.type, c.id, c.name, t.currency
            """)
    List<Object[]> sumGroupedByDateTypeCategoryAndCurrency(@Param("userId") Long userId,
                                                           @Param("from") LocalDate from,
                                                           @Param("to") LocalDate to);

    /**
     * Expense totals of one category in a period, split by currency:
     * {@code [currency, total]}. A budget consumes only what is denominated in
     * the budget's own currency; the rest has to be reported separately.
     */
    @Query("""
            select t.currency, sum(t.amount)
            from Transaction t
            where t.userId = :userId
              and t.type = com.finora.api.transaction.TransactionType.EXPENSE
              and t.financiallyActive = true
              and t.category.id = :categoryId
              and t.occurredOn >= :from
              and t.occurredOn <= :to
            group by t.currency
            """)
    List<Object[]> sumExpensesByCategoryAndPeriodGroupedByCurrency(
            @Param("userId") Long userId,
            @Param("categoryId") Long categoryId,
            @Param("from") LocalDate from,
            @Param("to") LocalDate to);

    /**
     * Expense totals of every category in a period, split by currency:
     * {@code [categoryId, categoryName, currency, total]}. One query for the
     * whole month's budget consumption, so a summary never costs a query per
     * budget.
     */
    @Query("""
            select t.category.id, t.category.name, t.currency, sum(t.amount)
            from Transaction t
            where t.userId = :userId
              and t.type = com.finora.api.transaction.TransactionType.EXPENSE
              and t.financiallyActive = true
              and t.occurredOn >= :from
              and t.occurredOn <= :to
            group by t.category.id, t.category.name, t.currency
            """)
    List<Object[]> sumExpensesGroupedByCategoryAndCurrency(@Param("userId") Long userId,
                                                           @Param("from") LocalDate from,
                                                           @Param("to") LocalDate to);

    /**
     * Expense totals of a period by day, category and currency:
     * {@code [occurredOn, categoryId, currency, total]}. The day is what lets a
     * foreign expense be converted at the rate of the day it happened (one
     * group per day, never one rate for a whole month).
     */
    @Query("""
            select t.occurredOn, t.category.id, t.currency, sum(t.amount)
            from Transaction t
            where t.userId = :userId
              and t.type = com.finora.api.transaction.TransactionType.EXPENSE
              and t.financiallyActive = true
              and t.occurredOn >= :from
              and t.occurredOn <= :to
            group by t.occurredOn, t.category.id, t.currency
            """)
    List<Object[]> sumExpensesGroupedByDateCategoryAndCurrency(@Param("userId") Long userId,
                                                               @Param("from") LocalDate from,
                                                               @Param("to") LocalDate to);

    List<Transaction> findTop10ByUserIdOrderByOccurredOnDescIdDesc(Long userId);

    /** Future-dated real transactions inside the forecast window (active cash only). */
    @EntityGraph(attributePaths = {"category", "account"})
    @Query("""
            select t from Transaction t
            where t.userId = :userId
              and t.financiallyActive = true
              and t.occurredOn > :after
              and t.occurredOn <= :through
            order by t.occurredOn asc
            """)
    List<Transaction> findActiveInForecastWindow(@Param("userId") Long userId,
                                                 @Param("after") LocalDate after,
                                                 @Param("through") LocalDate through);

    /**
     * What is recorded on the owner's non-archived accounts after a day, up to
     * another: {@code [date, currency, type, accountId, paymentMethod, amount,
     * count]}. The account, method and amount are in the grain so that the two
     * legs of a transfer between own accounts can be paired.
     */
    @Query("""
            select t.occurredOn, t.currency, t.type, a.id, t.paymentMethod, t.amount, count(t)
            from Transaction t
            join t.account a
            where t.userId = :userId
              and a.archived = false
              and t.financiallyActive = true
              and t.occurredOn > :after
              and t.occurredOn <= :through
            group by t.occurredOn, t.currency, t.type, a.id, t.paymentMethod, t.amount
            """)
    List<Object[]> countAccountRowsGroupedByDay(@Param("userId") Long userId,
                                                @Param("after") LocalDate after,
                                                @Param("through") LocalDate through);

    // ── Statement import ────────────────────────────────────────────────────

    /**
     * Candidate pool for possible-duplicate detection: the account's live
     * transactions inside the statement's (padded) date window, loaded once
     * per batch — never one query per row.
     */
    List<Transaction> findAllByUserIdAndAccountIdAndFinanciallyActiveTrueAndOccurredOnBetween(
            Long userId, Long accountId, LocalDate from, LocalDate to);

    /** The live transaction materialized from one import item, if any. */
    Optional<Transaction> findByUserIdAndStatementImportItemId(Long userId,
                                                               Long statementImportItemId);

    /** Bulk lookup of generated transactions for batch detail responses. */
    List<Transaction> findAllByUserIdAndStatementImportItemIdIn(
            Long userId, java.util.Collection<Long> statementImportItemIds);

    /** Bulk owner-scoped lookup (duplicate-match summaries in batch detail). */
    List<Transaction> findAllByUserIdAndIdIn(Long userId, java.util.Collection<Long> ids);
}
