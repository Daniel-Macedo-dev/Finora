package com.finora.api.creditcard.purchase;

import com.finora.api.category.Category;
import com.finora.api.category.CategoryRepository;
import com.finora.api.category.CategoryType;
import com.finora.api.common.error.BusinessRuleException;
import com.finora.api.common.error.NotFoundException;
import com.finora.api.common.money.CurrencyCode;
import com.finora.api.common.money.MoneyRules;
import com.finora.api.common.web.PageResponse;
import com.finora.api.creditcard.CardLimitService;
import com.finora.api.creditcard.CreditCard;
import com.finora.api.creditcard.CreditCardRepository;
import com.finora.api.creditcard.InvoiceCycleCalculator;
import com.finora.api.creditcard.InvoiceCycleCalculator.InvoiceCycle;
import com.finora.api.creditcard.installment.CardInstallment;
import com.finora.api.creditcard.installment.CardInstallmentRepository;
import com.finora.api.creditcard.installment.InstallmentAllocator;
import com.finora.api.creditcard.installment.InstallmentStatus;
import com.finora.api.creditcard.invoice.CardInvoice;
import com.finora.api.creditcard.invoice.InvoiceService;
import com.finora.api.creditcard.payment.InvoicePaymentRepository;
import com.finora.api.creditcard.purchase.PurchaseDtos.PurchaseCategory;
import com.finora.api.creditcard.purchase.PurchaseDtos.PurchaseInstallmentResponse;
import com.finora.api.creditcard.purchase.PurchaseDtos.PurchaseRequest;
import com.finora.api.creditcard.purchase.PurchaseDtos.PurchaseResponse;
import com.finora.api.identity.CurrentUserProvider;
import jakarta.persistence.EntityManager;
import java.math.BigDecimal;
import java.time.LocalDate;
import java.time.YearMonth;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.stream.Collectors;
import org.springframework.data.domain.PageRequest;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Card purchases and their installment schedules. Creation is atomic: the
 * purchase, its N installments and any missing invoice rows are persisted in
 * one transaction, under a pessimistic lock on the card so concurrent
 * purchases cannot both pass the available-limit check.
 */
@Service
@Transactional
public class CardPurchaseService {

    static final int MAX_PAGE_SIZE = 100;
    private static final String CANCEL_ACTION = "cancelar a compra";

    private final CardPurchaseRepository purchases;
    private final CardInstallmentRepository installments;
    private final InvoicePaymentRepository payments;
    private final CreditCardRepository cards;
    private final CategoryRepository categories;
    private final CardLimitService limits;
    private final InvoiceService invoiceService;
    private final CurrentUserProvider currentUser;
    private final EntityManager entityManager;

    public CardPurchaseService(CardPurchaseRepository purchases,
                               CardInstallmentRepository installments,
                               InvoicePaymentRepository payments,
                               CreditCardRepository cards,
                               CategoryRepository categories,
                               CardLimitService limits,
                               InvoiceService invoiceService,
                               CurrentUserProvider currentUser,
                               EntityManager entityManager) {
        this.entityManager = entityManager;
        this.purchases = purchases;
        this.installments = installments;
        this.payments = payments;
        this.cards = cards;
        this.categories = categories;
        this.limits = limits;
        this.invoiceService = invoiceService;
        this.currentUser = currentUser;
    }

    public PurchaseResponse create(Long cardId, PurchaseRequest request) {
        Long userId = currentUser.currentUserId();
        // The write lock serializes every limit-consuming operation on this card.
        CreditCard card = cards.findByIdAndUserIdForUpdate(cardId, userId)
                .orElseThrow(() -> new NotFoundException("Cartão", cardId));
        CardPurchase purchase = buildPurchase(userId, card, request, null);
        generateInstallments(purchase);
        return toResponse(purchase);
    }

    /**
     * Creates a purchase already linked to a wishlist item (idempotency anchor).
     * The caller must hold the card lock context — this method locks the card
     * itself, so it is safe from any entry point.
     */
    public CardPurchase createForWishlistItem(Long userId, Long cardId, PurchaseRequest request,
                                              Long wishlistItemId) {
        CreditCard card = cards.findByIdAndUserIdForUpdate(cardId, userId)
                .orElseThrow(() -> new NotFoundException("Cartão", cardId));
        CardPurchase purchase = buildPurchase(userId, card, request, wishlistItemId);
        generateInstallments(purchase);
        return purchase;
    }

    /**
     * Owner-explicit creation for a recurring occurrence. Same rules as any
     * purchase (card lock, limit check, category, atomic schedule); the
     * commitment link marks the purchase as generated, so it can only be
     * undone through the occurrence reversal flow.
     */
    public CardPurchase createForCommitment(Long userId, Long cardId, PurchaseRequest request,
                                            Long commitmentId) {
        CreditCard card = cards.findByIdAndUserIdForUpdate(cardId, userId)
                .orElseThrow(() -> new NotFoundException("Cartão", cardId));
        CardPurchase purchase = buildPurchase(userId, card, request, null, commitmentId);
        generateInstallments(purchase);
        return purchase;
    }

    /**
     * Owner-explicit creation for a legacy-credit conversion. Same rules as
     * any purchase; the legacy-transaction link marks the purchase as
     * generated, so it can only be undone through the conversion reversal
     * flow, and the partial unique index guarantees at most one ACTIVE
     * generated purchase per converted source. The caller must already hold
     * the card lock — this method acquires it itself, so it is safe from any
     * entry point.
     */
    public CardPurchase createForLegacyConversion(Long userId, Long cardId, PurchaseRequest request,
                                                  Long legacyTransactionId) {
        CreditCard card = cards.findByIdAndUserIdForUpdate(cardId, userId)
                .orElseThrow(() -> new NotFoundException("Cartão", cardId));
        if (card.isArchived()) {
            throw new BusinessRuleException("CARD_ARCHIVED",
                    "Um cartão arquivado não pode receber novas compras.");
        }
        MoneyRules.validateScale(request.totalAmount(), card.getCurrency());
        BigDecimal total = MoneyRules.normalize(request.totalAmount(), card.getCurrency());
        requireAvailableLimit(card, total);
        CardPurchase purchase = new CardPurchase(
                userId,
                card,
                resolveExpenseCategory(userId, request.categoryId()),
                request.description().trim(),
                request.purchaseDate(),
                total,
                request.installmentCount());
        purchase.setMerchant(trimmedOrNull(request.merchant()));
        purchase.setNotes(trimmedOrNull(request.notes()));
        purchase.setLegacyTransactionId(legacyTransactionId);
        purchase = purchases.save(purchase);
        generateInstallments(purchase);
        return purchase;
    }

    @Transactional(readOnly = true)
    public PageResponse<PurchaseResponse> list(Long cardId, int page, int size) {
        Long userId = currentUser.currentUserId();
        cards.findByIdAndUserId(cardId, userId)
                .orElseThrow(() -> new NotFoundException("Cartão", cardId));
        return PageResponse.from(purchases
                .findAllByCardIdAndUserIdOrderByPurchaseDateDescIdDesc(
                        cardId, userId,
                        PageRequest.of(Math.max(page, 0), Math.clamp(size, 1, MAX_PAGE_SIZE)))
                .map(this::toResponse));
    }

    @Transactional(readOnly = true)
    public PurchaseResponse get(Long cardId, Long purchaseId) {
        return toResponse(find(cardId, purchaseId));
    }

    /**
     * Metadata (description, merchant, category, notes) is always editable.
     * Financial fields (amount, date, installment count) may only change on a
     * card that is not archived, while every affected invoice is still open and
     * unpaid and none of them would end below zero — the schedule is then
     * regenerated atomically under the card lock. Otherwise: cancel and
     * re-create the purchase.
     */
    public PurchaseResponse update(Long cardId, Long purchaseId, PurchaseRequest request,
                                   LocalDate today) {
        Long userId = currentUser.currentUserId();
        // Answers 404 for the purchase before the card is looked at.
        find(cardId, purchaseId);
        // Metadata edits lock too: the update writes every column, status included.
        CreditCard card = cards.findByIdAndUserIdForUpdate(cardId, userId).orElseThrow();
        CardPurchase purchase = reload(userId, cardId, purchaseId);
        if (purchase.getStatus() != PurchaseStatus.ACTIVE) {
            throw new BusinessRuleException("PURCHASE_NOT_ACTIVE",
                    "Uma compra cancelada não pode ser alterada.");
        }
        purchase.setDescription(request.description().trim());
        purchase.setMerchant(trimmedOrNull(request.merchant()));
        purchase.setNotes(trimmedOrNull(request.notes()));
        purchase.setCategory(resolveExpenseCategory(userId, request.categoryId()));

        // The amount is read in the card's own currency, exactly as on creation:
        // refuse what the currency cannot express instead of rounding it away.
        CurrencyCode currency = purchase.getCard().getCurrency();
        MoneyRules.validateScale(request.totalAmount(), currency);
        BigDecimal newTotal = MoneyRules.normalize(request.totalAmount(), currency);

        boolean financialChange = purchase.getTotalAmount().compareTo(newTotal) != 0
                || !purchase.getPurchaseDate().equals(request.purchaseDate())
                || purchase.getInstallmentCount() != request.installmentCount();
        if (financialChange) {
            // An archived card is left out of the due lists: its balance must not rise.
            if (card.isArchived()) {
                throw new BusinessRuleException("CARD_ARCHIVED",
                        "Este cartão está arquivado. Desarquive-o para alterar os valores da compra.");
            }
            // The conversion record snapshots the confirmed financial values;
            // changing them here would desync the audit trail. Reverse and
            // convert again instead.
            if (purchase.getLegacyTransactionId() != null) {
                throw new BusinessRuleException("PURCHASE_FROM_CONVERSION",
                        "Os valores desta compra vieram da conversão de um crédito legado. "
                                + "Estorne a conversão e converta novamente com os novos dados.");
            }
            requireUnsettledSchedule(purchase, "alterada");
            if (installments.existsActiveWithClosedInvoice(purchase.getId(), today)) {
                throw new BusinessRuleException("PURCHASE_INVOICE_CLOSED",
                        "Uma fatura desta compra já fechou; os valores não podem ser alterados. "
                                + "Cancele a compra e registre uma nova, ou use um ajuste na fatura.");
            }
            List<CardInstallment> old =
                    installments.findAllByPurchaseIdAndUserIdOrderBySequenceNumberAsc(purchaseId, userId);
            Set<Long> affectedInvoices = invoiceIdsOf(old);
            installments.deleteAll(old);
            installments.flush();
            purchase.setPurchaseDate(request.purchaseDate());
            purchase.setTotalAmount(newTotal);
            purchase.setInstallmentCount(request.installmentCount());
            requireAvailableLimit(card, purchase.getTotalAmount());
            affectedInvoices.addAll(invoiceIdsOf(generateInstallments(purchase)));
            // Judged on the new schedule: value may have left one invoice for another.
            requireNoInvoiceBelowZero(card, affectedInvoices, "alterar os valores da compra");
        }
        return toResponse(purchase);
    }

    /**
     * Cancels an unsettled purchase: the record and its installments remain in
     * history as CANCELLED, stop counting toward invoices and budgets, and the
     * consumed limit is released. Blocked once any affected invoice has a
     * completed payment — money already moved; use adjustments instead — and
     * while a credit needs these charges to keep its invoice from going below
     * zero.
     */
    public PurchaseResponse cancel(Long cardId, Long purchaseId) {
        Long userId = currentUser.currentUserId();
        CardPurchase purchase = find(cardId, purchaseId);
        // Recurring-generated purchases are undone through their occurrence,
        // keeping the recurring ledger and the card history in sync.
        if (purchase.getCommitmentId() != null) {
            throw new BusinessRuleException("PURCHASE_FROM_RECURRING",
                    "Esta compra foi gerada por um recorrente. "
                            + "Estorne a ocorrência na área de Recorrentes.");
        }
        // Conversion-generated purchases are undone through the conversion
        // reversal, which also restores the original legacy transaction.
        if (purchase.getLegacyTransactionId() != null) {
            throw new BusinessRuleException("PURCHASE_FROM_CONVERSION",
                    "Esta compra foi gerada pela conversão de um crédito legado. "
                            + "Estorne a conversão na área de Crédito legado.");
        }
        return cancelGenerated(userId, cardId, purchaseId);
    }

    /** Owner-explicit cancellation core, also used by occurrence reversal. */
    public PurchaseResponse cancelGenerated(Long userId, Long cardId, Long purchaseId) {
        // Lock keeps the released limit consistent with concurrent purchases.
        CreditCard card = cards.findByIdAndUserIdForUpdate(cardId, userId)
                .orElseThrow(() -> new NotFoundException("Cartão", cardId));
        CardPurchase purchase = reload(userId, cardId, purchaseId);
        if (purchase.getStatus() != PurchaseStatus.ACTIVE) {
            throw new BusinessRuleException("PURCHASE_NOT_ACTIVE",
                    "Esta compra já foi cancelada.");
        }
        requireUnsettledSchedule(purchase, "cancelada");
        purchase.setStatus(PurchaseStatus.CANCELLED);
        List<CardInstallment> schedule =
                installments.findAllByPurchaseIdAndUserIdOrderBySequenceNumberAsc(purchaseId, userId);
        schedule.forEach(installment -> installment.setStatus(InstallmentStatus.CANCELLED));
        requireNoInvoiceBelowZero(card, invoiceIdsOf(schedule), CANCEL_ACTION);
        return toResponse(purchase);
    }

    /**
     * What a credit would answer to cancelling this purchase now, for screens
     * that offer the cancellation. Takes no lock: the cancel decides again.
     */
    @Transactional(readOnly = true)
    public Optional<BusinessRuleException> cancelRefusalByCredit(Long userId, Long cardId,
                                                                 Long purchaseId) {
        CreditCard card = cards.findByIdAndUserId(cardId, userId)
                .orElseThrow(() -> new NotFoundException("Cartão", cardId));
        List<CardInstallment> schedule =
                installments.findAllByPurchaseIdAndUserIdOrderBySequenceNumberAsc(purchaseId, userId);
        Map<Long, BigDecimal> leaving = schedule.stream()
                .filter(installment -> installment.getStatus() == InstallmentStatus.ACTIVE)
                .collect(Collectors.toMap(installment -> installment.getInvoice().getId(),
                        CardInstallment::getAmount, BigDecimal::add));
        return refusalIfBelowZero(card, invoiceIdsOf(schedule), leaving, CANCEL_ACTION);
    }

    private CardPurchase buildPurchase(Long userId, CreditCard card, PurchaseRequest request,
                                       Long wishlistItemId) {
        return buildPurchase(userId, card, request, wishlistItemId, null);
    }

    private CardPurchase buildPurchase(Long userId, CreditCard card, PurchaseRequest request,
                                       Long wishlistItemId, Long commitmentId) {
        if (card.isArchived()) {
            throw new BusinessRuleException("CARD_ARCHIVED",
                    "Um cartão arquivado não pode receber novas compras.");
        }
        MoneyRules.validateScale(request.totalAmount(), card.getCurrency());
        BigDecimal total = MoneyRules.normalize(request.totalAmount(), card.getCurrency());
        requireAvailableLimit(card, total);
        CardPurchase purchase = new CardPurchase(
                userId,
                card,
                resolveExpenseCategory(userId, request.categoryId()),
                request.description().trim(),
                request.purchaseDate(),
                total,
                request.installmentCount());
        purchase.setMerchant(trimmedOrNull(request.merchant()));
        purchase.setNotes(trimmedOrNull(request.notes()));
        purchase.setWishlistItemId(wishlistItemId);
        // Both origin links are insert-only columns: set before the save.
        purchase.setCommitmentId(commitmentId);
        return purchases.save(purchase);
    }

    /**
     * Creates the purchase's installments, one per consecutive invoice month
     * starting at the invoice whose closing date covers the purchase date.
     * Amounts come from the deterministic allocator, split in the card
     * currency's own smallest unit.
     */
    private List<CardInstallment> generateInstallments(CardPurchase purchase) {
        CreditCard card = purchase.getCard();
        List<BigDecimal> amounts;
        try {
            amounts = InstallmentAllocator.allocate(
                    purchase.getTotalAmount(), purchase.getInstallmentCount(), card.getCurrency());
        } catch (IllegalArgumentException ex) {
            throw new BusinessRuleException("PURCHASE_INSTALLMENTS_TOO_SMALL",
                    "O valor da compra não permite parcelas de pelo menos %s."
                            .formatted(MoneyRules.format(
                                    smallestUnit(card.getCurrency()), card.getCurrency())));
        }
        InvoiceCycle first = InvoiceCycleCalculator.cycleForPurchase(
                card.getClosingDay(), card.getDueDay(), purchase.getPurchaseDate());
        List<CardInstallment> schedule = new ArrayList<>(amounts.size());
        for (int i = 0; i < amounts.size(); i++) {
            YearMonth month = first.referenceMonth().plusMonths(i);
            InvoiceCycle cycle = i == 0
                    ? first
                    : InvoiceCycleCalculator.cycleFor(card.getClosingDay(), card.getDueDay(), month);
            CardInvoice invoice = invoiceService.ensureInvoice(card, cycle);
            schedule.add(new CardInstallment(
                    purchase.getUserId(), purchase, invoice,
                    i + 1, amounts.size(), amounts.get(i)));
        }
        return installments.saveAll(schedule);
    }

    /** The smallest amount the currency can express: 0.01 for two decimals, 1 for JPY. */
    private static BigDecimal smallestUnit(CurrencyCode currency) {
        return BigDecimal.ONE.movePointLeft(currency.getFractionDigits());
    }

    private void requireAvailableLimit(CreditCard card, BigDecimal amount) {
        BigDecimal available = limits.availableLimit(card);
        if (amount.compareTo(available) > 0) {
            throw new BusinessRuleException("INSUFFICIENT_CARD_LIMIT",
                    "Limite disponível insuficiente: a compra de %s excede o limite livre de %s."
                            .formatted(MoneyRules.format(amount, card.getCurrency()),
                                    MoneyRules.format(available, card.getCurrency())));
        }
    }

    /** Rejects changes to a schedule whose invoices already closed or received payment. */
    private void requireUnsettledSchedule(CardPurchase purchase, String action) {
        if (payments.existsCompletedForPurchaseInvoices(purchase.getId())) {
            throw new BusinessRuleException("PURCHASE_INVOICE_ALREADY_PAID",
                    "Uma fatura desta compra já recebeu pagamento; a compra não pode ser %s. "
                            .formatted(action)
                            + "Utilize um ajuste de crédito na fatura correspondente.");
        }
    }

    private static Set<Long> invoiceIdsOf(List<CardInstallment> schedule) {
        return schedule.stream()
                .map(installment -> installment.getInvoice().getId())
                .collect(Collectors.toSet());
    }

    /**
     * Rejects a change that leaves an invoice owing less than nothing. Runs
     * after the change, and the refusal rolls it back.
     */
    private void requireNoInvoiceBelowZero(CreditCard card, Set<Long> invoiceIds, String action) {
        refusalIfBelowZero(card, invoiceIds, Map.of(), action).ifPresent(refusal -> {
            throw refusal;
        });
    }

    /**
     * The refusal for a change that leaves an invoice owing less than nothing:
     * in the card's sum that surplus would hide what another invoice still
     * owes. {@code leaving} is what the change will still take off each
     * invoice: empty once the change has been applied.
     */
    private Optional<BusinessRuleException> refusalIfBelowZero(CreditCard card,
                                                               Set<Long> invoiceIds,
                                                               Map<Long, BigDecimal> leaving,
                                                               String action) {
        boolean belowZero = invoiceIds.stream().anyMatch(invoiceId -> invoiceService
                .outstandingAmount(invoiceId, card.getUserId())
                .subtract(leaving.getOrDefault(invoiceId, BigDecimal.ZERO))
                .signum() < 0);
        if (!belowZero) {
            return Optional.empty();
        }
        // An archived card refuses the credit reversal: it has to come back first.
        String remedy = card.isArchived()
                ? "Este cartão está arquivado: desarquive-o e estorne esse crédito na fatura "
                : "Estorne esse crédito na fatura ";
        return Optional.of(new BusinessRuleException("PURCHASE_COVERED_BY_CREDIT",
                "Uma fatura desta compra tem um crédito e ficaria negativa. "
                        + remedy + "antes de " + action + "."));
    }

    private Category resolveExpenseCategory(Long userId, Long categoryId) {
        Category category = categories.findByIdAndUserId(categoryId, userId)
                .orElseThrow(() -> new NotFoundException("Categoria", categoryId));
        if (category.getType() != CategoryType.EXPENSE) {
            throw new BusinessRuleException("CATEGORY_NOT_EXPENSE",
                    "Compras no cartão exigem uma categoria de despesa.");
        }
        return category;
    }

    private CardPurchase find(Long cardId, Long purchaseId) {
        return purchases.findByIdAndCardIdAndUserId(purchaseId, cardId, currentUser.currentUserId())
                .orElseThrow(() -> new NotFoundException("Compra", purchaseId));
    }

    /**
     * The purchase as it is now, for use under the card lock: the query alone
     * would keep the values of an instance this transaction already loaded.
     */
    private CardPurchase reload(Long userId, Long cardId, Long purchaseId) {
        CardPurchase purchase = purchases.findByIdAndCardIdAndUserId(purchaseId, cardId, userId)
                .orElseThrow(() -> new NotFoundException("Compra", purchaseId));
        entityManager.refresh(purchase);
        return purchase;
    }

    PurchaseResponse toResponse(CardPurchase purchase) {
        List<PurchaseInstallmentResponse> schedule = installments
                .findAllByPurchaseIdAndUserIdOrderBySequenceNumberAsc(
                        purchase.getId(), purchase.getUserId())
                .stream()
                .map(i -> new PurchaseInstallmentResponse(
                        i.getId(),
                        i.getSequenceNumber(),
                        i.getTotalInstallments(),
                        MoneyRules.normalize(i.getAmount(), purchase.getCard().getCurrency()),
                        i.getInvoice().getId(),
                        i.getInvoice().getReferenceMonth(),
                        i.getInvoice().getDueDate(),
                        i.getStatus()))
                .toList();
        return new PurchaseResponse(
                purchase.getId(),
                purchase.getCard().getId(),
                purchase.getDescription(),
                purchase.getMerchant(),
                new PurchaseCategory(purchase.getCategory().getId(), purchase.getCategory().getName()),
                purchase.getPurchaseDate(),
                MoneyRules.normalize(purchase.getTotalAmount(), purchase.getCard().getCurrency()),
                purchase.getInstallmentCount(),
                purchase.getStatus(),
                purchase.getWishlistItemId(),
                purchase.getCommitmentId(),
                purchase.getNotes(),
                schedule);
    }

    private static String trimmedOrNull(String value) {
        return value != null && !value.isBlank() ? value.trim() : null;
    }
}
