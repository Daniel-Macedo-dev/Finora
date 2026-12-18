package com.finora.api.desktop;

import jakarta.servlet.http.HttpServletRequest;
import java.io.IOException;
import java.time.Duration;
import java.util.Arrays;
import java.util.List;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Profile;
import org.springframework.core.io.Resource;
import org.springframework.http.CacheControl;
import org.springframework.web.servlet.config.annotation.ResourceHandlerRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;
import org.springframework.web.servlet.resource.PathResourceResolver;
import org.springframework.web.servlet.resource.ResourceResolverChain;

/**
 * Serves the web build ({@code apps/web/dist}, copied to
 * {@code classpath:/static} by the {@code desktop-web} Maven profile) from the
 * same origin as the API, with the SPA fallback.
 *
 * <p>Boot's own static mappings are off in {@code application-desktop.yml}
 * ({@code spring.web.resources.add-mappings=false}): this is the only handler.
 * The location is {@code classpath:/static/} unless
 * {@code spring.web.resources.static-locations} says otherwise (tests).
 */
@Configuration(proxyBeanMethods = false)
@Profile("desktop")
class DesktopWebConfig implements WebMvcConfigurer {

    private final String[] locations;

    DesktopWebConfig(@Value("${spring.web.resources.static-locations:classpath:/static/}")
            String[] locations) {
        this.locations = locations;
    }

    @Override
    public void addResourceHandlers(ResourceHandlerRegistry registry) {
        // Vite fingerprints everything under /assets: safe to cache for good.
        // A handler resolves the part of the path after its pattern, so its
        // locations end in "assets/".
        String[] assetLocations = Arrays.stream(locations)
                .map(location -> location.endsWith("/") ? location + "assets/" : location + "/assets/")
                .toArray(String[]::new);
        registry.addResourceHandler("/assets/**")
                .addResourceLocations(assetLocations)
                .setCacheControl(CacheControl.maxAge(Duration.ofDays(365)).cachePublic().immutable());
        // index.html, sw.js, workbox-*.js, manifest, icons: always revalidate.
        registry.addResourceHandler("/**")
                .addResourceLocations(locations)
                .setCacheControl(CacheControl.noCache())
                // No resolver cache: it would grow with every distinct client route.
                .resourceChain(false)
                .addResolver(new SpaFallbackResolver());
    }

    /**
     * An existing file wins. Otherwise a path that looks like a client route
     * (not under {@code /api}, no file extension) gets {@code index.html}.
     * A missing file with an extension stays a 404, so a stale
     * {@code /assets/x-123.js} is never answered with HTML.
     */
    static final class SpaFallbackResolver extends PathResourceResolver {

        @Override
        protected Resource resolveResourceInternal(HttpServletRequest request, String requestPath,
                List<? extends Resource> locations, ResourceResolverChain chain) {
            Resource resource = super.resolveResourceInternal(request, requestPath, locations, chain);
            if (resource != null || !isClientRoute(requestPath)) {
                return resource;
            }
            return super.resolveResourceInternal(request, "index.html", locations, chain);
        }

        static boolean isClientRoute(String requestPath) {
            String path = requestPath.startsWith("/") ? requestPath.substring(1) : requestPath;
            if (path.equals("api") || path.startsWith("api/")) {
                return false;
            }
            String lastSegment = path.substring(path.lastIndexOf('/') + 1);
            return !lastSegment.contains(".");
        }
    }
}
