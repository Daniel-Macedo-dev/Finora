package com.finora.api.exchangerate;

import com.finora.api.common.error.BusinessRuleException;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.stereotype.Component;

/**
 * Every {@link ReferenceFileImporter} bean by {@code id}. New formats only add
 * a bean; nothing here changes.
 */
@Component
public class ReferenceFileImporterRegistry {

    /** The format used when a request names none. */
    public static final String DEFAULT_FORMAT = "internal";

    private final Map<String, ReferenceFileImporter> byId = new LinkedHashMap<>();

    public ReferenceFileImporterRegistry(List<ReferenceFileImporter> importers) {
        for (ReferenceFileImporter importer : importers) {
            if (byId.putIfAbsent(importer.id(), importer) != null) {
                throw new IllegalStateException(
                        "Two reference file importers share the id " + importer.id());
            }
        }
    }

    /**
     * @throws BusinessRuleException {@code EXCHANGE_RATE_IMPORT_INVALID} for an
     *     unknown format; the message lists the known ids but never echoes the
     *     requested value
     */
    public ReferenceFileImporter get(String format) {
        ReferenceFileImporter importer = format == null ? null : byId.get(format.trim());
        if (importer == null) {
            throw new BusinessRuleException("EXCHANGE_RATE_IMPORT_INVALID",
                    "Formato de arquivo desconhecido. Formatos aceitos: %s."
                            .formatted(String.join(", ", byId.keySet())));
        }
        return importer;
    }
}
