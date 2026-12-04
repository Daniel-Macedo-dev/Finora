package com.finora.api.offlinesync;

import com.finora.api.common.error.BusinessRuleException;
import com.finora.api.common.money.CurrencyCode;
import com.finora.api.offlinesync.OfflineSyncDtos.MutationEnvelope;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * Deterministic SHA-256 over what a mutation actually asks the server to do.
 *
 * <p>The fingerprint is what makes "the same key twice" answerable. Replaying
 * an identical mutation must return the stored result; replaying the same key
 * with different content must be refused. Both decisions reduce to comparing
 * this hash against the one recorded on the receipt.
 *
 * <p>Two properties matter more than the choice of algorithm:
 *
 * <ul>
 *   <li><strong>It is computed over the canonical payload</strong> — the typed,
 *       validated, normalized form each handler produces, not the raw request
 *       body. Trimming a description or rescaling an amount therefore cannot
 *       make a retry look like a different request.</li>
 *   <li><strong>It does not depend on encoding accidents</strong> — object keys
 *       are sorted, numbers are written in a single canonical form, and no Java
 *       {@code hashCode} is involved anywhere.</li>
 * </ul>
 */
final class RequestFingerprint {

    /** Unit separator: cannot occur in validated text, so fields cannot bleed. */
    private static final char SEPARATOR = '';

    /**
     * Payload fields introduced after this fingerprint format was already in
     * production, omitted from the hash when absent.
     *
     * <p>Multi-currency added {@code currency} to payloads that used to be
     * implicitly BRL. A mutation queued by a pre-multi-currency client carries
     * no currency at all, and its receipt was hashed over a shape without the
     * field. Serializing the new record would write {@code "currency":null} and
     * change that hash, so retrying an already-applied mutation whose response
     * was lost would be misread as the same key reused with different content
     * -- and the user would be wrongly told the operation was refused.
     *
     * <p>Omitting only these fields, and only when null, keeps the legacy shape
     * byte-identical while every other nullable field ({@code notes},
     * {@code accountId}, ...) stays inside the hash exactly as before. An
     * explicitly supplied currency is always hashed: an explicit USD request
     * must never collide with an old implicit-BRL one.
     */
    private static final Set<String> OMITTED_WHEN_ABSENT = Set.of("currency");

    private RequestFingerprint() {
    }

    /**
     * Hashes resource type, operation, target, base version and the canonical
     * payload. Any difference in any of them yields a different fingerprint.
     */
    static String of(MutationEnvelope envelope, Object canonicalPayload, ObjectMapper mapper) {
        StringBuilder canonical = new StringBuilder(256);
        canonical.append(envelope.resourceType().name()).append(SEPARATOR)
                .append(envelope.operation().name()).append(SEPARATOR)
                .append(envelope.target().serverId() == null
                        ? "-" : envelope.target().serverId().toString()).append(SEPARATOR)
                .append(envelope.target().clientResourceId() == null
                        ? "-" : envelope.target().clientResourceId().toString()).append(SEPARATOR)
                .append(envelope.baseVersion() == null
                        ? "-" : envelope.baseVersion().toString()).append(SEPARATOR);
        // Same omitted-when-absent rule as the payload's currency: a legacy
        // client sends no baseCurrency, and its receipt was hashed without the
        // segment. An explicit base (even BRL) is always hashed, so it can never
        // collide with an implicit one.
        if (envelope.baseCurrency() != null) {
            canonical.append("baseCurrency=")
                    .append(requireSupportedBaseCurrency(envelope.baseCurrency()).name())
                    .append(SEPARATOR);
        }
        writeCanonical(mapper.valueToTree(canonicalPayload), canonical);
        return sha256Hex(canonical.toString());
    }

    /**
     * Normalizes a client-supplied base currency to its catalogue code.
     *
     * <p>The fingerprint is computed during the service's shape validation, before
     * any transaction opens, so a malformed code is refused here as a permanent
     * rejection: nothing is written and no receipt exists for the key.
     */
    private static CurrencyCode requireSupportedBaseCurrency(String raw) {
        try {
            if (raw.isBlank()) {
                throw new BusinessRuleException("CURRENCY_UNSUPPORTED", "Moeda não informada.");
            }
            return CurrencyCode.parse(raw);
        } catch (BusinessRuleException e) {
            throw new SyncRejectedException("SYNC_BASE_CURRENCY_INVALID",
                    "A moeda base informada na operação não é válida.");
        }
    }

    private static String sha256Hex(String value) {
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            return HexFormat.of().formatHex(digest.digest(value.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException e) {
            // SHA-256 is mandatory on every Java platform.
            throw new IllegalStateException("SHA-256 indisponível", e);
        }
    }

    /**
     * Writes a JSON tree in one canonical textual form: object keys sorted,
     * numbers normalized to a single representation, no insignificant
     * whitespace. Property order in the wire payload is therefore irrelevant.
     */
    private static void writeCanonical(JsonNode node, StringBuilder out) {
        if (node == null || node.isNull() || node.isMissingNode()) {
            out.append("null");
            return;
        }
        if (node.isObject()) {
            Map<String, JsonNode> sorted = new TreeMap<>();
            node.propertyStream()
                    .filter(entry -> !(OMITTED_WHEN_ABSENT.contains(entry.getKey())
                            && isAbsent(entry.getValue())))
                    .forEach(entry -> sorted.put(entry.getKey(), entry.getValue()));
            out.append('{');
            boolean first = true;
            for (Map.Entry<String, JsonNode> entry : sorted.entrySet()) {
                if (!first) {
                    out.append(',');
                }
                first = false;
                writeString(entry.getKey(), out);
                out.append(':');
                writeCanonical(entry.getValue(), out);
            }
            out.append('}');
            return;
        }
        if (node.isArray()) {
            // Arrays are ordered data; their order is part of the request.
            List<JsonNode> elements = new ArrayList<>();
            node.forEach(elements::add);
            out.append('[');
            for (int i = 0; i < elements.size(); i++) {
                if (i > 0) {
                    out.append(',');
                }
                writeCanonical(elements.get(i), out);
            }
            out.append(']');
            return;
        }
        if (node.isNumber()) {
            // 10, 10.0 and 1E+1 are the same monetary value; they must hash alike.
            BigDecimal value = node.decimalValue().stripTrailingZeros();
            out.append(value.scale() <= 0 ? value.toBigInteger().toString() : value.toPlainString());
            return;
        }
        if (node.isBoolean()) {
            out.append(node.booleanValue());
            return;
        }
        writeString(node.stringValue(), out);
    }

    /** A field carrying no value: JSON null or a missing node. */
    private static boolean isAbsent(JsonNode value) {
        return value == null || value.isNull() || value.isMissingNode();
    }

    private static void writeString(String value, StringBuilder out) {
        out.append('"');
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            switch (c) {
                case '"' -> out.append("\\\"");
                case '\\' -> out.append("\\\\");
                default -> {
                    if (c < 0x20) {
                        out.append(String.format("\\u%04x", (int) c));
                    } else {
                        out.append(c);
                    }
                }
            }
        }
        out.append('"');
    }
}
