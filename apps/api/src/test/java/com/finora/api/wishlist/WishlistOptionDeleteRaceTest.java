package com.finora.api.wishlist;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mockingDetails;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.finora.api.AbstractIntegrationTest;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.http.MediaType;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/**
 * An online option DELETE that loses to another deletion must not claim it
 * deleted anything. The interleaving is forced: the other delete commits right
 * after this request has looked the option up.
 */
@Transactional(propagation = Propagation.NOT_SUPPORTED)
class WishlistOptionDeleteRaceTest extends AbstractIntegrationTest {

    @MockitoSpyBean
    private PurchaseOptionRepository options;

    @ParameterizedTest
    @ValueSource(booleans = {false, true})
    void theLosingDeleteIsAConflictRatherThanASecondSuccess(boolean wholeItem) throws Exception {
        TestUser user = registerUser();
        long item = postForId(user, "/api/wishlist", "{\"name\":\"Notebook\",\"priority\":\"HIGH\"}");
        long option = postForId(user, "/api/wishlist/" + item + "/options",
                "{\"merchant\":\"Loja\",\"kind\":\"CASH\",\"basePrice\":100.00}");
        AtomicBoolean fired = new AtomicBoolean();
        doAnswer(invocation -> {
            Object real = mockingDetails(invocation.getMock()).getMockCreationSettings()
                    .getDefaultAnswer().answer(invocation);
            if (fired.compareAndSet(false, true)) {
                CompletableFuture.runAsync(() -> {
                    try {
                        mockMvc.perform((wholeItem
                                        ? delete("/api/wishlist/{item}", item)
                                        : delete("/api/wishlist/{item}/options/{option}", item, option))
                                        .cookie(user.session()).with(csrf()))
                                .andExpect(status().isNoContent());
                    } catch (Exception e) {
                        throw new IllegalStateException(e);
                    }
                }).join();
            }
            return real;
        }).when(options).findByIdAndItemIdAndItemUserId(any(), any(), any());

        mockMvc.perform(delete("/api/wishlist/{item}/options/{option}", item, option)
                        .cookie(user.session()).with(csrf()))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("VERSION_CONFLICT"));
    }

    private long postForId(TestUser user, String path, String payload) throws Exception {
        String body = mockMvc.perform(post(path)
                        .cookie(user.session()).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(payload))
                .andExpect(status().isCreated())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        return objectMapper.readTree(body).get("id").asLong();
    }
}
