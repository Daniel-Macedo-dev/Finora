package com.finora.api.desktop;

import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Controller;
import org.springframework.web.bind.annotation.GetMapping;

/**
 * {@code GET /} has no file name for the resource handler to look up, so it is
 * forwarded to {@code /index.html}, which the handler then serves.
 */
@Controller
@Profile("desktop")
class DesktopSpaRootController {

    @GetMapping("/")
    void root(HttpServletRequest request, HttpServletResponse response)
            throws ServletException, IOException {
        request.getRequestDispatcher("/index.html").forward(request, response);
    }
}
