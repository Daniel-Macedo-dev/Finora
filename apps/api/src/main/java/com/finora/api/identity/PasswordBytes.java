package com.finora.api.identity;

import jakarta.validation.Constraint;
import jakarta.validation.ConstraintValidator;
import jakarta.validation.ConstraintValidatorContext;
import jakarta.validation.Payload;
import java.lang.annotation.ElementType;
import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;
import java.lang.annotation.Target;
import java.nio.charset.StandardCharsets;

/**
 * For a password being set: BCrypt hashes at most 72 bytes of UTF-8 and the
 * encoder refuses more. Never put it on a password that is only checked, or an
 * account whose longer password works today would be locked out.
 *
 * <p>More than {@value #MAX} characters is left to the length rule, so a field
 * gets one message.
 */
@Target(ElementType.FIELD)
@Retention(RetentionPolicy.RUNTIME)
@Constraint(validatedBy = PasswordBytes.Validator.class)
public @interface PasswordBytes {

    int MAX = 72;

    String message() default "A senha é longa demais: letras com acento, emojis e alguns "
            + "símbolos ocupam mais espaço. Use uma senha mais curta.";

    Class<?>[] groups() default {};

    Class<? extends Payload>[] payload() default {};

    class Validator implements ConstraintValidator<PasswordBytes, String> {

        @Override
        public boolean isValid(String password, ConstraintValidatorContext context) {
            return password == null
                    || password.length() > MAX
                    || password.getBytes(StandardCharsets.UTF_8).length <= MAX;
        }
    }
}
