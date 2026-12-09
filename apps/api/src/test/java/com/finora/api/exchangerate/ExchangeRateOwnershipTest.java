package com.finora.api.exchangerate;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.finora.api.AbstractIntegrationTest;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.LocalDate;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;

/**
 * RF-03, following docs/security.md ("Modelo de posse"): another owner's
 * quotation behaves as absent (404, never 403) on every route that cites its
 * id, the other owner's list never shows it, and an attack attempt leaves the
 * victim's row untouched.
 */
class ExchangeRateOwnershipTest extends AbstractIntegrationTest {

    private static final String URL = "/api/exchange-rates";

    @Autowired
    private Clock clock;

    @Autowired
    private ExchangeRateRepository rates;

    private LocalDate today;
    private TestUser owner;
    private TestUser attacker;
    private long ownerRateId;

    @BeforeEach
    void twoUsers() throws Exception {
        today = LocalDate.now(clock);
        owner = registerUser("Titular");
        attacker = registerUser("Invasor");
        String json = mockMvc.perform(post(URL)
                        .cookie(owner.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"from": "USD", "to": "BRL", "rateDate": "%s", "rate": 5.1}
                                """.formatted(today)))
                .andExpect(status().isCreated())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        ownerRateId = objectMapper.readTree(json).get("id").asLong();
    }

    @Test
    void foreignIdIsNotFoundOnGetPutAndDelete() throws Exception {
        mockMvc.perform(get(URL + "/" + ownerRateId).cookie(attacker.session()))
                .andExpect(status().isNotFound());
        mockMvc.perform(put(URL + "/" + ownerRateId)
                        .cookie(attacker.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"rate\": 99, \"version\": 0}"))
                .andExpect(status().isNotFound());
        mockMvc.perform(delete(URL + "/" + ownerRateId)
                        .cookie(attacker.session()).with(csrf()))
                .andExpect(status().isNotFound());
    }

    @Test
    void attackAttemptsLeaveTheOwnersRowIntact() throws Exception {
        mockMvc.perform(put(URL + "/" + ownerRateId)
                .cookie(attacker.session()).with(csrf())
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"rate\": 99, \"version\": 0}"));
        mockMvc.perform(delete(URL + "/" + ownerRateId)
                .cookie(attacker.session()).with(csrf()));

        mockMvc.perform(get(URL + "/" + ownerRateId).cookie(owner.session()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.rate").value("5.1000000000"))
                .andExpect(jsonPath("$.version").value(0));
        assertThat(rates.findAllByUserIdOrderByIdAsc(owner.id())).hasSize(1);
    }

    @Test
    void theOtherOwnersListHasNoRowsOfTheTitular() throws Exception {
        mockMvc.perform(get(URL).cookie(attacker.session()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.totalElements").value(0))
                .andExpect(jsonPath("$.content.length()").value(0));
        // The owner is never taken from the query string.
        mockMvc.perform(get(URL).param("userId", String.valueOf(owner.id()))
                        .cookie(attacker.session()))
                .andExpect(jsonPath("$.totalElements").value(0));
    }

    private org.springframework.test.web.servlet.ResultActions importAs(
            TestUser user, String path, String onDuplicate) throws Exception {
        String file = "date,from,to,rate\n%s,USD,BRL,9.9\n".formatted(today);
        var request = org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                .multipart(URL + path)
                .file(new org.springframework.mock.web.MockMultipartFile("file", "r.csv",
                        "text/csv", file.getBytes(StandardCharsets.UTF_8)));
        if (onDuplicate != null) {
            request.param("onDuplicate", onDuplicate);
        }
        return mockMvc.perform(request.cookie(user.session()).with(csrf()));
    }

    @Test
    void importNeverSeesOrTouchesTheOwnersRows() throws Exception {
        // For the attacker the owner's identical triple is not a database duplicate.
        importAs(attacker, "/import/preview", null)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.valid.length()").value(1))
                .andExpect(jsonPath("$.duplicates.length()").value(0));

        importAs(attacker, "/import", "OVERWRITE")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.created").value(1))
                .andExpect(jsonPath("$.overwritten").value(0));

        mockMvc.perform(get(URL + "/" + ownerRateId).cookie(owner.session()))
                .andExpect(jsonPath("$.rate").value("5.1000000000"))
                .andExpect(jsonPath("$.version").value(0));
        assertThat(rates.findAllByUserIdOrderByIdAsc(owner.id())).hasSize(1);
        assertThat(rates.findAllByUserIdOrderByIdAsc(attacker.id())).hasSize(1);
    }

    @Test
    void theOwnerSeesHisOwnRowAsADatabaseDuplicate() throws Exception {
        importAs(owner, "/import/preview", null)
                .andExpect(jsonPath("$.duplicates[0].reason").value("DUPLICATE_IN_DATABASE"));
    }

    @Test
    void duplicateDetectionNeverCrossesOwners() throws Exception {
        mockMvc.perform(post(URL)
                        .cookie(attacker.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"from": "USD", "to": "BRL", "rateDate": "%s", "rate": 4.9}
                                """.formatted(today)))
                .andExpect(status().isCreated());

        assertThat(rates.findAllByUserIdOrderByIdAsc(owner.id())).hasSize(1);
        assertThat(rates.findAllByUserIdOrderByIdAsc(attacker.id())).hasSize(1);
    }
}
