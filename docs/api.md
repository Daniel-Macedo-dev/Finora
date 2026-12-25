# API

Endpoints principais (JSON, erros em RFC 9457 Problem Details). Em desenvolvimento a
API responde em `http://localhost:8080/api`.

| Recurso | Rotas |
| --- | --- |
| Autenticação | `POST /api/auth/register`, `POST /api/auth/login` (nome de usuário e senha), `POST /api/auth/recover`, `POST /api/auth/claim-legacy`, `POST /api/auth/logout`, `GET /api/auth/me`, `GET /api/auth/csrf` |
| Perfil | `PUT /api/profile`, `POST /api/profile/password`, `POST /api/profile/recovery-code` |
| Contas | `GET/POST /api/accounts`, `GET /api/accounts/overview`, `GET/PUT/DELETE /api/accounts/{id}` |
| Categorias | `GET/POST /api/categories`, `GET/PUT/DELETE /api/categories/{id}` |
| Transações | `GET /api/transactions?month=YYYY-MM&type=&categoryId=&accountId=&search=&page=&size=`, `POST`, `GET/PUT/DELETE /{id}` |
| Importação de extratos | `POST/GET /api/statement-imports`, `GET/PATCH /{id}`, `PUT /{id}/csv-mapping`, `POST /{id}/reparse`, `PATCH /{id}/items/{itemId}`, `POST /{id}/confirm`, `POST /{id}/undo`, `POST /{id}/items/{itemId}/undo` |
| Regras de categoria | `GET/POST /api/category-mapping-rules`, `PUT/DELETE /{id}` |
| Cartões | `GET/POST /api/credit-cards`, `GET/PUT/DELETE /{id}`, `POST /{id}/archive`, `POST /{id}/unarchive` |
| Compras no cartão | `GET/POST /api/credit-cards/{id}/purchases`, `GET/PUT /{purchaseId}`, `POST /{purchaseId}/cancel` |
| Faturas | `GET /api/credit-cards/{id}/invoices`, `GET /{invoiceId}`, `POST /{invoiceId}/payments`, `POST /{invoiceId}/payments/{payId}/reverse`, `POST /{invoiceId}/adjustments[/{adjId}/reverse]` |
| Crédito legado | `GET/POST /api/legacy-conversions`, `GET /eligibility/{transactionId}`, `POST /preview`, `POST /batch`, `GET /{id}`, `POST /{id}/reverse` |
| Orçamentos | `GET /api/budgets?month=YYYY-MM`, `POST`, `GET/PUT/DELETE /{id}` |
| Recorrentes | `GET/POST /api/commitments`, `GET /api/commitments/upcoming?months=`, `GET/PUT/DELETE /{id}`, `POST /{id}/pause`, `/resume`, `/end`, `/legacy-card-mapping` |
| Ocorrências | `GET /api/commitments/{id}/occurrences[/history]`, `POST /{id}/occurrences/{date}/materialize`, `/retry`, `/skip`, `/unskip`, `/reschedule`, `/reverse`, `/link`, `/unlink`, `GET /{id}/occurrences/{date}/link-candidates`, `POST /api/commitments/process-due` |
| Previsão e vencimentos | `GET /api/forecast`, `GET /api/events/due` |
| Metas | `GET/POST /api/goals`, `GET/PUT/DELETE /{id}`, `POST /{id}/contributions` |
| Lista de desejos | `GET/POST /api/wishlist`, `GET/PUT/DELETE /{id}`, `POST /{id}/options`, `PUT/DELETE /{id}/options/{optionId}`, `POST /{id}/purchase` |
| Histórico de preços | Em `/api/wishlist/{id}`: `GET/POST /price-snapshots`, `POST /options/{optionId}/price-snapshots`, `PUT/DELETE /price-snapshots/{snapshotId}`, `GET /price-history-summary`, `GET /price-history-series` |
| Análise | `GET /api/wishlist/{id}/analysis` |
| Dashboard | `GET /api/dashboard?month=YYYY-MM` |
| Insights | `GET /api/insights?month=YYYY-MM` |
| Configurações | `GET/PUT /api/settings` |
| Câmbio | `GET/POST /api/exchange-rates`, `GET/PUT/DELETE /{id}`, `POST /import/preview`, `POST /import`, `GET /api/exchange-rates/convert` |
| Relatório anual | `GET /api/reports/annual`, `GET /api/reports/annual.csv` |
| Exportação | `POST /api/exports/{conjunto}.csv` (seis conjuntos) e `POST /api/exports/all.json` |
| Notificações | `/api/notifications` e `/api/notification-preferences`: ver [notifications.md](notifications.md#api-da-caixa-de-entrada) |
| Sincronização offline | `POST /api/offline-sync/mutations`: ver [offline-sync.md](offline-sync.md#endpoint) |

Todas as rotas de dados exigem autenticação (sessão via cookie + CSRF).

Onde estão os contratos e invariantes:

- [domain-model.md](domain-model.md): modelo de domínio;
- [credit-cards.md](credit-cards.md): cartões, faturas e parcelamento;
- [purchase-analysis.md](purchase-analysis.md): método da análise de compra;
- [security.md](security.md): modelo de segurança e posse dos dados.
