package com.finora.api.insight;

import com.finora.api.insight.InsightDtos.InsightsResponse;
import java.time.Clock;
import java.time.LocalDate;
import java.time.YearMonth;
import org.springframework.format.annotation.DateTimeFormat;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/insights")
public class InsightController {

    private final InsightService service;
    private final Clock clock;

    public InsightController(InsightService service, Clock clock) {
        this.service = service;
        this.clock = clock;
    }

    @GetMapping
    public InsightsResponse get(
            @RequestParam(required = false) @DateTimeFormat(pattern = "yyyy-MM") YearMonth month) {
        // The business clock, not the system one: it is the date every snapshot
        // below is converted on.
        LocalDate today = LocalDate.now(clock);
        return service.generate(month != null ? month : YearMonth.from(today), today);
    }
}
