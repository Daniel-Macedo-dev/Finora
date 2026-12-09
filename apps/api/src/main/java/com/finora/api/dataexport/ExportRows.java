package com.finora.api.dataexport;

import com.finora.api.account.Account;
import com.finora.api.category.Category;
import com.finora.api.common.money.CurrencyCode;
import com.finora.api.creditcard.CreditCard;
import com.finora.api.exchangerate.ExchangeRate;
import com.finora.api.goal.Goal;
import com.finora.api.transaction.Transaction;
import com.finora.api.wishlist.WishlistItem;
import java.math.BigDecimal;
import java.time.LocalDate;

/**
 * Detached copies of what the export writes. A row is built while its entity is
 * still managed and holds no reference to it, so the persistence context can be
 * cleared with the batch's rows still in hand. Enums are kept as their names.
 * Nothing here carries a password hash, a session token, an offline-mutation
 * receipt, a raw statement file or a notification: those entities are never read.
 */
public final class ExportRows {

    private ExportRows() {
    }

    public record TransactionRow(long id, String type, BigDecimal amount, CurrencyCode currency,
            String description, LocalDate date, long categoryId, String categoryName,
            Long accountId, String accountName, String paymentMethod, boolean legacyCredit,
            boolean financiallyActive, Long wishlistItemId, Long commitmentId,
            Long statementImportItemId, String notes, long version) {

        static TransactionRow from(Transaction t) {
            Account account = t.getAccount();
            return new TransactionRow(t.getId(), t.getType().name(), t.getAmount(), t.getCurrency(),
                    t.getDescription(), t.getOccurredOn(), t.getCategory().getId(),
                    t.getCategory().getName(),
                    account == null ? null : account.getId(),
                    account == null ? null : account.getName(),
                    t.getPaymentMethod() == null ? null : t.getPaymentMethod().name(),
                    t.isLegacyCredit(), t.isFinanciallyActive(), t.getWishlistItemId(),
                    t.getCommitmentId(), t.getStatementImportItemId(), t.getNotes(),
                    t.getVersion());
        }
    }

    public record AccountRow(long id, String name, String type, BigDecimal openingBalance,
            CurrencyCode currency, boolean archived, int displayOrder) {

        static AccountRow from(Account a) {
            return new AccountRow(a.getId(), a.getName(), a.getType().name(),
                    a.getOpeningBalance(), a.getCurrency(), a.isArchived(), a.getDisplayOrder());
        }
    }

    public record CategoryRow(long id, String name, String type, boolean active,
            boolean isDefault) {

        static CategoryRow from(Category c) {
            return new CategoryRow(c.getId(), c.getName(), c.getType().name(), c.isActive(),
                    c.isDefault());
        }
    }

    public record CreditCardRow(long id, String name, String issuer, String brand,
            String lastFourDigits, int closingDay, int dueDay, Long defaultPaymentAccountId,
            BigDecimal creditLimit, CurrencyCode currency, boolean archived) {

        static CreditCardRow from(CreditCard c) {
            Account payment = c.getDefaultPaymentAccount();
            return new CreditCardRow(c.getId(), c.getName(), c.getIssuer(), c.getBrand().name(),
                    c.getLastFourDigits(), c.getClosingDay(), c.getDueDay(),
                    payment == null ? null : payment.getId(), c.getCreditLimit(), c.getCurrency(),
                    c.isArchived());
        }
    }

    public record GoalRow(long id, String name, BigDecimal targetAmount, BigDecimal currentAmount,
            CurrencyCode currency, LocalDate targetDate, boolean archived, long version) {

        static GoalRow from(Goal g) {
            return new GoalRow(g.getId(), g.getName(), g.getTargetAmount(), g.getCurrentAmount(),
                    g.getCurrency(), g.getTargetDate(), g.isArchived(), g.getVersion());
        }
    }

    public record WishlistRow(long id, String name, String notes, Long categoryId,
            String categoryName, BigDecimal referencePrice, BigDecimal targetPrice,
            CurrencyCode currency, String priority, LocalDate desiredDate, String status,
            long version) {

        static WishlistRow from(WishlistItem w) {
            Category category = w.getCategory();
            return new WishlistRow(w.getId(), w.getName(), w.getNotes(),
                    category == null ? null : category.getId(),
                    category == null ? null : category.getName(), w.getReferencePrice(),
                    w.getTargetPrice(), w.getCurrency(), w.getPriority().name(),
                    w.getDesiredDate(), w.getStatus().name(), w.getVersion());
        }
    }

    public record ExchangeRateRow(long id, String fromCurrency, String toCurrency,
            LocalDate rateDate, BigDecimal rate, String source, long version) {

        static ExchangeRateRow from(ExchangeRate r) {
            return new ExchangeRateRow(r.getId(), r.getFromCurrency().name(),
                    r.getToCurrency().name(), r.getRateDate(), r.getRate(), r.getSource().name(),
                    r.getVersion());
        }
    }
}
