package com.finora.api.commitment;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.finora.api.AbstractIntegrationTest;
import com.finora.api.category.CategoryType;
import java.time.Clock;
import java.time.LocalDate;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.ResultActions;

class CommitmentApiIntegrationTest extends AbstractIntegrationTest {

    @Autowired
    private Clock clock;

    private TestUser user;
    private Long subscriptionsCategoryId;

    @BeforeEach
    void setUp() throws Exception {
        user = registerUser();
        subscriptionsCategoryId = categoryId(user, "Assinaturas", CategoryType.EXPENSE);
    }

    @Test
    void projectsUpcomingOccurrencesAcrossMonths() throws Exception {
        mockMvc.perform(post("/api/commitments")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"description": "Streaming", "amount": 39.90, "categoryId": %d,
                                 "cadence": "MONTHLY", "dueDay": 10, "startDate": "2026-01-01"}
                                """.formatted(subscriptionsCategoryId)))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.nextDueDate").isNotEmpty());

        mockMvc.perform(get("/api/commitments/upcoming")
                        .cookie(user.session())
                        .param("from", "2026-07-01")
                        .param("months", "2"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items.length()").value(2))
                .andExpect(jsonPath("$.items[0].dueDate").value("2026-07-10"))
                .andExpect(jsonPath("$.items[1].dueDate").value("2026-08-10"))
                // Single-currency window still consolidates, and now says so.
                .andExpect(jsonPath("$.expenseTotals.baseComplete").value(true))
                .andExpect(jsonPath("$.expenseTotals.baseTotal").value(79.80))
                .andExpect(jsonPath("$.expenseTotals.byCurrency[0].currency").value("BRL"))
                .andExpect(jsonPath("$.expenseTotals.unconvertedCurrencies").isEmpty())
                .andExpect(jsonPath("$.incomeTotals.byCurrency").isEmpty());
    }

    // --- what is to pay and what is to receive are never one figure --------

    @Test
    void upcomingAndDashboardKeepIncomeApartFromBills() throws Exception {
        dueToday("Salário", "8200.00", "Salário", CategoryType.INCOME, "BRL");
        dueToday("Aluguel", "2000.00", "Moradia", CategoryType.EXPENSE, "BRL");
        dueToday("Streaming", "100.00", "Assinaturas", CategoryType.EXPENSE, "BRL");

        upcomingNow()
                .andExpect(jsonPath("$.items.length()").value(3))
                .andExpect(jsonPath("$.expenseTotals.baseTotal").value(2100.00))
                .andExpect(jsonPath("$.incomeTotals.baseTotal").value(8200.00))
                .andExpect(jsonPath("$.totals").doesNotExist());
        dashboard()
                .andExpect(jsonPath("$.upcomingCommitments.length()").value(3))
                .andExpect(jsonPath("$.upcomingExpenseTotals.baseTotal").value(2100.00))
                .andExpect(jsonPath("$.upcomingIncomeTotals.baseTotal").value(8200.00))
                .andExpect(jsonPath("$.upcomingCommitmentsTotal").doesNotExist());
    }

    @Test
    void eachSideGroupsItsOwnCurrencies() throws Exception {
        dueToday("Salário", "1000.00", "Salário", CategoryType.INCOME, "BRL");
        dueToday("Consultoria", "500.00", "Salário", CategoryType.INCOME, "EUR");
        dueToday("Aluguel", "100.00", "Moradia", CategoryType.EXPENSE, "BRL");
        dueToday("Streaming", "20.00", "Assinaturas", CategoryType.EXPENSE, "USD");

        upcomingNow()
                .andExpect(jsonPath("$.expenseTotals.byCurrency.length()").value(2))
                .andExpect(jsonPath("$.expenseTotals.byCurrency[0].currency").value("BRL"))
                .andExpect(jsonPath("$.expenseTotals.byCurrency[0].amount").value(100.00))
                .andExpect(jsonPath("$.expenseTotals.byCurrency[1].currency").value("USD"))
                .andExpect(jsonPath("$.expenseTotals.byCurrency[1].amount").value(20.00))
                .andExpect(jsonPath("$.incomeTotals.byCurrency.length()").value(2))
                .andExpect(jsonPath("$.incomeTotals.byCurrency[0].currency").value("BRL"))
                .andExpect(jsonPath("$.incomeTotals.byCurrency[0].amount").value(1000.00))
                .andExpect(jsonPath("$.incomeTotals.byCurrency[1].currency").value("EUR"))
                .andExpect(jsonPath("$.incomeTotals.byCurrency[1].amount").value(500.00));
        dashboard()
                .andExpect(jsonPath("$.upcomingExpenseTotals.byCurrency.length()").value(2))
                .andExpect(jsonPath("$.upcomingExpenseTotals.byCurrency[1].currency").value("USD"))
                .andExpect(jsonPath("$.upcomingIncomeTotals.byCurrency.length()").value(2))
                .andExpect(jsonPath("$.upcomingIncomeTotals.byCurrency[1].currency").value("EUR"));
    }

    @Test
    void onlyIncomeLeavesNothingToPay() throws Exception {
        dueToday("Salário", "8200.00", "Salário", CategoryType.INCOME, "BRL");

        upcomingNow()
                .andExpect(jsonPath("$.expenseTotals.byCurrency").isEmpty())
                .andExpect(jsonPath("$.incomeTotals.baseTotal").value(8200.00));
        dashboard()
                .andExpect(jsonPath("$.upcomingExpenseTotals.byCurrency").isEmpty())
                .andExpect(jsonPath("$.upcomingIncomeTotals.baseTotal").value(8200.00));
    }

    @Test
    void onlyBillsLeaveNothingToReceive() throws Exception {
        dueToday("Aluguel", "2100.00", "Moradia", CategoryType.EXPENSE, "BRL");

        upcomingNow()
                .andExpect(jsonPath("$.expenseTotals.baseTotal").value(2100.00))
                .andExpect(jsonPath("$.incomeTotals.byCurrency").isEmpty());
        dashboard()
                .andExpect(jsonPath("$.upcomingExpenseTotals.baseTotal").value(2100.00))
                .andExpect(jsonPath("$.upcomingIncomeTotals.byCurrency").isEmpty());
    }

    @Test
    void anEmptyWindowHasNeitherSide() throws Exception {
        recurring("Seguro", "900.00", "Moradia", CategoryType.EXPENSE, "BRL",
                LocalDate.now(clock).plusDays(400));

        upcomingNow()
                .andExpect(jsonPath("$.items").isEmpty())
                .andExpect(jsonPath("$.expenseTotals.byCurrency").isEmpty())
                .andExpect(jsonPath("$.incomeTotals.byCurrency").isEmpty());
        dashboard()
                .andExpect(jsonPath("$.upcomingExpenseTotals.byCurrency").isEmpty())
                .andExpect(jsonPath("$.upcomingIncomeTotals.byCurrency").isEmpty());
    }

    private void dueToday(String description, String amount, String category, CategoryType type,
            String currency) throws Exception {
        recurring(description, amount, category, type, currency, LocalDate.now(clock));
    }

    /** A yearly entry, so it falls due exactly once: on its start date. */
    private void recurring(String description, String amount, String category, CategoryType type,
            String currency, LocalDate startDate) throws Exception {
        mockMvc.perform(post("/api/commitments")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"description": "%s", "amount": %s, "categoryId": %d,
                                 "cadence": "YEARLY", "startDate": "%s", "currency": "%s"}
                                """.formatted(description, amount,
                                categoryId(user, category, type), startDate, currency)))
                .andExpect(status().isCreated());
    }

    private ResultActions upcomingNow() throws Exception {
        return mockMvc.perform(get("/api/commitments/upcoming").cookie(user.session()))
                .andExpect(status().isOk());
    }

    private ResultActions dashboard() throws Exception {
        return mockMvc.perform(get("/api/dashboard").cookie(user.session()))
                .andExpect(status().isOk());
    }

    @Test
    void requiresDueDayForMonthlyCadence() throws Exception {
        mockMvc.perform(post("/api/commitments")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"description": "Academia", "amount": 120.00, "categoryId": %d,
                                 "cadence": "MONTHLY", "startDate": "2026-01-01"}
                                """.formatted(subscriptionsCategoryId)))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("COMMITMENT_DUE_DAY_REQUIRED"));
    }

    @Test
    void rejectsEndDateBeforeStartDate() throws Exception {
        mockMvc.perform(post("/api/commitments")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"description": "Curso", "amount": 200.00, "categoryId": %d,
                                 "cadence": "MONTHLY", "dueDay": 5,
                                 "startDate": "2026-06-01", "endDate": "2026-05-01"}
                                """.formatted(subscriptionsCategoryId)))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("COMMITMENT_INVALID_PERIOD"));
    }
}
