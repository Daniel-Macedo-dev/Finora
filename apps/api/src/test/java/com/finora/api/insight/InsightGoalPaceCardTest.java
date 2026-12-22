package com.finora.api.insight;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.finora.api.common.money.CurrencyCode;
import com.finora.api.financialcontext.FinancialContextCardFixtures;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.MediaType;
import tools.jackson.databind.JsonNode;

/** A goal's pace is measured against the surplus left after the card. */
class InsightGoalPaceCardTest extends FinancialContextCardFixtures {

    /** 3 000 in and 1 000 out a month, and a goal asking 1 000 a month. */
    @BeforeEach
    void historyAndGoal() throws Exception {
        for (int back = 1; back <= 3; back++) {
            income("3000.00", back, CurrencyCode.BRL);
            expense("1000.00", back, CurrencyCode.BRL);
        }
        mockMvc.perform(post("/api/goals")
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name": "Viagem", "targetAmount": 1000.00, "currentAmount": 0,
                                 "targetDate": "%s", "currency": "BRL"}
                                """.formatted(month.plusMonths(1).atDay(28))))
                .andExpect(status().isCreated());
    }

    private JsonNode insights() throws Exception {
        return read("/api/insights?month=" + month);
    }

    private static JsonNode offPace(JsonNode response) {
        for (JsonNode insight : response.get("insights")) {
            if (insight.get("type").asString().equals("GOAL_OFF_PACE")) {
                return insight;
            }
        }
        return null;
    }

    private void cardHistory(CurrencyCode currency, String amount) throws Exception {
        long card = card(currency);
        for (int back = 1; back <= 3; back++) {
            purchase(card, amount, back, 1);
        }
    }

    @Test
    void withoutACardTheGoalIsOnPace() throws Exception {
        assertThat(offPace(insights())).isNull();
    }

    @Test
    void aGoalIsOffPaceOnceTheCardIsCounted() throws Exception {
        cardHistory(CurrencyCode.BRL, "1200.00");

        JsonNode goal = offPace(insights());

        assertThat(goal).isNotNull();
        assertThat(goal.get("message").asString()).contains("800,00");
    }

    @Test
    void aForeignCardWithoutARateWithholdsGoalPace() throws Exception {
        cardHistory(CurrencyCode.USD, "240.00");

        JsonNode response = insights();

        assertThat(offPace(response)).isNull();
        List<String> withheld = new ArrayList<>();
        response.at("/aggregateCoverage/unavailableRules")
                .forEach(rule -> withheld.add(rule.asString()));
        assertThat(withheld).contains("GOAL_OFF_PACE");
    }

    @Test
    void aForeignCardWithRatesPutsTheGoalOffPace() throws Exception {
        cardHistory(CurrencyCode.USD, "240.00");
        for (int back = 1; back <= 3; back++) {
            rate(CurrencyCode.USD, month.minusMonths(back).atEndOfMonth(), "5.00");
        }

        JsonNode goal = offPace(insights());

        assertThat(goal).isNotNull();
        assertThat(goal.get("message").asString()).contains("800,00");
    }
}
