package com.finora.api.notification;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import com.finora.api.AbstractIntegrationTest;
import com.finora.api.category.CategoryType;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.LocalDate;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;

/**
 * The inbox follows a moved bill's new date. Every date comes from the
 * injected {@link Clock}.
 */
@Transactional(propagation = Propagation.NOT_SUPPORTED)
class NotificationMovedOccurrenceTest extends AbstractIntegrationTest {

    @Autowired
    private Clock clock;

    private TestUser user;
    private LocalDate today;

    @BeforeEach
    void setUp() throws Exception {
        today = LocalDate.now(clock);
        user = registerUser();
    }

    /** Scheduled before the synchronizer's window and after it. */
    @ParameterizedTest
    @ValueSource(ints = {-45, 40})
    void followsABillMovedIntoInsideAndOutOfTheWindow(int origin) throws Exception {
        LocalDate scheduled = today.plusDays(origin);
        long account = create("/api/accounts",
                "{\"name\": \"Conta\", \"type\": \"CHECKING\", \"openingBalance\": 1000.00}");
        long bill = create("/api/commitments", """
                {"description": "Internet", "amount": 10.00, "categoryId": %d,
                 "cadence": "YEARLY", "startDate": "%s",
                 "targetKind": "ACCOUNT_TRANSACTION", "accountId": %d}
                """.formatted(categoryId(user, "Assinaturas", CategoryType.EXPENSE),
                scheduled, account));
        String key = "COMMITMENT:%d:%s".formatted(bill, scheduled);

        move(bill, scheduled, today.plusDays(1));
        assertThat(sync().get("created").asInt()).isEqualTo(1);
        JsonNode first = only("ACTIVE");
        assertThat(first.get("sourceKey").asString()).isEqualTo(key);
        assertThat(first.get("type").asString()).isEqualTo("RECURRING_DUE_SOON");
        assertThat(first.get("eventDate").asString()).isEqualTo(today.plusDays(1).toString());

        move(bill, scheduled, today.minusDays(2));
        JsonNode moved = sync();
        assertThat(moved.get("created").asInt()).isZero();
        assertThat(moved.get("resolved").asInt()).isZero();
        JsonNode second = only("ACTIVE");
        assertThat(second.get("id").asLong()).isEqualTo(first.get("id").asLong());
        assertThat(second.get("sourceKey").asString()).isEqualTo(key);
        assertThat(second.get("type").asString()).isEqualTo("RECURRING_OVERDUE");
        assertThat(second.get("eventDate").asString()).isEqualTo(today.minusDays(2).toString());

        move(bill, scheduled, today.plusDays(60));
        assertThat(sync().get("resolved").asInt()).isEqualTo(1);
        assertThat(list("ACTIVE").get("totalElements").asInt()).isZero();
        assertThat(only("RESOLVED").get("id").asLong()).isEqualTo(first.get("id").asLong());
    }

    /** Scheduled inside the synchronizer's window, moved back before it. */
    @Test
    void keepsWarningABillMovedBackOutOfTheWindow() throws Exception {
        LocalDate scheduled = today.plusDays(2);
        long account = create("/api/accounts",
                "{\"name\": \"Conta\", \"type\": \"CHECKING\", \"openingBalance\": 1000.00}");
        long bill = create("/api/commitments", """
                {"description": "Internet", "amount": 10.00, "categoryId": %d,
                 "cadence": "YEARLY", "startDate": "%s",
                 "targetKind": "ACCOUNT_TRANSACTION", "accountId": %d}
                """.formatted(categoryId(user, "Assinaturas", CategoryType.EXPENSE),
                scheduled, account));
        assertThat(sync().get("created").asInt()).isEqualTo(1);
        long id = only("ACTIVE").get("id").asLong();

        move(bill, scheduled, today.minusDays(45));

        assertThat(sync().get("resolved").asInt()).isZero();
        JsonNode kept = only("ACTIVE");
        assertThat(kept.get("id").asLong()).isEqualTo(id);
        assertThat(kept.get("type").asString()).isEqualTo("RECURRING_OVERDUE");
        assertThat(kept.get("eventDate").asString()).isEqualTo(today.minusDays(45).toString());
    }

    private JsonNode send(MockHttpServletRequestBuilder request, String json, int expected)
            throws Exception {
        request.cookie(user.session()).with(csrf());
        if (json != null) {
            request.contentType(MediaType.APPLICATION_JSON).content(json);
        }
        MvcResult result = mockMvc.perform(request).andReturn();
        String text = result.getResponse().getContentAsString(StandardCharsets.UTF_8);
        assertThat(result.getResponse().getStatus()).as(text).isEqualTo(expected);
        return text.isBlank() ? null : objectMapper.readTree(text);
    }

    private long create(String url, String json) throws Exception {
        return send(post(url), json, 201).get("id").asLong();
    }

    private void move(long bill, LocalDate scheduled, LocalDate newDate) throws Exception {
        send(post("/api/commitments/%d/occurrences/%s/reschedule".formatted(bill, scheduled)),
                "{\"newDate\": \"%s\"}".formatted(newDate), 200);
    }

    private JsonNode sync() throws Exception {
        return send(post("/api/notifications/sync"), null, 200);
    }

    private JsonNode list(String filter) throws Exception {
        return send(get("/api/notifications?filter=" + filter), null, 200);
    }

    private JsonNode only(String filter) throws Exception {
        JsonNode content = list(filter).get("content");
        assertThat(content).hasSize(1);
        return content.get(0);
    }
}
