# Arquitetura

## Visão geral

Monorepo com dois aplicativos independentes e um PostgreSQL em Docker:

```
apps/api  (Spring Boot 4.1, Java 21)  ←──  apps/web  (React 19 + Vite)
        │ JDBC                                  │ HTTP JSON (/api, cookie de sessão + CSRF)
        ▼
PostgreSQL 16 (docker-compose, porta 5433)
  ├── dados financeiros (por usuário)
  └── SPRING_SESSION (Spring Session JDBC)
```

- O frontend nunca calcula regra financeira: exibe o que a API retorna.
- A API nunca expõe entidades JPA: todo contrato público é DTO (records).
- Erros seguem RFC 9457 (Problem Details) com `code` de regra de negócio e
  `errors[]` de validação de campos.

## Identidade e segurança

O domínio `identity` (`User`, `UserStatus`, `RegistrationService`, `AuthController`,
`ProfileService`, `RecoveryService`, `LegacyClaimService`,
`CredentialsAuthenticationProvider`, `CurrentUserProvider`) integra Spring Security
a partir de uma única costura:
`CurrentUserProvider.currentUserId()` resolve o usuário do `SecurityContext` e
falha fechado quando não há autenticação. Todo domínio financeiro depende dela para
o escopo de posse — nunca de parâmetros ou corpo da requisição.

- **Sessão**: server-side, persistida por Spring Session JDBC (`SPRING_SESSION`,
  esquema gerido pela migração V5), cookie HttpOnly `FINORA_SESSION`.
- **Login**: nome de usuário e senha. **Senhas** e códigos de recuperação: BCrypt
  via `PasswordEncoder`. Sem o código de recuperação ninguém consegue recuperar a
  conta ([identity.md](identity.md)).
- **CSRF**: double-submit (`XSRF-TOKEN` cookie ↔ `X-XSRF-TOKEN` header), habilitado
  para métodos que alteram estado; bootstrap em `GET /api/auth/csrf`.
- **Autorização**: `SecurityConfig` deixa público apenas
  register/login/claim/recover/csrf (além de `/error`); todo o resto de `/api/**`
  exige autenticação e responde 401 Problem Details.
- Detalhes completos em [security.md](security.md).

## Backend

O pacote `wishlist` contém também o histórico manual de preços: controller e
serviço próprios, consultas owner-scoped, agregados PostgreSQL e respostas
limitadas. A fronteira com `purchaseanalysis` é informativa; o motor lê apenas
opções atuais. Ver [wishlist-price-history.md](wishlist-price-history.md).

Pacotes por domínio (não por camada técnica):

```
com.finora.api
├── common/        # error model, ProblemDetail handler, MoneyRules, PageResponse,
│                  # CORS, SecurityConfig, AuditableEntity
├── identity/      # usuários, autenticação, sessão, perfil, claim legado
├── account/       # contas com saldo derivado
├── category/      # categorias de receita/despesa (padrões seeded via Flyway)
├── transaction/   # transações + busca com Specifications + agregações
├── creditcard/    # cartões, ciclo de fatura, parcelas, pagamentos e ajustes
│   ├── purchase/  invoice/  installment/  payment/  adjustment/
├── budget/        # orçamentos mensais (consumo derivado em leitura)
├── commitment/    # definições recorrentes + RecurrenceCalculator determinístico
│   ├── occurrence/  # ledger de ocorrências, materializador idempotente,
│   │                # scheduler de vencidos com catch-up
├── legacyconversion/  # conversão assistida de crédito legado: elegibilidade,
│                      # inventário, preview determinístico, motor atômico,
│                      # estorno auditável e lote independente
├── statementimport/   # upload de extrato CSV/OFX, parser seguro, fingerprints,
│   ├── parser/        # deduplicação, regras de categoria, materialização
│   │   ├── csv/       # e desfazer auditável
│   │   └── ofx/
├── forecast/      # previsão de caixa determinística + eventos de vencimento
├── goal/          # metas de poupança e aportes
├── wishlist/      # itens + opções de compra validadas
├── financialcontext/  # o retrato financeiro do usuário, agrupado por moeda:
│                      # caixa, médias históricas, compromissos e cartões, com
│                      # cobertura em moeda base por dimensão. Único.
├── purchaseanalysis/  # motor determinístico de recomendação de compra
├── dashboard/     # agregação de leitura para a visão geral
├── insight/       # regras determinísticas de insight, nativas e agregadas
└── settings/      # premissas configuráveis (linha singleton app_settings)
```

Cada domínio contém entidade, repositório, DTOs, service e controller. Serviços
conversam entre domínios via services/repositórios públicos (ex.: `BudgetService`
usa `SettingsService`; `PurchaseAnalysisService` e `InsightService` usam **o
mesmo** `FinancialContextService`).

### Dinheiro e datas

- Todo valor monetário é `BigDecimal` com `NUMERIC(14,2)` no banco.
- `MoneyRules` centraliza escala (2), arredondamento (HALF_UP) e formatação por
  moeda; `CurrencyCode` é o catálogo fechado e decide quantas casas decimais têm
  significado. Ver [multi-currency-core.md](multi-currency-core.md)
  para mensagens; **nenhum cálculo financeiro usa ponto flutuante**.
- Datas de negócio são `LocalDate`; meses trafegam como `YearMonth` (`YYYY-MM`).
- Um `Clock` de aplicação (`TimeConfig`) é injetado em toda a lógica recorrente
  e de previsão — testes substituem por relógio fixo; código novo não chama
  `LocalDate.now()` diretamente nesses caminhos.
- Valores derivados (saldo de conta, consumo de orçamento, progresso de meta,
  totais e status de fatura, limite disponível de cartão) são sempre calculados
  na leitura — nunca armazenados — para não divergirem do histórico. A exceção
  deliberada são as **datas de fechamento/vencimento de fatura**, snapshots
  imutáveis gravados na criação (reconfigurar o cartão não reescreve o passado).

### Persistência e migrações

- Flyway desde o início; `ddl-auto=validate` (o Hibernate nunca cria esquema).
- `V1` core (contas, categorias + seeds, transações), `V2` planejamento
  (orçamentos, recorrentes, metas), `V3` compras (settings, wishlist, opções),
  `V4` identidade e posse por usuário, `V5` sessões JDBC, `V6` cartões de
  crédito (cartões, faturas, compras, parcelas, pagamentos, ajustes), `V7`
  compatibilidade de crédito legado em transações, `V8` cartão opcional em
  opções de compra da wishlist, `V9` automação de recorrentes (destinos de
  execução nos commitments, ledger `commitment_occurrences` com identidade
  única e índices únicos parciais nos artefatos, rastreabilidade
  `commitment_id` em transações e compras) — com teste de migração a partir de
  um banco V8 populado, `V10` conversão de crédito legado (flag
  `financially_active`, ledger `legacy_credit_conversions` com índices únicos
  parciais, vínculo `legacy_transaction_id` em compras e horizonte
  `automation_from` em commitments) — com teste de migração a partir de um
  banco V9 populado, `V11` importação de extratos (`statement_import_batches`,
  `statement_import_items`, `category_mapping_rules`, com índices únicos
  parciais contra duplicata exata e dupla materialização) — com teste de
  migração a partir de um banco V10 populado.
- Invariantes críticas duplicadas como constraints: unicidade orçamento
  (mês, categoria), checks de positividade, consistência à vista × parcelado
  (`ck_options_kind_consistency`), enum checks e FKs. Índices apenas nos padrões
  de consulta reais (data/categoria/conta de transações, mês de orçamento).

## Frontend

```
src/
├── lib/           # api.ts (fetch central + ApiError/NetworkError), format.ts
│                  # (Intl pt-BR), month.ts, theme.ts, useDebouncedValue
├── components/    # AppShell, Dialog (nativo), FormField, FormActions, states,
│                  # Money, MonthPicker, ConfirmDialog
└── features/      # uma pasta por domínio: types.ts + api.ts (hooks React Query)
                   # + páginas/formulários; shared/ para categorias/contas
```

- **Estado do servidor** vive no TanStack Query (staleTime 30s; retry apenas para
  falhas de rede/5xx). Mutations invalidam somente as chaves realmente afetadas.
  Quando uma gravação é enviada e a resposta se perde, `lib/api.ts` diz que não
  deu para confirmar (só diz que nada foi salvo se nada saiu), não reenvia, e as
  listas são lidas de novo.
  Uma requisição feita antes de uma alteração pode responder depois dela e
  apagar a invalidação. Por isso `lib/freshAfterChange.ts`, ligado ao
  `QueryClient` em `main.tsx`, invalida a entrada de novo quando essa resposta
  antiga é usada: ela é pedida outra vez na hora, se alguma tela a lê, ou só
  quando for aberta. A requisição antiga não é cancelada, para não rejeitar quem
  a aguarda (como o preparo da cópia offline).
- **Estado local de UI** (formulários, diálogos, filtros) fica em `useState` no
  componente. Não há store global — não houve necessidade real.
- Rotas com `React.lazy` (code-splitting); Recharts só carrega no dashboard.
- **Arranque que falha** (script que não carrega ou erro antes do primeiro
  desenho): o `index.html` mostra um aviso com um botão que só recarrega.
- **Erros de renderização** têm três barreiras (`react-error-boundary`, em
  `components/ErrorBoundaries.tsx`): a da página, dentro do `AppShell`, que
  mantém navegação, sincronização e as outras páginas; a da tela, abaixo dos
  providers, para uma falha do shell ou de uma página fora dele, sem remontar o
  `VaultProvider`; e a última, acima dos providers, que só oferece recarregar.
  As duas primeiras se refazem quando o endereço (caminho ou busca) muda. A
  tela de erro recebe o foco, é anunciada como alerta e não mostra nada da
  mensagem do erro; o `createRoot` (`rootErrorOptions`) também a tira do
  console, onde fica só a pilha de componentes. Falhas de requisição continuam
  tratadas por cada página.
- **Quando a falha vem do dado recebido**, a resposta ruim está em cache como
  sucesso e o conteúdo quebra antes de poder pedir outra. Por isso “Tentar
  novamente” (`components/useDataRetry.ts`) primeiro pede de novo o que está no
  cache do React Query e só então redesenha, mostrando “Tentando…” por até 8 s.
  A tela de erro também pergunta sozinha: na primeira vez que aparece em cada
  visita ao endereço e a cada sinal de que a conexão pode ter voltado (“Tentar
  novamente” do aviso de conexão, o navegador com rede outra vez ou a API
  respondendo de novo). Nesses casos redesenha só se algo voltar diferente:
  assim sair e voltar recupera. Enquanto a API não responde, o
  `ConnectionProvider` (`offline/connection.tsx`) pergunta a cada 3 s, uma
  pergunta por vez. Uma recuperação pode melhorar o cache, nunca piorar: cada
  `queryFn` é chamada uma vez, fora da entrada, e só uma resposta é guardada (na
  sessão, o usuário ou `null` no 401). A falha não muda o que dá para ler, nem
  durante o pedido; a entrada de sessão fica intacta e as demais ficam marcadas
  como antigas. Resposta para entrada já limpa ou atualizada é descartada, e só a
  pergunta mais nova sobre uma entrada pode guardar: se ela falhar, a anterior
  continua descartada e outro “Tentar novamente” pergunta de novo. Uma resposta
  não esconde uma invalidação: se a entrada estava invalidada quando ela chegou,
  é guardada e continua marcada como antiga. Nada é removido do cache; ficam de
  fora entradas sem `queryFn` (restauradas do cofre e ainda não lidas). Depois
  de recuperar, o foco que se perdeu vai para o título da página (ou para o
  `<main>`); durante o pedido o botão usa `aria-disabled` e mantém o foco.
- `lazyPage` (`components/lazyPage.ts`) é o `React.lazy` das rotas: marca a
  falha ao carregar o módulo de uma página, porque o `React.lazy` guarda a
  rejeição e refazer a barreira não a recupera. Ver
  [pwa-offline.md](pwa-offline.md).
- Formatação de moeda/data/percentual é exclusiva de `lib/format.ts` (Intl pt-BR).
- Tema claro/escuro/sistema via `data-theme` + tokens CSS; preferência no
  localStorage (nunca dados financeiros). A única outra preferência permitida ali,
  e a única ligada a uma conta, é a dispensa do aviso de conta sem código de
  recuperação: `finora.recoveryNoticeDismissed.<id da conta>`, sem nome de
  usuário e sem dado financeiro.
- `features/notifications/` concentra sino, painel, histórico, preferências e
  integração foreground com a API nativa; conteúdo financeiro nunca vai para
  `localStorage`.

## Entrega de notificações

O domínio `notification/` persiste artefatos derivados do `DueEventService`.
Sincronização manual e scheduler usam o mesmo serviço transacional por usuário,
com advisory lock e locks de linha. V12 separa preferências da caixa e aplica
unicidade `(user_id, source_key)`. O scheduler de notificações é independente
do processamento automático de recorrentes. Detalhes em
[notifications.md](notifications.md).

## PWA e sessão offline

O build Vite gera manifesto e Service Worker Workbox. Cache Storage guarda somente
o shell/ativos revisionados; `/api/**` é NetworkOnly. `src/offline/` separa conexão,
criptografia, IndexedDB, allowlist de queries e o modo de sessão local. O servidor
continua autoritativo e uma identidade descriptografada nunca vira sessão online.
Detalhes em [pwa-offline.md](pwa-offline.md).

`src/offline/outbox/` acrescenta a fila de mutações: tipos, compactação, ordenação
por dependência, motor de replay, coordenação entre abas e o transporte para
`POST /api/offline-sync/mutations`. No backend, `com.finora.api.offlinesync`
concentra o envelope tipado, o registro explícito de handlers por recurso, a
impressão digital canônica das requisições e os recibos de idempotência; os
handlers delegam as regras financeiras aos serviços de domínio existentes e nunca
as reescrevem. Cada mutação roda na sua própria transação, junto com o seu recibo.
Detalhes em [offline-sync.md](offline-sync.md).

## Dados de demonstração e testes

- A aplicação sobe **vazia** (apenas categorias padrão da migração).
- Backend: Testcontainers cria um PostgreSQL efêmero por execução de teste;
  cada teste roda em transação com rollback.
- E2E: os cenários criam e limpam dados **pela API pública** (`e2e/helpers.ts`)
  — não existe endpoint de reset nem backdoor.
- QA visual: `VISUAL_QA=1 npx playwright test e2e/visual-qa.spec.ts` popula um
  conjunto demo determinístico e captura screenshots em 4 viewports
  (`qa-screenshots/`, ignorado pelo Git). Os estados de sincronização offline
  ficam em quatro grupos por tema, rerodáveis isoladamente; cada quadro confere
  tema, largura, marcador de estado, ausência de esqueleto e ausência de rolagem
  horizontal antes de disparar. Ver [testing.md](testing.md).

## Aplicativo para Windows

`apps/desktop` empacota o Finora como aplicativo para Windows, sem mudar a web nem a
regra de negócio. Três peças: a casca Electron (`apps/desktop/shell`: janela,
supervisor da API e atualizador), a API como app-image do `jpackage`
(`apps/desktop/sidecar`, sem Java instalado) e um PostgreSQL 16 embutido na API
(perfil Spring `desktop`, pacote `com.finora.api.desktop`), com os dados em
`%LOCALAPPDATA%\Finora\pgdata`. O build da web vai dentro do jar da API (perfil Maven
`desktop-web`), então a janela abre `http://127.0.0.1:57431` e API e interface ficam
na mesma origem local. A porta é fixa porque a origem é a chave do cofre
offline e do service worker. Uso, dados e atualizações: [desktop.md](desktop.md).

## CORS e configuração

Origens permitidas vêm de `FINORA_CORS_ALLOWED_ORIGINS` (default: dev do Vite),
sem credenciais e sem wildcard. Configuração sensível apenas por variável de
ambiente; `.env` não é versionado.
