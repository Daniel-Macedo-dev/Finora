package com.finora.api.exchangerate;

import com.finora.api.common.money.CurrencyCode;
import java.time.LocalDate;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

/**
 * Persistence of the exchange-rate ledger. Every method takes the owner's
 * {@code userId} (from {@code CurrentUserProvider}, never from input) and
 * returns only that owner's rows; there is deliberately no unscoped finder
 * besides the inherited {@code findById}, which services must not use.
 *
 * <p>Collection parameters ({@code currencies}, {@code fromCurrencies},
 * {@code toCurrencies}) must not be empty: callers short-circuit an empty set
 * themselves instead of sending a query that cannot match anything.
 */
public interface ExchangeRateRepository extends JpaRepository<ExchangeRate, Long> {

    // ── FX-S2: CRUD and import ──────────────────────────────────────────

    /**
     * The owner's rates, newest {@code rate_date} first (ties: newest id first).
     * A {@code null} filter is ignored; {@code dateFrom} and {@code dateTo} are
     * inclusive. The order is fixed here, so the {@link Pageable} must not
     * carry a sort.
     */
    @Query(value = """
            select e from ExchangeRate e
            where e.userId = :userId
              and (:from is null or e.fromCurrency = :from)
              and (:to is null or e.toCurrency = :to)
              and (cast(:dateFrom as date) is null or e.rateDate >= :dateFrom)
              and (cast(:dateTo as date) is null or e.rateDate <= :dateTo)
            order by e.rateDate desc, e.id desc
            """,
            countQuery = """
            select count(e) from ExchangeRate e
            where e.userId = :userId
              and (:from is null or e.fromCurrency = :from)
              and (:to is null or e.toCurrency = :to)
              and (cast(:dateFrom as date) is null or e.rateDate >= :dateFrom)
              and (cast(:dateTo as date) is null or e.rateDate <= :dateTo)
            """)
    Page<ExchangeRate> search(@Param("userId") Long userId,
                              @Param("from") CurrencyCode from,
                              @Param("to") CurrencyCode to,
                              @Param("dateFrom") LocalDate dateFrom,
                              @Param("dateTo") LocalDate dateTo,
                              Pageable pageable);

    /** The quotation with this exact identity, or empty (including another owner's). */
    Optional<ExchangeRate> findByUserIdAndFromCurrencyAndToCurrencyAndRateDate(
            Long userId, CurrencyCode from, CurrencyCode to, LocalDate rateDate);

    /** Whether the owner already has a quotation with this identity. */
    boolean existsByUserIdAndFromCurrencyAndToCurrencyAndRateDate(
            Long userId, CurrencyCode from, CurrencyCode to, LocalDate rateDate);

    /** PUT/DELETE by id: another owner's id is empty, which the service answers with 404. */
    Optional<ExchangeRate> findByIdAndUserId(Long id, Long userId);

    /** Deletes the owner's rate; returns 0 when the id is missing or belongs to someone else. */
    long deleteByIdAndUserId(Long id, Long userId);

    /**
     * Existing rows an import batch may collide with: the owner's rates whose
     * {@code from} is in {@code fromCurrencies}, whose {@code to} is in
     * {@code toCurrencies} and whose date is within {@code [minDate, maxDate]}
     * (both inclusive). The result is a superset of the batch's keys (the
     * cross product of the two sets), so the caller matches the exact
     * {@code (from, to, date)} keys in memory. One query per batch of at most
     * 56 ordered pairs, never one per line.
     */
    @Query("""
            select e from ExchangeRate e
            where e.userId = :userId
              and e.fromCurrency in :fromCurrencies
              and e.toCurrency in :toCurrencies
              and e.rateDate >= :minDate
              and e.rateDate <= :maxDate
            """)
    List<ExchangeRate> findForImport(@Param("userId") Long userId,
                                     @Param("fromCurrencies") Collection<CurrencyCode> fromCurrencies,
                                     @Param("toCurrencies") Collection<CurrencyCode> toCurrencies,
                                     @Param("minDate") LocalDate minDate,
                                     @Param("maxDate") LocalDate maxDate);

    // ── FX-S4: rate book ────────────────────────────────────────────────

    /**
     * Every rate of the owner whose two legs are in {@code currencies} and
     * whose date is {@code <= asOf}, ordered by {@code (from, to, rate_date
     * desc)}: the newest rate of each pair comes first within its group. The
     * converter reads "the largest rate_date <= D" of a pair straight from
     * this order. Loads the whole history up to {@code asOf}; prefer
     * {@link #findRateWindow} when the consumer only needs a period.
     */
    @Query("""
            select e from ExchangeRate e
            where e.userId = :userId
              and e.fromCurrency in :currencies
              and e.toCurrency in :currencies
              and e.rateDate <= :asOf
            order by e.fromCurrency, e.toCurrency, e.rateDate desc
            """)
    List<ExchangeRate> findRateBook(@Param("userId") Long userId,
                                    @Param("currencies") Collection<CurrencyCode> currencies,
                                    @Param("asOf") LocalDate asOf);

    /**
     * The rates a period of flows needs (design 5.2 and the flow in section 4,
     * step 3), in one query: for each pair of {@code currencies}, the latest
     * rate on or before {@code minDate} plus every rate with
     * {@code minDate <= rate_date <= maxDate}, ordered like
     * {@link #findRateBook}. A pair with nothing on or before {@code minDate}
     * just has no "before" row; none is invented. There is no age cut-off: an
     * old rate is returned and the converter marks it stale.
     */
    @Query("""
            select e from ExchangeRate e
            where e.userId = :userId
              and e.fromCurrency in :currencies
              and e.toCurrency in :currencies
              and e.rateDate <= :maxDate
              and (e.rateDate >= :minDate
                   or e.rateDate = (
                        select max(p.rateDate) from ExchangeRate p
                        where p.userId = e.userId
                          and p.fromCurrency = e.fromCurrency
                          and p.toCurrency = e.toCurrency
                          and p.rateDate <= :minDate))
            order by e.fromCurrency, e.toCurrency, e.rateDate desc
            """)
    List<ExchangeRate> findRateWindow(@Param("userId") Long userId,
                                      @Param("currencies") Collection<CurrencyCode> currencies,
                                      @Param("minDate") LocalDate minDate,
                                      @Param("maxDate") LocalDate maxDate);

    // ── FX-S10: export ──────────────────────────────────────────────────

    /**
     * Keyset batch: the owner's rows with {@code id > lastId}, ascending by id,
     * at most {@code pageable.getPageSize()} of them (use {@code PageRequest.of(0, n)}
     * and pass the last id seen as the next {@code lastId}; start from 0).
     */
    List<ExchangeRate> findByUserIdAndIdGreaterThanOrderByIdAsc(
            Long userId, Long lastId, Pageable pageable);

    /** Every row of the owner in id order, for small exports. */
    List<ExchangeRate> findAllByUserIdOrderByIdAsc(Long userId);
}
