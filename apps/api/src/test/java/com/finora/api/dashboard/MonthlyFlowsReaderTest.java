package com.finora.api.dashboard;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.finora.api.AbstractIntegrationTest;
import com.finora.api.category.CategoryType;
import com.finora.api.common.money.CurrencyCode;
import com.finora.api.dashboard.MonthlyFlowsReader.CategoryFlow;
import com.finora.api.dashboard.MonthlyFlowsReader.FlowType;
import com.finora.api.dashboard.MonthlyFlowsReader.MonthlyFlows;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.LocalDate;
import java.time.YearMonth;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import tools.jackson.databind.JsonNode;

/**
 * The reader is what the dashboard and the annual report share, so its two
 * views (by currency, and by category and currency) must agree: the per-category
 * sums of a currency add up to its total, including the credit adjustment that
 * has no category. Dates come from the injected {@link Clock}.
 */
class MonthlyFlowsReaderTest extends AbstractIntegrationTest {

    @Autowired
    private MonthlyFlowsReader reader;

    @Autowired
    private Clock clock;

    private LocalDate today;
    private TestUser alice;
    private TestUser bruno;

    @BeforeEach
    void twoOwners() throws Exception {
        today = LocalDate.now(clock);
        alice = registerUser("Alice");
        bruno = registerUser("Bruno");
    }

    private long usdCardWithAHundredDollarPurchase(TestUser owner) throws Exception {
        String card = mockMvc.perform(post("/api/credit-cards")
                        .cookie(owner.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name": "Cartão USD", "brand": "VISA", "creditLimit": 10000.00,
                                 "closingDay": 5, "dueDay": 12, "currency": "USD",
                                 "lastFourDigits": "1234"}
                                """))
                .andExpect(status().isCreated())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        long cardId = objectMapper.readTree(card).get("id").asLong();
        mockMvc.perform(post("/api/credit-cards/{id}/purchases", cardId)
                        .cookie(owner.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"description": "Compra", "categoryId": %d,
                                 "purchaseDate": "%s", "totalAmount": 100.00,
                                 "installmentCount": 1}
                                """.formatted(categoryId(owner, "Compras", CategoryType.EXPENSE),
                                today)))
                .andExpect(status().isCreated());
        return cardId;
    }

    private JsonNode firstInvoice(TestUser owner, long cardId) throws Exception {
        String invoices = mockMvc.perform(
                        get("/api/credit-cards/{id}/invoices", cardId).cookie(owner.session()))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        return objectMapper.readTree(invoices).get(0);
    }

    private void transaction(TestUser owner, String type, String amount, LocalDate date,
            Long categoryId, String currency) throws Exception {
        mockMvc.perform(post("/api/transactions")
                        .cookie(owner.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"type": "%s", "amount": %s, "description": "Teste",
                                 "date": "%s", "categoryId": %d, "currency": "%s"}
                                """.formatted(type, amount, date, categoryId, currency)))
                .andExpect(status().isCreated());
    }

    @Test
    void aCreditAdjustmentWithoutACategoryStaysInTheSumsInANullCategoryBucket()
            throws Exception {
        long card = usdCardWithAHundredDollarPurchase(alice);
        JsonNode invoice = firstInvoice(alice, card);
        YearMonth reference = YearMonth.parse(invoice.get("referenceMonth").asString()
                .substring(0, 7));
        mockMvc.perform(post("/api/credit-cards/{c}/invoices/{i}/adjustments",
                        card, invoice.get("id").asLong())
                        .cookie(alice.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"kind": "REFUND", "description": "Estorno", "amount": 10.00}
                                """))
                .andExpect(status().isCreated());

        MonthlyFlows total = reader.read(alice.id(), reference, reference, today);
        List<CategoryFlow> byCategory = reader.readByCategory(
                alice.id(), reference, reference, today);

        // 100.00 of purchase minus the 10.00 refund.
        assertThat(total.expenseByCurrency(reference).get(CurrencyCode.USD))
                .isEqualByComparingTo("90.00");
        assertThat(byCategory).filteredOn(flow -> flow.categoryId() == null)
                .singleElement()
                .satisfies(flow -> {
                    assertThat(flow.amount()).isEqualByComparingTo("-10.00");
                    assertThat(flow.type()).isEqualTo(FlowType.EXPENSE);
                    assertThat(flow.currency()).isEqualTo(CurrencyCode.USD);
                });
        BigDecimal categorySum = byCategory.stream()
                .filter(flow -> flow.type() == FlowType.EXPENSE
                        && flow.currency() == CurrencyCode.USD)
                .map(CategoryFlow::amount)
                .reduce(BigDecimal.ZERO, BigDecimal::add);
        assertThat(categorySum).isEqualByComparingTo("90.00");
    }

    @Test
    void cardFlowsAreAnchoredOnTheLastDayOfTheInvoiceMonthCappedAtToday() throws Exception {
        long card = usdCardWithAHundredDollarPurchase(alice);
        YearMonth reference = YearMonth.parse(firstInvoice(alice, card).get("referenceMonth")
                .asString().substring(0, 7));

        List<CategoryFlow> flows = reader.readByCategory(
                alice.id(), reference, reference, today);

        LocalDate expected = reference.atEndOfMonth().isAfter(today)
                ? today : reference.atEndOfMonth();
        assertThat(MonthlyFlowsReader.cardConversionDate(reference, today)).isEqualTo(expected);
        assertThat(flows).isNotEmpty().allSatisfy(flow -> assertThat(flow.date())
                .isEqualTo(expected));
        assertThat(reader.read(alice.id(), reference, reference, today)
                .cardExpenseGroups(reference))
                .singleElement()
                .satisfies(group -> assertThat(group.date()).isEqualTo(expected));
    }

    @Test
    void transactionFlowsKeepTheirOwnDayTypeCategoryAndCurrency() throws Exception {
        YearMonth month = YearMonth.from(today).minusMonths(1);
        Long salary = categoryId(alice, "Salário", CategoryType.INCOME);
        Long food = categoryId(alice, "Alimentação", CategoryType.EXPENSE);
        transaction(alice, "INCOME", "1000.00", month.atDay(2), salary, "BRL");
        transaction(alice, "EXPENSE", "30.00", month.atDay(3), food, "USD");
        transaction(alice, "EXPENSE", "20.00", month.atDay(3), food, "USD");
        transaction(alice, "EXPENSE", "5.00", month.atDay(9), food, "USD");

        List<CategoryFlow> flows = reader.readByCategory(alice.id(), month, month, today);

        assertThat(flows).hasSize(3);
        assertThat(flows).filteredOn(flow -> flow.date().equals(month.atDay(3)))
                .singleElement()
                .satisfies(flow -> {
                    assertThat(flow.amount()).isEqualByComparingTo("50.00");
                    assertThat(flow.categoryName()).isEqualTo("Alimentação");
                    assertThat(flow.month()).isEqualTo(month);
                });
        assertThat(flows).filteredOn(flow -> flow.type() == FlowType.INCOME)
                .singleElement()
                .satisfies(flow -> assertThat(flow.currency()).isEqualTo(CurrencyCode.BRL));
    }

    @Test
    void anotherOwnersFlowsAreNeverRead() throws Exception {
        YearMonth month = YearMonth.from(today).minusMonths(1);
        transaction(bruno, "EXPENSE", "99.00", month.atDay(3),
                categoryId(bruno, "Alimentação", CategoryType.EXPENSE), "USD");
        usdCardWithAHundredDollarPurchase(bruno);

        YearMonth next = YearMonth.from(today).plusMonths(1);
        assertThat(reader.readByCategory(alice.id(), month, next, today)).isEmpty();
        assertThat(reader.read(alice.id(), month, next, today).currenciesInWindow()).isEmpty();
    }
}
