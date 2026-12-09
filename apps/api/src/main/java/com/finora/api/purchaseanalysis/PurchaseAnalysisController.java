package com.finora.api.purchaseanalysis;

import com.finora.api.purchaseanalysis.PurchaseAnalysisDtos.AnalysisResponse;
import java.time.Clock;
import java.time.LocalDate;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/wishlist/{id}/analysis")
public class PurchaseAnalysisController {

    private final PurchaseAnalysisService service;
    private final Clock clock;

    public PurchaseAnalysisController(PurchaseAnalysisService service, Clock clock) {
        this.service = service;
        this.clock = clock;
    }

    /**
     * "Today" is the business clock's date, the same one every other consumer of
     * quotations uses: a rate dated after it never applies, and the age of a rate
     * is measured against it.
     */
    @GetMapping
    public AnalysisResponse analyze(@PathVariable Long id) {
        return service.analyze(id, LocalDate.now(clock));
    }
}
