package com.finora.api.dataexport;

import org.springframework.http.CacheControl;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.mvc.method.annotation.StreamingResponseBody;

/**
 * Owner data export (design P-04): a {@code POST} under the normal CSRF
 * protection, no new password. These two mappings are the one place that
 * fixes the method; switching to another policy starts here.
 *
 * <p>The files are attachments that are never cached. The owner is not a
 * parameter of anything: it comes from the session inside the service.
 */
@RestController
@RequestMapping("/api/exports")
class DataExportController {

    private final DataExportService service;

    DataExportController(DataExportService service) {
        this.service = service;
    }

    @PostMapping("/all.json")
    ResponseEntity<StreamingResponseBody> exportAll() {
        return respond(service.allJson());
    }

    @PostMapping("/{dataset}.csv")
    ResponseEntity<StreamingResponseBody> exportCsv(@PathVariable String dataset) {
        return respond(service.csv(dataset));
    }

    private static ResponseEntity<StreamingResponseBody> respond(DataExportService.Download download) {
        return ResponseEntity.ok()
                .contentType(download.mediaType())
                .cacheControl(CacheControl.noStore())
                .header(HttpHeaders.CONTENT_DISPOSITION,
                        ContentDisposition.attachment().filename(download.filename()).build().toString())
                .body(download.body());
    }
}
