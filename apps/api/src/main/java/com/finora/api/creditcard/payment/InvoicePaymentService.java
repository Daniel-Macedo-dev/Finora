package com.finora.api.creditcard.payment;

import com.finora.api.account.Account;
import com.finora.api.account.AccountRepository;
import com.finora.api.common.error.BusinessRuleException;
import com.finora.api.common.error.NotFoundException;
import com.finora.api.common.money.CurrencyCode;
import com.finora.api.common.money.MoneyRules;
import com.finora.api.creditcard.CreditCard;
import com.finora.api.creditcard.CreditCardRepository;
import com.finora.api.creditcard.adjustment.InvoiceAdjustmentRepository;
import com.finora.api.creditcard.installment.CardInstallmentRepository;
import com.finora.api.creditcard.invoice.CardInvoice;
import com.finora.api.creditcard.invoice.CardInvoiceRepository;
import com.finora.api.creditcard.payment.PaymentDtos.PaymentRequest;
import com.finora.api.creditcard.payment.PaymentDtos.PaymentResponse;
import com.finora.api.identity.CurrentUserProvider;
import java.math.BigDecimal;
import java.time.Instant;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Invoice payments: cash settlement of a card statement from one of the
 * user's accounts. A payment reduces the account balance and the invoice's
 * outstanding amount and restores card limit — it is never a new expense,
 * because the installments it settles were already recognized as expenses in
 * their invoice months. History is immutable: wrong payments are reversed,
 * never deleted.
 */
@Service
@Transactional
public class InvoicePaymentService {

    private final InvoicePaymentRepository payments;
    private final CardInvoiceRepository invoices;
    private final CardInstallmentRepository installments;
    private final InvoiceAdjustmentRepository adjustments;
    private final AccountRepository accounts;
    private final CreditCardRepository cards;
    private final CurrentUserProvider currentUser;

    public InvoicePaymentService(InvoicePaymentRepository payments,
                                 CardInvoiceRepository invoices,
                                 CardInstallmentRepository installments,
                                 InvoiceAdjustmentRepository adjustments,
                                 AccountRepository accounts,
                                 CreditCardRepository cards,
                                 CurrentUserProvider currentUser) {
        this.cards = cards;
        this.payments = payments;
        this.invoices = invoices;
        this.installments = installments;
        this.adjustments = adjustments;
        this.accounts = accounts;
        this.currentUser = currentUser;
    }

    /**
     * Registers a full or partial payment. The card is locked, as for every
     * change to what an invoice owes, so a purchase cannot be cancelled or
     * edited from under the payment; the invoice row is locked too, so two
     * concurrent payments cannot both pass the overpayment check.
     */
    public PaymentResponse pay(Long cardId, Long invoiceId, PaymentRequest request) {
        Long userId = currentUser.currentUserId();
        // Card before invoice, as in reverse().
        cards.findByIdAndUserIdForUpdate(cardId, userId)
                .orElseThrow(() -> new NotFoundException("Fatura", invoiceId));
        CardInvoice invoice = invoices.findByIdAndCardIdAndUserIdForUpdate(invoiceId, cardId, userId)
                .orElseThrow(() -> new NotFoundException("Fatura", invoiceId));
        Account account = accounts.findByIdAndUserId(request.accountId(), userId)
                .orElseThrow(() -> new NotFoundException("Conta", request.accountId()));
        if (account.isArchived()) {
            throw new BusinessRuleException("ACCOUNT_ARCHIVED",
                    "Uma conta arquivada não pode pagar faturas.");
        }
        // Settlement currency is checked before anything financial happens: no
        // payment row, no outstanding change, no limit restoration and no
        // balance movement may occur for a mismatched account. Finora has no
        // exchange rates, so a USD invoice simply cannot be paid from a BRL
        // account -- there is no rate at which to debit it.
        CurrencyCode invoiceCurrency = invoice.getCard().getCurrency();
        if (account.getCurrency() != invoiceCurrency) {
            throw new BusinessRuleException("INVOICE_PAYMENT_CURRENCY_MISMATCH",
                    ("Esta fatura é em %s e não pode ser paga por uma conta em %s. "
                            + "Não há conversão de moeda.")
                            .formatted(invoiceCurrency.name(), account.getCurrency().name()));
        }
        MoneyRules.validateScale(request.amount(), invoiceCurrency);
        BigDecimal amount = MoneyRules.normalize(request.amount(), invoiceCurrency);
        BigDecimal outstanding = outstandingOf(invoice);
        if (amount.compareTo(outstanding) > 0) {
            throw new BusinessRuleException("PAYMENT_EXCEEDS_OUTSTANDING",
                    "O pagamento de %s excede o valor em aberto da fatura (%s)."
                            .formatted(MoneyRules.format(amount, invoiceCurrency),
                                    MoneyRules.format(outstanding, invoiceCurrency)));
        }
        InvoicePayment payment = new InvoicePayment(userId, invoice, account, amount, request.paidOn());
        payment.setNotes(request.notes() != null && !request.notes().isBlank()
                ? request.notes().trim()
                : null);
        payments.save(payment);
        return toResponse(payment, outstanding.subtract(amount));
    }

    /**
     * Reverses a completed payment: the record is kept, its financial effects
     * are undone (account balance and invoice outstanding are restored, card
     * limit is consumed again). Reversing twice is rejected explicitly.
     */
    public PaymentResponse reverse(Long cardId, Long invoiceId, Long paymentId) {
        Long userId = currentUser.currentUserId();
        // Card before invoice: a reversal raises the balance an archive checks.
        CreditCard card = cards.findByIdAndUserIdForUpdate(cardId, userId)
                .orElseThrow(() -> new NotFoundException("Fatura", invoiceId));
        // Same lock as pay(): reversal changes the outstanding amount too.
        CardInvoice invoice = invoices.findByIdAndCardIdAndUserIdForUpdate(invoiceId, cardId, userId)
                .orElseThrow(() -> new NotFoundException("Fatura", invoiceId));
        InvoicePayment payment = payments.findByIdAndInvoiceIdAndUserId(paymentId, invoiceId, userId)
                .orElseThrow(() -> new NotFoundException("Pagamento", paymentId));
        if (payment.getStatus() != PaymentStatus.COMPLETED) {
            throw new BusinessRuleException("PAYMENT_ALREADY_REVERSED",
                    "Este pagamento já foi estornado.");
        }
        // An archived card is left out of the due lists: its balance must not rise.
        if (card.isArchived()) {
            throw new BusinessRuleException("CARD_ARCHIVED",
                    "Este cartão está arquivado. Desarquive-o para estornar o pagamento.");
        }
        payment.reverse(Instant.now());
        return toResponse(payment, outstandingOf(invoice));
    }

    private BigDecimal outstandingOf(CardInvoice invoice) {
        Long userId = invoice.getUserId();
        return installments.sumActiveByInvoice(invoice.getId(), userId)
                .add(adjustments.sumActiveNetByInvoice(invoice.getId(), userId))
                .subtract(payments.sumCompletedByInvoice(invoice.getId(), userId));
    }

    private PaymentResponse toResponse(InvoicePayment payment, BigDecimal outstandingAfter) {
        CurrencyCode currency = payment.getInvoice().getCard().getCurrency();
        return new PaymentResponse(
                payment.getId(),
                payment.getInvoice().getId(),
                payment.getAccount().getId(),
                payment.getAccount().getName(),
                MoneyRules.normalize(payment.getAmount(), currency),
                payment.getPaidOn(),
                payment.getStatus(),
                payment.getNotes(),
                payment.getReversedAt(),
                MoneyRules.normalize(outstandingAfter, currency),
                currency.name());
    }
}
