package com.finora.api.exchangerate;

import com.finora.api.common.web.PageResponse;
import com.finora.api.exchangerate.ExchangeRateDtos.ExchangeRateRequest;
import com.finora.api.exchangerate.ExchangeRateDtos.ExchangeRateResponse;
import com.finora.api.exchangerate.ExchangeRateDtos.ExchangeRateUpdateRequest;
import com.finora.api.exchangerate.ExchangeRateDtos.ImportPreviewResponse;
import com.finora.api.exchangerate.ExchangeRateDtos.ImportResultResponse;
import com.finora.api.exchangerate.ExchangeRateDtos.OnDuplicate;
import jakarta.validation.Valid;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.time.LocalDate;
import org.springframework.format.annotation.DateTimeFormat;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RequestPart;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;

/** {@code /api/exchange-rates}: authenticated; the CSRF filter guards the mutations. */
@RestController
@RequestMapping("/api/exchange-rates")
public class ExchangeRateController {

    private final ExchangeRateService service;

    public ExchangeRateController(ExchangeRateService service) {
        this.service = service;
    }

    @GetMapping
    public PageResponse<ExchangeRateResponse> list(
            @RequestParam(required = false) String from,
            @RequestParam(required = false) String to,
            @RequestParam(required = false)
            @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate dateFrom,
            @RequestParam(required = false)
            @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate dateTo,
            @RequestParam(defaultValue = "0") int page,
            @RequestParam(defaultValue = "20") int size) {
        return service.list(from, to, dateFrom, dateTo, page, size);
    }

    @GetMapping("/{id}")
    public ExchangeRateResponse get(@PathVariable Long id) {
        return service.get(id);
    }

    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    public ExchangeRateResponse create(@Valid @RequestBody ExchangeRateRequest request) {
        return service.create(request);
    }

    @PutMapping("/{id}")
    public ExchangeRateResponse update(@PathVariable Long id,
                                       @Valid @RequestBody ExchangeRateUpdateRequest request) {
        return service.update(id, request);
    }

    /** Reads the CSV and reports what an import would do; writes nothing. */
    @PostMapping("/import/preview")
    public ImportPreviewResponse previewImport(
            @RequestPart("file") MultipartFile file,
            @RequestParam(defaultValue = ReferenceFileImporterRegistry.DEFAULT_FORMAT) String format) {
        return service.previewImport(format, bytesOf(file));
    }

    /** Reads the same file the same way and writes it. */
    @PostMapping("/import")
    public ImportResultResponse importFile(
            @RequestPart("file") MultipartFile file,
            @RequestParam(defaultValue = ReferenceFileImporterRegistry.DEFAULT_FORMAT) String format,
            @RequestParam(defaultValue = "SKIP") OnDuplicate onDuplicate) {
        return service.importFile(format, bytesOf(file), onDuplicate);
    }

    private static byte[] bytesOf(MultipartFile file) {
        try {
            return file.getBytes();
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    @DeleteMapping("/{id}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void delete(@PathVariable Long id) {
        service.delete(id);
    }
}
