package com.finora.api.account;

import com.finora.api.creditcard.payment.InvoicePaymentRepository;
import java.math.BigDecimal;
import java.time.Clock;
import java.time.LocalDate;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * The single formula for an account's current balance:
 *
 * <pre>
 * balance = opening balance
 *         + account-linked incomes − account-linked regular expenses
 *           (only those with occurredOn &lt;= today)
 *         − completed, non-reversed credit-card invoice payments
 *           (only those with paidOn &lt;= today)
 * </pre>
 *
 * <p>"Today" is the business clock's date. A transaction or an invoice payment
 * dated later is stored and forecast but has not moved money yet; it joins the
 * balance on its day with no write.
 *
 * <p>Card purchases never touch a bank account — only paying the invoice
 * moves cash, and it moves it exactly once (reversals restore it once).
 */
@Service
@Transactional(readOnly = true)
public class AccountBalanceService {

    private final AccountRepository accounts;
    private final InvoicePaymentRepository invoicePayments;
    private final Clock clock;

    public AccountBalanceService(AccountRepository accounts,
                                 InvoicePaymentRepository invoicePayments,
                                 Clock clock) {
        this.accounts = accounts;
        this.invoicePayments = invoicePayments;
        this.clock = clock;
    }

    public BigDecimal currentBalance(Account account) {
        LocalDate today = LocalDate.now(clock);
        BigDecimal movement = accounts.netMovementThrough(
                account.getId(), account.getUserId(), today);
        BigDecimal settled = invoicePayments.sumCompletedByAccount(
                account.getId(), account.getUserId(), today);
        return account.getOpeningBalance()
                .add(movement != null ? movement : BigDecimal.ZERO)
                .subtract(settled);
    }

    /**
     * The same formula for a whole list of accounts, in two queries total.
     *
     * <p>Calling {@link #currentBalance} in a loop costs two queries per row,
     * which an overview of every account turns into a scan per account. The
     * grouped queries below are read once and joined in memory against a map
     * bounded by the user's own account count.
     *
     * @param accountList accounts already loaded and owner-verified by the caller
     * @return balance per account id, in the caller's iteration order
     */
    public Map<Long, BigDecimal> currentBalances(Long userId, List<Account> accountList) {
        LocalDate today = LocalDate.now(clock);
        Map<Long, BigDecimal> movements = toMap(
                accounts.netMovementGroupedByAccount(userId, today));
        Map<Long, BigDecimal> settled = toMap(
                invoicePayments.sumCompletedGroupedByAccount(userId, today));
        Map<Long, BigDecimal> balances = new LinkedHashMap<>();
        for (Account account : accountList) {
            balances.put(
                    account.getId(),
                    account.getOpeningBalance()
                            .add(movements.getOrDefault(account.getId(), BigDecimal.ZERO))
                            .subtract(settled.getOrDefault(account.getId(), BigDecimal.ZERO)));
        }
        return balances;
    }

    private static Map<Long, BigDecimal> toMap(List<Object[]> rows) {
        Map<Long, BigDecimal> map = new LinkedHashMap<>();
        for (Object[] row : rows) {
            if (row[0] == null) {
                continue;
            }
            map.put((Long) row[0], row[1] == null ? BigDecimal.ZERO : (BigDecimal) row[1]);
        }
        return map;
    }
}
