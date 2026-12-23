package com.finora.api.identity;

import java.security.SecureRandom;
import java.util.Optional;
import org.springframework.stereotype.Component;

/**
 * Recovery codes: 20 symbols of the Crockford base32 alphabet (100 bits), shown
 * as four groups of five. The canonical form, without hyphens, is what gets
 * hashed: 20 ASCII bytes, well inside BCrypt's 72.
 */
@Component
public class RecoveryCodes {

    /** No I, L, O or U. */
    private static final String ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
    private static final int LENGTH = 20;
    private static final int GROUP = 5;
    private static final int MAX_INPUT_LENGTH = 64;

    private final SecureRandom random = new SecureRandom();

    /** A new code in its canonical form. */
    String generate() {
        StringBuilder code = new StringBuilder(LENGTH);
        for (int i = 0; i < LENGTH; i++) {
            // nextInt(bound) is uniform, so every symbol is equally likely.
            code.append(ALPHABET.charAt(random.nextInt(ALPHABET.length())));
        }
        return code.toString();
    }

    /** The form shown to the owner: {@code XXXXX-XXXXX-XXXXX-XXXXX}. */
    static String grouped(String canonical) {
        StringBuilder grouped = new StringBuilder(canonical);
        for (int at = LENGTH - GROUP; at > 0; at -= GROUP) {
            grouped.insert(at, '-');
        }
        return grouped.toString();
    }

    /**
     * Reads what was typed: any letter case, hyphens and ASCII blanks ignored,
     * {@code O} read as zero and {@code I}/{@code L} as one. Empty when it
     * cannot be a code.
     */
    static Optional<String> canonical(String typed) {
        if (typed == null || typed.length() > MAX_INPUT_LENGTH) {
            return Optional.empty();
        }
        StringBuilder code = new StringBuilder(LENGTH);
        for (int i = 0; i < typed.length(); i++) {
            char symbol = typed.charAt(i);
            if (symbol == '-' || symbol == ' ' || symbol == '\t'
                    || symbol == '\r' || symbol == '\n') {
                continue;
            }
            // ASCII only: no locale or Unicode case rule can invent a symbol.
            if (symbol >= 'a' && symbol <= 'z') {
                symbol = (char) (symbol - 'a' + 'A');
            }
            if (symbol == 'O') {
                symbol = '0';
            } else if (symbol == 'I' || symbol == 'L') {
                symbol = '1';
            }
            if (ALPHABET.indexOf(symbol) < 0) {
                return Optional.empty();
            }
            code.append(symbol);
        }
        return code.length() == LENGTH ? Optional.of(code.toString()) : Optional.empty();
    }
}
