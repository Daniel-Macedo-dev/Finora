package com.finora.api.dataexport;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.asyncDispatch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.request;

import com.finora.api.AbstractIntegrationTest;
import com.finora.api.account.Account;
import com.finora.api.account.AccountRepository;
import com.finora.api.account.AccountType;
import com.finora.api.category.Category;
import com.finora.api.category.CategoryType;
import com.finora.api.common.money.CurrencyCode;
import com.finora.api.creditcard.CreditCard;
import com.finora.api.creditcard.CreditCardBrand;
import com.finora.api.creditcard.CreditCardRepository;
import com.finora.api.exchangerate.ExchangeRate;
import com.finora.api.exchangerate.ExchangeRateRepository;
import com.finora.api.exchangerate.RateSource;
import com.finora.api.goal.Goal;
import com.finora.api.goal.GoalRepository;
import com.finora.api.transaction.Transaction;
import com.finora.api.transaction.TransactionRepository;
import com.finora.api.transaction.TransactionType;
import com.finora.api.wishlist.WishlistItem;
import com.finora.api.wishlist.WishlistItemRepository;
import com.finora.api.wishlist.WishlistPriority;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.sql.Date;
import java.time.Clock;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/**
 * Shared plumbing of the export tests.
 *
 * <p>The export body runs on another thread, inside its own read-only
 * transaction, so it only sees <em>committed</em> rows: the usual
 * roll-back-per-test transaction is suppressed (the same device
 * {@code LegacyConversionOwnershipTest} uses) and every test isolates itself by
 * registering fresh users.
 */
@Transactional(propagation = Propagation.NOT_SUPPORTED)
abstract class DataExportTestSupport extends AbstractIntegrationTest {

    @Autowired
    protected JdbcTemplate jdbc;

    @Autowired
    protected Clock clock;

    @Autowired
    protected AccountRepository accounts;

    @Autowired
    protected CreditCardRepository creditCards;

    @Autowired
    protected GoalRepository goals;

    @Autowired
    protected WishlistItemRepository wishlist;

    @Autowired
    protected TransactionRepository transactions;

    @Autowired
    protected ExchangeRateRepository exchangeRates;

    /** The body of {@code POST path} for {@code user}, read after the stream finished. */
    protected String exportBody(String path, TestUser user) throws Exception {
        return exportResult(path, user).getResponse().getContentAsString(StandardCharsets.UTF_8);
    }

    /** One streamed response: async starts, completes, and is dispatched back. */
    protected MvcResult exportResult(String path, TestUser user) throws Exception {
        MvcResult started = mockMvc.perform(post(path).cookie(user.session()).with(csrf()))
                .andExpect(request().asyncStarted())
                .andReturn();
        started.getAsyncResult(30_000);
        return mockMvc.perform(asyncDispatch(started)).andReturn();
    }

    protected LocalDate today() {
        return LocalDate.now(clock);
    }

    protected long count(String table, long userId) {
        Long count = jdbc.queryForObject(
                "SELECT count(*) FROM " + table + " WHERE user_id = ?", Long.class, userId);
        return count == null ? 0 : count;
    }

    /** Data lines of a CSV body: everything after the header, ignoring the final newline. */
    protected static List<String> dataLines(String csv) {
        List<String> lines = new ArrayList<>(List.of(csv.split("\n", -1)));
        if (!lines.isEmpty() && lines.get(lines.size() - 1).isEmpty()) {
            lines.remove(lines.size() - 1);
        }
        return lines.subList(1, lines.size());
    }

    protected static String headerLine(String csv) {
        return csv.substring(0, csv.indexOf('\n'));
    }

    /**
     * One row of every exportable set for the user, all carrying {@code marker}
     * in their name so a leak of another owner's row is visible in any body.
     */
    protected void seedMarkerRows(TestUser user, String marker) {
        long userId = user.id();
        Account account = accounts.save(new Account(userId, marker + "-conta", AccountType.CHECKING,
                new BigDecimal("1234.50"), 1, CurrencyCode.BRL));
        accounts.save(new Account(userId, marker + "-iene", AccountType.CASH,
                new BigDecimal("1500.00"), 2, CurrencyCode.JPY));
        CreditCard card = creditCards.save(new CreditCard(userId, marker + "-cartao",
                CreditCardBrand.VISA, new BigDecimal("5000.00"), 10, 17, CurrencyCode.BRL));
        card.setDefaultPaymentAccount(account);
        creditCards.save(card);
        goals.save(new Goal(userId, marker + "-meta", new BigDecimal("900.00"),
                new BigDecimal("100.00"), today().plusDays(30)));
        wishlist.save(new WishlistItem(userId, marker + "-desejo", WishlistPriority.HIGH));

        Category category = categoryRepository.save(
                new Category(userId, marker + "-categoria", CategoryType.EXPENSE));
        Transaction tx = new Transaction(userId, TransactionType.EXPENSE, new BigDecimal("42.00"),
                marker + "-lancamento", today(), category);
        tx.setAccount(account);
        tx.setCurrency(CurrencyCode.BRL);
        transactions.save(tx);

        exchangeRates.save(new ExchangeRate(userId, CurrencyCode.USD, CurrencyCode.BRL,
                today(), new BigDecimal("5.4321000000"), RateSource.MANUAL));
    }

    /** {@code count} synthetic expenses via JDBC batches: fast and still real rows. */
    protected void bulkInsertTransactions(long userId, long categoryId, int count) {
        List<Object[]> rows = new ArrayList<>(count);
        LocalDate base = today();
        for (int i = 0; i < count; i++) {
            rows.add(new Object[] {
                    userId, "EXPENSE", new BigDecimal("10.00").add(BigDecimal.valueOf(i % 90)),
                    "synthetic-" + i, Date.valueOf(base.minusDays(i % 365)), categoryId, "BRL"});
        }
        jdbc.batchUpdate("""
                INSERT INTO transactions
                    (user_id, type, amount, description, occurred_on, category_id, currency)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """, rows);
    }

    /** {@code count} synthetic quotations on distinct dates (one USD to BRL per day). */
    protected void bulkInsertRates(long userId, int count) {
        List<Object[]> rows = new ArrayList<>(count);
        LocalDate base = today();
        for (int i = 0; i < count; i++) {
            rows.add(new Object[] {
                    userId, "USD", "BRL", Date.valueOf(base.minusDays(i)),
                    new BigDecimal("5.0000000000").add(BigDecimal.valueOf(i, 4)), "MANUAL"});
        }
        jdbc.batchUpdate("""
                INSERT INTO exchange_rates
                    (user_id, from_currency, to_currency, rate_date, rate, source, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, now(), now())
                """, rows);
    }
}
