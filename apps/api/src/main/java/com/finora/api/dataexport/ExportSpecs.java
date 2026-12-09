package com.finora.api.dataexport;

import static com.finora.api.dataexport.ExportSpec.column;

import com.finora.api.dataexport.ExportRows.AccountRow;
import com.finora.api.dataexport.ExportRows.CategoryRow;
import com.finora.api.dataexport.ExportRows.CreditCardRow;
import com.finora.api.dataexport.ExportRows.ExchangeRateRow;
import com.finora.api.dataexport.ExportRows.GoalRow;
import com.finora.api.dataexport.ExportRows.TransactionRow;
import com.finora.api.dataexport.ExportRows.WishlistRow;
import jakarta.persistence.EntityManager;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;
import org.springframework.stereotype.Component;

/**
 * The columns of every exported set, in one place: the CSV header, the JSON
 * keys and the cell types all come from here. Column names are the API field
 * names; an amount is always followed by its currency (money columns first,
 * then {@code currency}).
 */
@Component
class ExportSpecs {

    private final Map<ExportDataset, ExportSpec<?>> datasets = new EnumMap<>(ExportDataset.class);
    private final ExportSpec<ExchangeRateRow> exchangeRates;

    ExportSpecs(EntityManager em, TransactionBatchReader transactions,
            OwnerSetReader owned, ExchangeRateBatchReader rates) {
        datasets.put(ExportDataset.TRANSACTIONS, new ExportSpec<>(List.of(
                column("id", (TransactionRow r) -> ExportValue.whole(r.id())),
                column("type", r -> ExportValue.text(r.type())),
                column("amount", r -> ExportValue.money(r.amount(), r.currency())),
                column("currency", r -> ExportValue.text(r.currency().name())),
                column("description", r -> ExportValue.text(r.description())),
                column("date", r -> ExportValue.day(r.date())),
                column("categoryId", r -> ExportValue.whole(r.categoryId())),
                column("categoryName", r -> ExportValue.text(r.categoryName())),
                column("accountId", r -> ExportValue.whole(r.accountId())),
                column("accountName", r -> ExportValue.text(r.accountName())),
                column("paymentMethod", r -> ExportValue.text(r.paymentMethod())),
                column("legacyCredit", r -> ExportValue.flag(r.legacyCredit())),
                column("financiallyActive", r -> ExportValue.flag(r.financiallyActive())),
                column("wishlistItemId", r -> ExportValue.whole(r.wishlistItemId())),
                column("commitmentId", r -> ExportValue.whole(r.commitmentId())),
                column("statementImportItemId", r -> ExportValue.whole(r.statementImportItemId())),
                column("notes", r -> ExportValue.text(r.notes())),
                column("version", r -> ExportValue.whole(r.version()))),
                transactions::readBatch, TransactionRow::id, em));

        datasets.put(ExportDataset.ACCOUNTS, new ExportSpec<>(List.of(
                column("id", (AccountRow r) -> ExportValue.whole(r.id())),
                column("name", r -> ExportValue.text(r.name())),
                column("type", r -> ExportValue.text(r.type())),
                column("openingBalance", r -> ExportValue.money(r.openingBalance(), r.currency())),
                column("currency", r -> ExportValue.text(r.currency().name())),
                column("archived", r -> ExportValue.flag(r.archived())),
                column("displayOrder", r -> ExportValue.whole((long) r.displayOrder()))),
                owned::accounts, AccountRow::id, em));

        datasets.put(ExportDataset.CATEGORIES, new ExportSpec<>(List.of(
                column("id", (CategoryRow r) -> ExportValue.whole(r.id())),
                column("name", r -> ExportValue.text(r.name())),
                column("type", r -> ExportValue.text(r.type())),
                column("active", r -> ExportValue.flag(r.active())),
                column("isDefault", r -> ExportValue.flag(r.isDefault()))),
                owned::categories, CategoryRow::id, em));

        datasets.put(ExportDataset.CREDIT_CARDS, new ExportSpec<>(List.of(
                column("id", (CreditCardRow r) -> ExportValue.whole(r.id())),
                column("name", r -> ExportValue.text(r.name())),
                column("issuer", r -> ExportValue.text(r.issuer())),
                column("brand", r -> ExportValue.text(r.brand())),
                column("lastFourDigits", r -> ExportValue.text(r.lastFourDigits())),
                column("closingDay", r -> ExportValue.whole((long) r.closingDay())),
                column("dueDay", r -> ExportValue.whole((long) r.dueDay())),
                column("defaultPaymentAccountId", r -> ExportValue.whole(r.defaultPaymentAccountId())),
                column("creditLimit", r -> ExportValue.money(r.creditLimit(), r.currency())),
                column("currency", r -> ExportValue.text(r.currency().name())),
                column("archived", r -> ExportValue.flag(r.archived()))),
                owned::creditCards, CreditCardRow::id, em));

        datasets.put(ExportDataset.GOALS, new ExportSpec<>(List.of(
                column("id", (GoalRow r) -> ExportValue.whole(r.id())),
                column("name", r -> ExportValue.text(r.name())),
                column("targetAmount", r -> ExportValue.money(r.targetAmount(), r.currency())),
                column("currentAmount", r -> ExportValue.money(r.currentAmount(), r.currency())),
                column("currency", r -> ExportValue.text(r.currency().name())),
                column("targetDate", r -> ExportValue.day(r.targetDate())),
                column("archived", r -> ExportValue.flag(r.archived())),
                column("version", r -> ExportValue.whole(r.version()))),
                owned::goals, GoalRow::id, em));

        datasets.put(ExportDataset.WISHLIST, new ExportSpec<>(List.of(
                column("id", (WishlistRow r) -> ExportValue.whole(r.id())),
                column("name", r -> ExportValue.text(r.name())),
                column("notes", r -> ExportValue.text(r.notes())),
                column("categoryId", r -> ExportValue.whole(r.categoryId())),
                column("categoryName", r -> ExportValue.text(r.categoryName())),
                column("referencePrice", r -> ExportValue.money(r.referencePrice(), r.currency())),
                column("targetPrice", r -> ExportValue.money(r.targetPrice(), r.currency())),
                column("currency", r -> ExportValue.text(r.currency().name())),
                column("priority", r -> ExportValue.text(r.priority())),
                column("desiredDate", r -> ExportValue.day(r.desiredDate())),
                column("status", r -> ExportValue.text(r.status())),
                column("version", r -> ExportValue.whole(r.version()))),
                owned::wishlist, WishlistRow::id, em));

        exchangeRates = new ExportSpec<>(List.of(
                column("id", (ExchangeRateRow r) -> ExportValue.whole(r.id())),
                column("fromCurrency", r -> ExportValue.text(r.fromCurrency())),
                column("toCurrency", r -> ExportValue.text(r.toCurrency())),
                column("rateDate", r -> ExportValue.day(r.rateDate())),
                column("rate", r -> ExportValue.rate(r.rate())),
                column("source", r -> ExportValue.text(r.source())),
                column("version", r -> ExportValue.whole(r.version()))),
                rates::readBatch, ExchangeRateRow::id, em);
    }

    ExportSpec<?> of(ExportDataset dataset) {
        return datasets.get(dataset);
    }

    ExportSpec<ExchangeRateRow> exchangeRates() {
        return exchangeRates;
    }
}
