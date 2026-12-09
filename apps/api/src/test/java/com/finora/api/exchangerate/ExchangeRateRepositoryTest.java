package com.finora.api.exchangerate;

import static com.finora.api.common.money.CurrencyCode.BRL;
import static com.finora.api.common.money.CurrencyCode.EUR;
import static com.finora.api.common.money.CurrencyCode.GBP;
import static com.finora.api.common.money.CurrencyCode.JPY;
import static com.finora.api.common.money.CurrencyCode.USD;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.finora.api.AbstractIntegrationTest;
import com.finora.api.common.money.CurrencyCode;
import java.math.BigDecimal;
import java.time.Clock;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;

/**
 * Every query of {@link ExchangeRateRepository} is owner-scoped: each test
 * creates two users with overlapping data and proves the second one's rows
 * never leak into the first one's answer (and vice versa).
 *
 * <p>Dates are relative to the injected business {@link Clock}, never to the
 * calendar: CI runs in UTC and a developer machine may not.
 */
class ExchangeRateRepositoryTest extends AbstractIntegrationTest {

    @Autowired
    private ExchangeRateRepository rates;

    @Autowired
    private Clock clock;

    private LocalDate today;
    private Long alice;
    private Long bruno;

    @BeforeEach
    void twoOwners() throws Exception {
        today = LocalDate.now(clock);
        alice = registerUser("Alice").id();
        bruno = registerUser("Bruno").id();
    }

    private ExchangeRate save(Long owner, CurrencyCode from, CurrencyCode to, int daysAgo,
                              String rate) {
        return rates.saveAndFlush(new ExchangeRate(
                owner, from, to, today.minusDays(daysAgo), new BigDecimal(rate),
                RateSource.MANUAL));
    }

    // ── entity ──────────────────────────────────────────────────────────

    @Test
    void savedRateKeepsTenDecimalsSourceAndStartsAtVersionZero() {
        ExchangeRate saved = rates.saveAndFlush(new ExchangeRate(
                alice, JPY, BRL, today, new BigDecimal("0.0345678901"), RateSource.CSV_IMPORT));

        ExchangeRate reloaded = rates.findById(saved.getId()).orElseThrow();

        assertThat(reloaded.getUserId()).isEqualTo(alice);
        assertThat(reloaded.getFromCurrency()).isEqualTo(JPY);
        assertThat(reloaded.getToCurrency()).isEqualTo(BRL);
        assertThat(reloaded.getRateDate()).isEqualTo(today);
        assertThat(reloaded.getRate()).isEqualByComparingTo("0.0345678901");
        assertThat(reloaded.getSource()).isEqualTo(RateSource.CSV_IMPORT);
        assertThat(reloaded.getVersion()).isZero();
        assertThat(reloaded.getCreatedAt()).isNotNull();
        assertThat(reloaded.getUpdatedAt()).isNotNull();
    }

    @Test
    void changingTheRateBumpsTheVersion() {
        ExchangeRate saved = save(alice, USD, BRL, 0, "5.4321");

        saved.setRate(new BigDecimal("5.5000"));
        rates.saveAndFlush(saved);

        assertThat(rates.findById(saved.getId()).orElseThrow().getVersion()).isEqualTo(1L);
        assertThat(rates.findById(saved.getId()).orElseThrow().getRate())
                .isEqualByComparingTo("5.5");
    }

    @Test
    void aSecondRateForTheSameOwnerPairAndDateIsRefusedByTheDatabase() {
        save(alice, USD, BRL, 3, "5.4321");

        assertThatThrownBy(() -> save(alice, USD, BRL, 3, "6.0000"))
                .isInstanceOf(DataIntegrityViolationException.class);
    }

    @Test
    void theSameOwnerPairAndDateIsAllowedForAnotherOwner() {
        save(alice, USD, BRL, 3, "5.4321");

        save(bruno, USD, BRL, 3, "5.4000");

        assertThat(rates.count()).isGreaterThanOrEqualTo(2);
    }

    // ── S2: owner list ──────────────────────────────────────────────────

    @Test
    void searchListsOnlyTheOwnersRatesNewestRateDateFirst() {
        ExchangeRate oldest = save(alice, USD, BRL, 10, "5.10");
        ExchangeRate newest = save(alice, EUR, BRL, 1, "6.00");
        ExchangeRate middle = save(alice, USD, BRL, 5, "5.30");
        save(bruno, USD, BRL, 0, "9.99");
        save(bruno, EUR, BRL, 2, "9.98");

        Page<ExchangeRate> page = rates.search(
                alice, null, null, null, null, PageRequest.of(0, 20));

        assertThat(page.getContent()).extracting(ExchangeRate::getId)
                .containsExactly(newest.getId(), middle.getId(), oldest.getId());
        assertThat(page.getTotalElements()).isEqualTo(3);
        assertThat(page.getContent()).extracting(ExchangeRate::getUserId).containsOnly(alice);
    }

    @Test
    void searchOrdersTiesOnRateDateByNewestIdFirst() {
        ExchangeRate first = save(alice, USD, BRL, 2, "5.10");
        ExchangeRate second = save(alice, EUR, BRL, 2, "6.00");

        Page<ExchangeRate> page = rates.search(
                alice, null, null, null, null, PageRequest.of(0, 20));

        assertThat(page.getContent()).extracting(ExchangeRate::getId)
                .containsExactly(second.getId(), first.getId());
    }

    @Test
    void searchAppliesEveryFilterAndIgnoresTheNullOnes() {
        ExchangeRate usdBrlRecent = save(alice, USD, BRL, 2, "5.40");
        ExchangeRate usdBrlOld = save(alice, USD, BRL, 20, "5.10");
        ExchangeRate eurBrl = save(alice, EUR, BRL, 2, "6.00");
        ExchangeRate usdEur = save(alice, USD, EUR, 2, "0.92");
        save(bruno, USD, BRL, 2, "9.99");

        assertThat(ids(rates.search(alice, USD, null, null, null, PageRequest.of(0, 20))))
                .containsExactlyInAnyOrder(usdBrlRecent.getId(), usdBrlOld.getId(),
                        usdEur.getId());
        assertThat(ids(rates.search(alice, null, BRL, null, null, PageRequest.of(0, 20))))
                .containsExactlyInAnyOrder(usdBrlRecent.getId(), usdBrlOld.getId(),
                        eurBrl.getId());
        assertThat(ids(rates.search(alice, USD, BRL, null, null, PageRequest.of(0, 20))))
                .containsExactlyInAnyOrder(usdBrlRecent.getId(), usdBrlOld.getId());
        assertThat(ids(rates.search(alice, USD, BRL, today.minusDays(5), null,
                PageRequest.of(0, 20))))
                .containsExactly(usdBrlRecent.getId());
        assertThat(ids(rates.search(alice, USD, BRL, null, today.minusDays(5),
                PageRequest.of(0, 20))))
                .containsExactly(usdBrlOld.getId());
        // Both bounds are inclusive.
        assertThat(ids(rates.search(alice, USD, BRL, today.minusDays(20), today.minusDays(2),
                PageRequest.of(0, 20))))
                .containsExactly(usdBrlRecent.getId(), usdBrlOld.getId());
    }

    @Test
    void searchPagesWithoutLeakingAcrossOwners() {
        for (int day = 0; day < 5; day++) {
            save(alice, USD, BRL, day, "5." + day);
            save(bruno, USD, BRL, day, "9." + day);
        }

        Page<ExchangeRate> first = rates.search(alice, null, null, null, null, PageRequest.of(0, 2));
        Page<ExchangeRate> last = rates.search(alice, null, null, null, null, PageRequest.of(2, 2));

        assertThat(first.getTotalElements()).isEqualTo(5);
        assertThat(first.getTotalPages()).isEqualTo(3);
        assertThat(first.getContent()).extracting(ExchangeRate::getRateDate)
                .containsExactly(today, today.minusDays(1));
        assertThat(last.getContent()).extracting(ExchangeRate::getRateDate)
                .containsExactly(today.minusDays(4));
        assertThat(last.getContent()).extracting(ExchangeRate::getUserId).containsOnly(alice);
    }

    // ── S2: lookup, existence, ownership ────────────────────────────────

    @Test
    void lookupByKeyFindsOnlyTheOwnersRate() {
        ExchangeRate aliceRate = save(alice, USD, BRL, 3, "5.40");
        save(bruno, USD, BRL, 3, "9.99");
        save(bruno, EUR, BRL, 3, "9.98");

        assertThat(rates.findByUserIdAndFromCurrencyAndToCurrencyAndRateDate(
                alice, USD, BRL, today.minusDays(3)))
                .get().extracting(ExchangeRate::getId).isEqualTo(aliceRate.getId());
        // Bruno has this key; Alice does not.
        assertThat(rates.findByUserIdAndFromCurrencyAndToCurrencyAndRateDate(
                alice, EUR, BRL, today.minusDays(3))).isEmpty();
        assertThat(rates.findByUserIdAndFromCurrencyAndToCurrencyAndRateDate(
                alice, USD, BRL, today.minusDays(4))).isEmpty();
        // The direction is part of the key.
        assertThat(rates.findByUserIdAndFromCurrencyAndToCurrencyAndRateDate(
                alice, BRL, USD, today.minusDays(3))).isEmpty();
    }

    @Test
    void existenceCheckSeesOnlyTheOwnersKey() {
        save(alice, USD, BRL, 3, "5.40");
        save(bruno, EUR, BRL, 3, "9.98");

        assertThat(rates.existsByUserIdAndFromCurrencyAndToCurrencyAndRateDate(
                alice, USD, BRL, today.minusDays(3))).isTrue();
        assertThat(rates.existsByUserIdAndFromCurrencyAndToCurrencyAndRateDate(
                alice, EUR, BRL, today.minusDays(3))).isFalse();
        assertThat(rates.existsByUserIdAndFromCurrencyAndToCurrencyAndRateDate(
                bruno, EUR, BRL, today.minusDays(3))).isTrue();
    }

    @Test
    void findByIdAndOwnerTreatsAnotherOwnersIdAsMissing() {
        ExchangeRate aliceRate = save(alice, USD, BRL, 3, "5.40");
        ExchangeRate brunoRate = save(bruno, USD, BRL, 3, "9.99");

        assertThat(rates.findByIdAndUserId(aliceRate.getId(), alice)).isPresent();
        assertThat(rates.findByIdAndUserId(brunoRate.getId(), alice)).isEmpty();
        assertThat(rates.findByIdAndUserId(aliceRate.getId(), bruno)).isEmpty();
    }

    @Test
    void deleteByIdAndOwnerRemovesOnlyTheOwnersRate() {
        ExchangeRate aliceRate = save(alice, USD, BRL, 3, "5.40");
        ExchangeRate brunoRate = save(bruno, USD, BRL, 3, "9.99");

        // Another owner's id deletes nothing.
        assertThat(rates.deleteByIdAndUserId(brunoRate.getId(), alice)).isZero();
        assertThat(rates.findById(brunoRate.getId())).isPresent();

        assertThat(rates.deleteByIdAndUserId(aliceRate.getId(), alice)).isEqualTo(1);
        assertThat(rates.findById(aliceRate.getId())).isEmpty();
        assertThat(rates.findById(brunoRate.getId())).isPresent();
    }

    // ── S2: import batch lookup ─────────────────────────────────────────

    @Test
    void importLookupReturnsTheOwnersRowsInsideTheBatchWindowForTheBatchCurrencies() {
        ExchangeRate inside = save(alice, USD, BRL, 5, "5.40");
        ExchangeRate edgeLow = save(alice, EUR, BRL, 10, "6.00");
        ExchangeRate edgeHigh = save(alice, BRL, USD, 2, "0.18");
        save(alice, USD, BRL, 11, "5.00");   // before the window
        save(alice, USD, BRL, 1, "5.50");    // after the window
        save(alice, GBP, BRL, 5, "7.00");    // currency outside the batch
        save(bruno, USD, BRL, 5, "9.99");    // another owner, same key as `inside`
        save(bruno, EUR, BRL, 10, "9.98");

        List<ExchangeRate> found = rates.findForImport(
                alice, Set.of(USD, EUR, BRL), Set.of(USD, EUR, BRL),
                today.minusDays(10), today.minusDays(2));

        assertThat(found).extracting(ExchangeRate::getId)
                .containsExactlyInAnyOrder(inside.getId(), edgeLow.getId(), edgeHigh.getId());
        assertThat(found).extracting(ExchangeRate::getUserId).containsOnly(alice);
    }

    // ── S4: rate book ───────────────────────────────────────────────────

    @Test
    void rateBookHoldsEveryRateUpToTheDateForTheCurrencySetNewestPerPairFirst() {
        ExchangeRate usdBrlNew = save(alice, USD, BRL, 2, "5.40");
        ExchangeRate usdBrlOld = save(alice, USD, BRL, 9, "5.10");
        ExchangeRate brlUsd = save(alice, BRL, USD, 4, "0.18");
        ExchangeRate eurBrl = save(alice, EUR, BRL, 3, "6.00");
        save(alice, USD, BRL, 0, "5.99");    // after the as-of date
        save(alice, GBP, BRL, 3, "7.00");    // GBP is not in the set
        save(alice, USD, GBP, 3, "0.80");    // one leg outside the set
        save(bruno, USD, BRL, 2, "9.99");    // another owner
        save(bruno, EUR, BRL, 3, "9.98");

        List<ExchangeRate> book = rates.findRateBook(
                alice, Set.of(USD, EUR, BRL), today.minusDays(1));

        // order by from, to, rate_date desc: BRL→USD, EUR→BRL, USD→BRL (new, old)
        assertThat(book).extracting(ExchangeRate::getId)
                .containsExactly(brlUsd.getId(), eurBrl.getId(), usdBrlNew.getId(),
                        usdBrlOld.getId());
    }

    @Test
    void rateBookIncludesTheAsOfDateItself() {
        ExchangeRate onTheDay = save(alice, USD, BRL, 2, "5.40");

        assertThat(rates.findRateBook(alice, Set.of(USD, BRL), today.minusDays(2)))
                .extracting(ExchangeRate::getId).containsExactly(onTheDay.getId());
        assertThat(rates.findRateBook(alice, Set.of(USD, BRL), today.minusDays(3))).isEmpty();
    }

    @Test
    void rateBookOfAnOwnerWithNoRatesIsEmptyEvenWhenOthersHaveSome() {
        save(bruno, USD, BRL, 2, "9.99");

        assertThat(rates.findRateBook(alice, Set.of(USD, BRL), today)).isEmpty();
    }

    // ── S4: date window (latest <= min plus everything in min..max) ─────

    @Test
    void windowHoldsTheLatestRateOnOrBeforeMinPerPairPlusEverythingUpToMax() {
        // USD→BRL: two before the window, one inside, one after.
        save(alice, USD, BRL, 30, "5.00");
        ExchangeRate usdBrlLatestBeforeMin = save(alice, USD, BRL, 12, "5.10");
        ExchangeRate usdBrlInside = save(alice, USD, BRL, 6, "5.30");
        save(alice, USD, BRL, 0, "5.99");
        // EUR→BRL: exactly on min, so it is "the latest <= min" and also in range.
        ExchangeRate eurBrlOnMin = save(alice, EUR, BRL, 10, "6.00");
        save(alice, EUR, BRL, 40, "5.50");
        // BRL→USD: nothing before min, one inside.
        ExchangeRate brlUsdInside = save(alice, BRL, USD, 8, "0.18");
        // GBP leg: outside the set.
        save(alice, GBP, BRL, 8, "7.00");
        // Another owner, same pairs and dates.
        save(bruno, USD, BRL, 12, "9.90");
        save(bruno, USD, BRL, 6, "9.91");
        save(bruno, EUR, BRL, 10, "9.92");

        List<ExchangeRate> window = rates.findRateWindow(
                alice, Set.of(USD, EUR, BRL), today.minusDays(10), today.minusDays(2));

        // order by from, to, rate_date desc.
        assertThat(window).extracting(ExchangeRate::getId)
                .containsExactly(brlUsdInside.getId(), eurBrlOnMin.getId(),
                        usdBrlInside.getId(), usdBrlLatestBeforeMin.getId());
        assertThat(window).extracting(ExchangeRate::getUserId).containsOnly(alice);
    }

    @Test
    void windowDoesNotInventAnEarlierRateWhenAPairHasNoneBeforeMin() {
        ExchangeRate inside = save(alice, USD, BRL, 5, "5.40");

        assertThat(rates.findRateWindow(
                alice, Set.of(USD, BRL), today.minusDays(10), today.minusDays(2)))
                .extracting(ExchangeRate::getId).containsExactly(inside.getId());
    }

    @Test
    void windowDoesNotBorrowAnotherOwnersLatestBeforeMin() {
        // Only Bruno has a rate before the window; Alice must not see it.
        save(bruno, USD, BRL, 20, "9.90");
        ExchangeRate inside = save(alice, USD, BRL, 5, "5.40");

        assertThat(rates.findRateWindow(
                alice, Set.of(USD, BRL), today.minusDays(10), today.minusDays(2)))
                .extracting(ExchangeRate::getId).containsExactly(inside.getId());
    }

    // ── S10: export keyset ──────────────────────────────────────────────

    @Test
    void keysetBatchesWalkEveryOwnerRowExactlyOnceInIdOrder() {
        List<Long> aliceIds = new ArrayList<>();
        for (int day = 0; day < 7; day++) {
            aliceIds.add(save(alice, USD, BRL, day, "5." + day).getId());
            save(bruno, USD, BRL, day, "9." + day);
        }

        List<Long> walked = new ArrayList<>();
        List<Integer> batchSizes = new ArrayList<>();
        long lastId = 0;
        while (true) {
            List<ExchangeRate> batch = rates.findByUserIdAndIdGreaterThanOrderByIdAsc(
                    alice, lastId, PageRequest.of(0, 3));
            if (batch.isEmpty()) {
                break;
            }
            batchSizes.add(batch.size());
            batch.forEach(rate -> {
                assertThat(rate.getUserId()).isEqualTo(alice);
                walked.add(rate.getId());
            });
            lastId = batch.get(batch.size() - 1).getId();
        }

        assertThat(batchSizes).containsExactly(3, 3, 1);
        assertThat(walked).containsExactlyElementsOf(aliceIds);
    }

    @Test
    void keysetStartsStrictlyAfterTheGivenId() {
        ExchangeRate first = save(alice, USD, BRL, 2, "5.10");
        ExchangeRate second = save(alice, USD, BRL, 1, "5.20");

        assertThat(rates.findByUserIdAndIdGreaterThanOrderByIdAsc(
                alice, first.getId(), PageRequest.of(0, 10)))
                .extracting(ExchangeRate::getId).containsExactly(second.getId());
        assertThat(rates.findByUserIdAndIdGreaterThanOrderByIdAsc(
                alice, second.getId(), PageRequest.of(0, 10))).isEmpty();
    }

    @Test
    void findAllForTheOwnerReturnsOnlyTheirRowsInIdOrder() {
        ExchangeRate first = save(alice, USD, BRL, 3, "5.10");
        save(bruno, USD, BRL, 3, "9.99");
        ExchangeRate second = save(alice, EUR, BRL, 1, "6.00");

        assertThat(rates.findAllByUserIdOrderByIdAsc(alice))
                .extracting(ExchangeRate::getId).containsExactly(first.getId(), second.getId());
        assertThat(rates.findAllByUserIdOrderByIdAsc(bruno)).hasSize(1);
    }

    private static List<Long> ids(Page<ExchangeRate> page) {
        return page.getContent().stream().map(ExchangeRate::getId).toList();
    }
}
