package com.finora.api.report;

import com.finora.api.report.AnnualReportDtos.AnnualReportResponse;
import org.springframework.http.CacheControl;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * The annual report, as JSON for the screen and as CSV for a spreadsheet. Both are
 * plain reads without side effects, so they are {@code GET}s; the owner is never a
 * parameter, it comes from the session inside the service. {@code year} is taken
 * as text so that a missing or malformed value gets the same RFC 9457
 * {@code REPORT_YEAR_INVALID} as an out-of-range one.
 */
@RestController
@RequestMapping("/api/reports")
class AnnualReportController {

    private static final MediaType CSV = MediaType.parseMediaType("text/csv;charset=UTF-8");

    private final AnnualReportService service;

    AnnualReportController(AnnualReportService service) {
        this.service = service;
    }

    @GetMapping("/annual")
    AnnualReportResponse annual(@RequestParam(required = false) String year) {
        return service.annual(year);
    }

    @GetMapping("/annual.csv")
    ResponseEntity<byte[]> annualCsv(@RequestParam(required = false) String year) {
        AnnualReportCsv.File file = service.csv(year);
        return ResponseEntity.ok()
                .contentType(CSV)
                .cacheControl(CacheControl.noStore())
                .header(HttpHeaders.CONTENT_DISPOSITION,
                        ContentDisposition.attachment().filename(file.filename()).build().toString())
                .body(file.content());
    }
}
