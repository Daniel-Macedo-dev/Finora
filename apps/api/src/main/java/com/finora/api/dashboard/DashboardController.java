package com.finora.api.dashboard;

import com.finora.api.dashboard.DashboardDtos.DashboardResponse;
import java.time.Clock;
import java.time.LocalDate;
import java.time.YearMonth;
import org.springframework.format.annotation.DateTimeFormat;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/dashboard")
public class DashboardController {

    private final DashboardService service;
    private final Clock clock;

    public DashboardController(DashboardService service, Clock clock) {
        this.service = service;
        this.clock = clock;
    }

    @GetMapping
    public DashboardResponse get(
            @RequestParam(required = false) @DateTimeFormat(pattern = "yyyy-MM") YearMonth month) {
        // "Today" is the business clock, the same one every conversion date uses.
        LocalDate today = LocalDate.now(clock);
        return service.build(month != null ? month : YearMonth.from(today), today);
    }
}
