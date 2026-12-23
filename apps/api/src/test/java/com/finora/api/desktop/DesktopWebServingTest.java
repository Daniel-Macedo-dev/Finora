package com.finora.api.desktop;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.setup.SecurityMockMvcConfigurers.springSecurity;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.user;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.head;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.forwardedUrl;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockFilterChain;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.context.junit.jupiter.web.SpringJUnitWebConfig;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.WebApplicationContext;

/**
 * The {@code desktop} profile serves the web build from the classpath with an
 * SPA fallback, behind the Host check. Database-free slice; the fake web
 * build lives in {@code src/test/resources/desktop-web-test}.
 */
@SpringJUnitWebConfig(DesktopWebSliceConfig.class)
@ActiveProfiles("desktop")
@TestPropertySource(properties =
        "spring.web.resources.static-locations=classpath:/desktop-web-test/")
class DesktopWebServingTest {

    private static final int PORT = 57431;
    private static final String LOOPBACK_HOST = "127.0.0.1:" + PORT;

    private MockMvc mvc;

    @BeforeEach
    void setUp(WebApplicationContext context) {
        DesktopHostFilter hostFilter = context.getBean(DesktopHostFilter.class);
        hostFilter.useServerPort(PORT);
        mvc = MockMvcBuilders.webAppContextSetup(context)
                .addFilters(hostFilter)
                .apply(springSecurity())
                .build();
    }

    private static MockHttpServletRequestBuilder asLoopback(MockHttpServletRequestBuilder request) {
        return request.header("Host", LOOPBACK_HOST);
    }

    // (a) --------------------------------------------------------------

    @Test
    void rootForwardsToIndexHtmlAndIndexIsServedAsHtmlWithoutCache() throws Exception {
        mvc.perform(asLoopback(get("/")))
                .andExpect(status().isOk())
                .andExpect(forwardedUrl("/index.html"));

        mvc.perform(asLoopback(get("/index.html")))
                .andExpect(status().isOk())
                .andExpect(content().contentTypeCompatibleWith(MediaType.TEXT_HTML))
                .andExpect(content().string(org.hamcrest.Matchers.containsString("FAKE-FINORA-INDEX")))
                .andExpect(header().string("Cache-Control", "no-cache"));
    }

    // (b) --------------------------------------------------------------

    @Test
    void spaRoutesGetIndexHtml() throws Exception {
        for (String route : new String[] {"/transactions", "/reports/annual", "/credit-cards/12"}) {
            mvc.perform(asLoopback(get(route)))
                    .andExpect(status().isOk())
                    .andExpect(content().contentTypeCompatibleWith(MediaType.TEXT_HTML))
                    .andExpect(content().string(
                            org.hamcrest.Matchers.containsString("FAKE-FINORA-INDEX")));
        }
    }

    @Test
    void missingFileWithAnExtensionIsA404NotIndexHtml() throws Exception {
        mvc.perform(asLoopback(get("/assets/gone-9f9f9f.js")))
                .andExpect(status().isNotFound());
        mvc.perform(asLoopback(get("/missing.png")))
                .andExpect(status().isNotFound());
    }

    @Test
    void headIsAnsweredLikeGet() throws Exception {
        mvc.perform(asLoopback(head("/transactions")))
                .andExpect(status().isOk());
    }

    // (c) --------------------------------------------------------------

    @Test
    void serviceWorkerFilesAreTheRealFilesNotIndexHtml() throws Exception {
        mvc.perform(asLoopback(get("/sw.js")))
                .andExpect(status().isOk())
                .andExpect(content().string(
                        org.hamcrest.Matchers.containsString("FAKE-SERVICE-WORKER")))
                .andExpect(header().string("Cache-Control", "no-cache"));

        mvc.perform(asLoopback(get("/workbox-abc123.js")))
                .andExpect(status().isOk())
                .andExpect(content().string(org.hamcrest.Matchers.containsString("FAKE-WORKBOX")));

        mvc.perform(asLoopback(get("/manifest.webmanifest")))
                .andExpect(status().isOk())
                .andExpect(content().string(org.hamcrest.Matchers.containsString("FAKE-MANIFEST")));
    }

    @Test
    void hashedAssetsAreCachedForever() throws Exception {
        mvc.perform(asLoopback(get("/assets/app-1a2b3c.js")))
                .andExpect(status().isOk())
                .andExpect(content().string(
                        org.hamcrest.Matchers.containsString("FAKE-HASHED-ASSET")))
                .andExpect(header().string("Cache-Control",
                        org.hamcrest.Matchers.containsString("immutable")));
    }

    // (d) --------------------------------------------------------------

    @Test
    void foreignHostIsRejected() throws Exception {
        MvcResult result = mvc.perform(get("/").header("Host", "evil.example:" + PORT))
                .andExpect(status().is(421))
                .andReturn();
        assertThat(result.getResponse().getContentAsString())
                .isNotBlank()
                .doesNotContain("FAKE-FINORA-INDEX");

        mvc.perform(get("/api/auth/csrf").header("Host", "evil.example:" + PORT))
                .andExpect(status().is(421));
        mvc.perform(get("/sw.js").header("Host", "evil.example"))
                .andExpect(status().is(421));
    }

    @Test
    void rightHostWithTheWrongPortOrNoHostIsRejected() throws Exception {
        mvc.perform(get("/").header("Host", "127.0.0.1:" + (PORT + 1)))
                .andExpect(status().is(421));
        mvc.perform(get("/").header("Host", "127.0.0.1"))
                .andExpect(status().is(421));
        mvc.perform(get("/").header("Host", "127.0.0.1.evil.example:" + PORT))
                .andExpect(status().is(421));
        mvc.perform(get("/"))
                .andExpect(status().is(421));
    }

    @Test
    void loopbackAndLocalhostWithTheRealPortAreAccepted() throws Exception {
        mvc.perform(get("/api/auth/csrf").header("Host", "127.0.0.1:" + PORT))
                .andExpect(status().isNoContent());
        mvc.perform(get("/api/auth/csrf").header("Host", "localhost:" + PORT))
                .andExpect(status().isNoContent());
    }

    @Test
    void everythingIsRejectedUntilThePortIsKnown() throws Exception {
        DesktopHostFilter unconfigured = new DesktopHostFilter(new DesktopProperties(null, null));
        MockHttpServletRequest request = new MockHttpServletRequest("GET", "/");
        request.addHeader("Host", LOOPBACK_HOST);
        MockHttpServletResponse response = new MockHttpServletResponse();
        MockFilterChain chain = new MockFilterChain();

        unconfigured.doFilter(request, response, chain);

        assertThat(response.getStatus()).isEqualTo(421);
        assertThat(chain.getRequest()).isNull();
    }

    // (e) --------------------------------------------------------------

    @Test
    void apiKeepsItsExistingBehaviour() throws Exception {
        mvc.perform(asLoopback(get("/api/auth/csrf")))
                .andExpect(status().isNoContent());

        mvc.perform(asLoopback(get("/api/accounts")))
                .andExpect(status().isUnauthorized())
                .andExpect(content().contentTypeCompatibleWith("application/problem+json"))
                .andExpect(content().string(
                        org.hamcrest.Matchers.containsString("AUTH_UNAUTHENTICATED")));
    }

    @Test
    void unknownApiPathIsNeverIndexHtml() throws Exception {
        // Anonymous: the API chain answers first (401 problem+json).
        mvc.perform(asLoopback(get("/api/nope")))
                .andExpect(status().isUnauthorized())
                .andExpect(content().contentTypeCompatibleWith("application/problem+json"));

        // Authenticated: no handler, no SPA fallback.
        MvcResult result = mvc.perform(asLoopback(get("/api/nope")).with(user("someone")))
                .andExpect(status().isNotFound())
                .andReturn();
        assertThat(result.getResponse().getContentAsString())
                .doesNotContain("FAKE-FINORA-INDEX");
    }

    @Test
    void writesOutsideTheApiStillNeedAuthenticationAndCsrf() throws Exception {
        // Only GET/HEAD static reads are public outside /api.
        mvc.perform(asLoopback(post("/transactions")))
                .andExpect(status().is4xxClientError())
                .andExpect(status().is(org.hamcrest.Matchers.not(200)));
    }
}
