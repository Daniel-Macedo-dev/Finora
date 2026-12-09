package com.finora.api.exchangerate;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.finora.api.budget.Budget;
import com.finora.api.common.error.ConflictException;
import com.finora.api.common.web.GlobalExceptionHandler;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.MediaType;
import org.springframework.orm.ObjectOptimisticLockingFailureException;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * The 409 mapping of version conflicts: one test per code. Twelve entities
 * carry {@code @Version}, so the exchange-rate code must never label a
 * conflict of another entity (RF-19). The advice is exercised through a
 * standalone MockMvc with throwing endpoints, which needs neither a database
 * nor a Spring context.
 */
class OptimisticLockMappingTest {

    @RestController
    static class Thrower {

        @GetMapping("/budget-class")
        void budgetByClass() {
            throw new ObjectOptimisticLockingFailureException(Budget.class, 7L);
        }

        @GetMapping("/budget-name")
        void budgetByName() {
            throw new ObjectOptimisticLockingFailureException(Budget.class.getName(), 7L);
        }

        @GetMapping("/rate-class")
        void rateByClass() {
            throw new ObjectOptimisticLockingFailureException(ExchangeRate.class, 7L);
        }

        @GetMapping("/rate-name")
        void rateByName() {
            throw new ObjectOptimisticLockingFailureException(ExchangeRate.class.getName(), 7L);
        }

        @GetMapping("/conflict")
        void conflict() {
            throw new ConflictException("SOME_CONFLICT", "Algo mudou.");
        }
    }

    private MockMvc mvc;

    @BeforeEach
    void standalone() {
        mvc = MockMvcBuilders.standaloneSetup(new Thrower())
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();
    }

    @Test
    void budgetConflictByClassIsGenericVersionConflictNeverTheExchangeRateCode() throws Exception {
        mvc.perform(get("/budget-class"))
                .andExpect(status().isConflict())
                .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_PROBLEM_JSON))
                .andExpect(jsonPath("$.code").value("VERSION_CONFLICT"))
                .andExpect(jsonPath("$.status").value(409));
    }

    @Test
    void budgetConflictByEntityNameIsGenericVersionConflict() throws Exception {
        mvc.perform(get("/budget-name"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("VERSION_CONFLICT"));
    }

    @Test
    void exchangeRateConflictByClassIsExchangeRateVersionConflict() throws Exception {
        mvc.perform(get("/rate-class"))
                .andExpect(status().isConflict())
                .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_PROBLEM_JSON))
                .andExpect(jsonPath("$.code").value("EXCHANGE_RATE_VERSION_CONFLICT"));
    }

    @Test
    void exchangeRateConflictByEntityNameIsExchangeRateVersionConflict() throws Exception {
        mvc.perform(get("/rate-name"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("EXCHANGE_RATE_VERSION_CONFLICT"));
    }

    @Test
    void conflictExceptionIs409WithItsOwnCode() throws Exception {
        mvc.perform(get("/conflict"))
                .andExpect(status().isConflict())
                .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_PROBLEM_JSON))
                .andExpect(jsonPath("$.code").value("SOME_CONFLICT"))
                .andExpect(jsonPath("$.detail").value("Algo mudou."));
    }
}
