# Câmbio, conversão em moeda base, relatórios anuais e exportação: design doc

- **Tipo:** design doc
- **Status:** rascunho (v3)
- **Data:** 2026-12-08
- **Base de código:** `main` em `4a2e382` (última migração: `V17__notification_currency_provenance.sql`). As citações `arquivo:linha` do back-end seguem `5f50f64` (nenhum arquivo de `dashboard`, `budget`, `insight`, `purchaseanalysis`, `financialcontext` e `common/money` mudou até `4a2e382`); as de `AppShell.tsx` foram reconferidas em `4a2e382` (`NAV_ITEMS` em `:37-50`, `offlineRouteSupported` em `:171-177`) e as razões do painel estão em `dashboard/DashboardService.java:138-152`.
- **Decisões:** as técnicas estão na seção 7; o que depende do mantenedor (custo, contas ou provedores externos, privacidade de dado que sai do dispositivo, política de cotação antiga) está na seção 8, marcado `[Daniel]`.
- **v2 (2026-12-08):** responde à revisão de outra família (Antigravity gemini-4-neon-high, CHANGES_REQUIRED sobre `76a4d9a`; 5 obrigatórios e 3 recomendados). Muda: contrato JSON e CSV (5.3, 5.5), conversão e arredondamento (5.2, 5.3), contratos de análise de compra, média histórica, resultado do mês e metas (5.2), `Clock` nos consumidores (4), conflito de versão e índice da V18 (5.1, 5.4), exportação (5.5, P-03, P-04), cotação antiga (P-05) e grafo de tarefas com escopos de escrita (9). Decisões novas: D-17 a D-22.
- **v2, R1 (2026-12-08):** RF-07 alinhada aos `status` disjuntos de 5.3 (exemplo próprio de `PARTIAL`); lista do que a exportação deixa de fora refeita a partir das migrações (5.5, P-03, FX-S14); tabela "Docs de domínio" com um dono por arquivo (9); `features/accounts/**` em FX-S5; citações de `AppShell.tsx` e base atualizadas para `b754917`.
- **v3 (2026-12-08):** responde à segunda revisão da outra família (Antigravity sobre a v2 mesclada no PR 40, `651175927d4a`: CHANGES_REQUIRED, 5 obrigatórios, 2 recomendados e 1 menor). Muda: **uma só forma de `converted`**, nulável em `CurrencyTotals`, com a lista de campos convertidos e nativos do painel (4, 5.3, 5.5, 9.1); contrato de `RATE_STALE` na análise de compra e nos orçamentos, com moedas explícitas em `OptionAnalysis` e dono por arquivo (5.2, 5.3, 9); somas do relatório anual (nativas exatas com `LEFT JOIN`, convertidas com regra de deriva documentada, `converted` por moeda em `nativeByCurrency[]`) (5.5); `ConflictException` e conflito de versão só para `ExchangeRate` (4, 5.4); duplicata dentro do CSV de importação e `all.json` em fluxo (5.4, 5.5); cofre offline V3 anterior ao câmbio (5.3, RF-17); validação de `/convert`, redação de proveniência do CSV, nomes `BUY_CASH`/`BUY_INSTALLMENT` e citações; grafo e escopos refeitos, com a matriz fatia → bloqueada por → arquivos (9). Decisões novas: D-23 a D-28.

Convenção de citação: `arquivo:linha` sobre o estado de `5f50f64`, salvo onde indicado no cabeçalho. Caminhos de
Java são relativos a `apps/api/src/main/java/com/finora/api/`.

## 1. Contexto e problema

1. O roadmap reserva a próxima grande etapa a "razão histórico de câmbio,
   conversão determinística e analytics em moeda base", seguida de "relatórios
   anuais e exportação" (`docs/roadmap.md:291-298`). A etapa só começa com o
   núcleo multi-moeda concluído (`docs/multi-currency-core.md:251-252`).
2. Hoje **não existe cotação**: nenhuma conversão, nenhum total consolidado
   entre moedas, nenhuma análise de compra em moeda estrangeira
   (`docs/multi-currency-core.md:221-222`).
3. `CurrencyTotals` agrupa por moeda e só expõe `baseTotal` quando tudo já está
   na moeda base; caso contrário `baseTotal` é nulo e `unconvertedCurrencies`
   lista "exatamente o que uma etapa de câmbio precisaria converter"
   (`common/money/CurrencyTotals.java:40-60`, `docs/multi-currency-core.md:105-112`).
4. Cinco consumidores recusam ou escondem resultado por falta de cotação:
   - Painel: taxa de poupança e variação mensal ficam nulas se um operando não é
     completo em moeda base (`dashboard/DashboardService.java:138-152`).
   - Orçamentos: `INCOMPLETE`, com `remainingAmount` e `percentUsed` nulos
     (`budget/BudgetService.java:259-281`; `docs/multi-currency-core.md:167-187`).
   - Insights: regras agregadas retidas e reportadas em `aggregateCoverage`
     (`insight/InsightService.java:144-152`, `:248`, `:289`, `:375`;
     `docs/multi-currency-core.md:230-233`).
   - Análise de compra: `EXCHANGE_RATE_REQUIRED` no lugar de `BUY_CASH`/`BUY_INSTALLMENT`/`WAIT`
     (`purchaseanalysis/PurchaseAnalysisDtos.java:16-28`;
     `purchaseanalysis/PurchaseAnalysisService.java:148-180`).
   - Previsão: uma corrida independente por moeda, sem consolidação
     (`docs/multi-currency-core.md:147-152`).
5. A moeda base não pode mudar depois que existe dado financeiro
   (`settings/BaseCurrencyGuard.java:64-88`; `docs/multi-currency-core.md:46-53`),
   porque nada é convertido. A cotação não altera essa regra: ela é uma camada
   de leitura sobre valores que continuam gravados na moeda original.
6. O agregado mensal existente agrupa por mês, tipo e moeda
   (`transaction/TransactionRepository.java:68-77`). Não há consulta por dia, que
   a conversão por data exige.
7. Não existe relatório anual nem exportação de dados: as rotas do web
   (`apps/web/src/App.tsx:45-61`) cobrem painel, lançamentos, importação,
   cartões, orçamentos, previsão e demais telas, sem relatório ou exportação.
   O proprietário não consegue tirar os próprios dados do Finora.

Quem sofre: o usuário que recebe ou gasta em mais de uma moeda e hoje lê, no
painel, uma linha por moeda e razões em branco.

## 2. Proposta

- **Solução.** Um razão de cotações por usuário (par de moedas, data, taxa), com
  entrada manual e importação de CSV genérico, sem rede. Um conversor
  determinístico, puro e testável, usado por todos os consumidores. Os totais
  consolidados passam a trazer, **ao lado** dos campos atuais, um bloco
  `converted` com o total em moeda base, as cotações aplicadas e o que faltou. Um
  relatório anual (tela e CSV) e uma exportação dos dados brutos do dono
  (CSV por conjunto e JSON dos mesmos conjuntos mais o razão de cotações; a
  amplitude do JSON é a pergunta P-03). O CSV de exportação não depende de câmbio.
- **Escopo:**
  - Razão de cotações: tabela, API, tela, importação de CSV genérico.
  - Conversor determinístico: regra de data, arredondamento, inversa, cruzada,
    resultado tipado de "cotação ausente".
  - Consolidação em moeda base em: painel, saldos de contas, orçamentos,
    insights e análise de compra.
  - Relatório anual por mês, categoria e moeda, com valores nativos e
    convertidos, tela e CSV.
  - Exportação do dono: transações, contas, categorias, cartões, metas e lista de
    desejos, em CSV e em JSON.
- **Fora do escopo** (de propósito):
  - Qualquer coleta de cotação por rede, scraping ou provedor externo. Ver D-01
    e P-01.
  - Previsão consolidada em moeda base. A previsão continua por moeda
    (D-09).
  - Ganho/perda cambial, spread, taxas, reavaliação de saldo e pagamento de
    fatura entre moedas (`docs/multi-currency-core.md:223-224`).
  - PDF (D-10) e "IA financeira" (`docs/roadmap.md:300-303`).
  - Troca da moeda base com dados existentes. A regra de `BaseCurrencyGuard`
    permanece.
  - Cotação em fila offline: rotas de câmbio e exportação são só online (D-12).
- **Premissas:**
  - O catálogo de moedas continua fechado em 8 códigos
    (`common/money/CurrencyCode.java:24-31`).
  - O armazenamento de valores continua `NUMERIC(14,2)`
    (`docs/multi-currency-core.md:30-35`).
  - A taxa tem 10 casas decimais, a mesma precisão intermediária que o código já
    declara (`common/money/MoneyRules.java:30`).
- **Jornadas principais:**
  1. Em "Câmbio", o usuário informa `USD→BRL`, data `2026-12-05`, taxa
     `5,4321`. O painel de dezembro passa a mostrar o total em BRL, com a nota
     "convertido a 5,4321 de 05/12/2026".
  2. O usuário envia um CSV `date,from,to,rate` com 120 linhas. O Finora mostra
     a pré-visualização (linhas válidas, inválidas e duplicadas) e só grava
     depois da confirmação.
  3. O usuário abre Relatório anual 2026 e vê 12 meses × categorias × moedas.
     Onde falta cotação, a célula diz "sem cotação para USD em 03/2026" em vez de
     um número.
  4. O usuário baixa o relatório em CSV e, em Configurações, baixa seus dados
     (um arquivo JSON com tudo, ou um CSV por conjunto).

## 3. Definição de pronto

Cada critério vale como aceite de pelo menos uma tarefa da seção 9.

- [ ] **FX:RF-01** A API grava uma cotação `(from, to, rate_date, rate)` por
  usuário e recusa com 422 uma taxa `<= 0`, com mais de 10 casas decimais, par
  com moedas iguais, moeda fora do catálogo de 8 códigos e data posterior a hoje
  pelo `Clock`. Prova: `ExchangeRateApiIntegrationTest`, 1 caso por código de erro
  da seção 5.4.
- [ ] **FX:RF-02** O razão guarda no máximo 1 cotação por
  `(user_id, from, to, rate_date)`; uma segunda gravação do mesmo triplo recebe
  `EXCHANGE_RATE_DUPLICATE`. Prova: teste de integração mais `UNIQUE` no banco
  provado em `MigrationFromPopulatedV17Test`.
- [ ] **FX:RF-03** O usuário B recebe 404 em 100% das rotas de cotação que citam
  um id de cotação do usuário A, e a lista de B tem 0 linhas de A. Prova:
  `ExchangeRateOwnershipTest`, seguindo o padrão de
  `docs/security.md:61-107`.
- [ ] **FX:RF-04** O conversor aplica a cotação de maior `rate_date <= D`,
  jamais a de data posterior, e devolve a data usada. Prova:
  `CurrencyConverterTest` com 6 casos (data exata, dia anterior, 3 dias antes,
  só cotação futura, nenhuma cotação, limite no dia de hoje).
- [ ] **FX:RF-05** O conversor arredonda o resultado a `fractionDigits` da moeda
  de destino, `HALF_UP`: `100,00 BRL × 28,3333` dá `2833 JPY` (inteiro de
  ienes) e `10,00 USD × 5,4321` dá `54,32 BRL`. Prova: `CurrencyConverterTest`,
  8 casos numéricos fixos, incluindo destino JPY e origem JPY.
- [ ] **FX:RF-06** Com apenas a cotação inversa gravada, a conversão faz **uma**
  divisão exata `valor / taxa`, arredondada `HALF_UP` uma só vez às casas do
  destino (a taxa de 10 casas é só exibição); com só pernas via moeda base,
  calcula a cruzada com **1** arredondamento final, nas 4 combinações de pernas
  (direta ou inversa em cada uma). Prova: `CurrencyConverterTest`, 8 casos
  (direta, inversa, as 4 cruzadas, direta e inversa empatadas, par sem caminho).
- [ ] **FX:RF-07** Sem cotação aplicável a conversão devolve o resultado tipado
  `RATE_MISSING` com `(from, to, asOf)` e **nunca** devolve o valor original, 1:1
  ou zero. Prova: `CurrencyConverterTest` (o resultado sem cotação é `RateMissing`, que
  não tem campo de valor) e, em cada `*ConvertedApiTest`, 1 caso com 100 USD sem
  cotação e um valor em BRL conhecido: o `status` é `RATE_MISSING` (nenhum grupo
  estrangeiro convertido; o grupo em BRL, a moeda base, não conta como
  convertido), `converted.amount` é **nulo** e nenhum campo `converted` carrega
  o valor nativo nem um subtotal; o BRL segue visível nos totais nativos. Um
  2º caso cobre `PARTIAL`: 100 USD **com** cotação mais 50 EUR **sem** cotação
  (com ou sem grupo em BRL) dá `PARTIAL`, também com `converted.amount` nulo.
  Com todos os grupos resolvidos o `status` é `COMPLETE`. `ConversionResult` é `sealed` e os consumidores o tratam com
  `switch` sem `default`, então o compilador recusa um ramo esquecido.
- [ ] **FX:RF-08** `GET /api/exchange-rates/convert` devolve 200 com
  `availability` `AVAILABLE` ou `RATE_MISSING` e, quando disponível, o valor, a
  taxa e a data aplicada. Prova: `ExchangeRateConvertApiTest`.
- [ ] **FX:RF-09** Cada um dos 9 campos `CurrencyTotals` do painel (lista na seção
  5.3: `accountBalances`, `income`, `expense`, `monthResult`,
  `previousMonthExpense`, `upcomingCommitmentsTotal` e os 3 de `cards`) devolve
  `converted` (um `ConvertedTotal` com `status` `COMPLETE`, `PARTIAL` ou
  `RATE_MISSING`); com status `COMPLETE`, `savingsRate` e
  `expenseVariationPercent` são não nulos quando o denominador é maior que
  zero. Todos os campos que já existem em `CurrencyTotals` continuam com o mesmo
  valor e o mesmo nome; a única diferença no JSON é a chave nova `converted`
  (nula onde não há conversão). Prova: `DashboardConvertedApiTest` e o teste de
  contrato de JSON existente do painel, que só ganha a chave nova.
- [ ] **FX:RF-10** Um orçamento em BRL com gasto em USD e cotação em todos os dias
  de gasto sai de `INCOMPLETE` e passa a ter `remainingAmount` e `percentUsed`
  não nulos; basta 1 dia de gasto sem cotação para voltar a `INCOMPLETE`.
  Prova: `BudgetConvertedApiTest`, 3 casos.
- [ ] **FX:RF-11** A análise de compra de um item em USD com cotação do dia
  retorna `BUY_CASH`, `BUY_INSTALLMENT` ou `WAIT`
  (`PurchaseAnalysisDtos.RecommendationType`, `:41-46`) e o texto cita a taxa e a data;
  sem cotação, continua `EXCHANGE_RATE_REQUIRED`. Prova:
  `PurchaseAnalysisConvertedApiTest`.
- [ ] **FX:RF-12** Os insights agregados que hoje aparecem em
  `aggregateCoverage` passam a rodar quando os operandos têm status `COMPLETE`, e
  continuam retidos, listados em `aggregateCoverage`, quando algum é `PARTIAL`
  ou `RATE_MISSING`. Prova: `InsightConvertedApiTest`, 2 casos.
- [ ] **FX:RF-13** `GET /api/reports/annual?year=YYYY` devolve 12 meses, cada um
  com despesa e receita por categoria e moeda nativa, com um `converted` e um
  `status` **por moeda** dentro de `nativeByCurrency[]` e, por categoria, o
  `converted` que soma essas moedas. As somas nativas das categorias são
  **exatas** (iguais a `totals`); as convertidas seguem a regra de deriva da
  seção 5.5. O ano aceito vai de 2000 ao ano corrente pelo `Clock`; fora disso,
  422 `REPORT_YEAR_INVALID`. Prova: `AnnualReportApiTest`, com um ano de 3 moedas,
  1 cotação faltando, 1 ajuste de cartão sem categoria e o caso numérico da
  deriva (seção 5.5).
- [ ] **FX:RF-14** `GET /api/reports/annual.csv?year=YYYY` devolve o mesmo
  conteúdo em CSV UTF-8, 1 linha por `(mês, categoria, moeda)`, com as colunas da
  seção 5.5; cada linha corresponde 1 a 1 a um item de `nativeByCurrency[]` do
  JSON da RF-13, com o mesmo `converted`. Prova: `AnnualReportCsvTest`,
  comparando com o JSON da RF-13 linha a linha.
- [ ] **FX:RF-15** `POST /api/exports/{dataset}.csv` (com CSRF; ver P-04), para os
  6 conjuntos (`transactions`, `accounts`, `categories`, `credit-cards`, `goals`,
  `wishlist`), e `POST /api/exports/all.json` devolvem só linhas do dono
  autenticado: 0 linhas de outro usuário em um banco com 2 usuários, e `POST`
  sem token CSRF recebe 403. Prova: `DataExportOwnershipTest`, 7 chamadas × 2
  usuários, mais 1 caso sem CSRF.
- [ ] **FX:RF-16** Toda célula de **texto** de CSV cujo primeiro caractere é `=`,
  `+`, `-`, `@`, tab ou CR sai prefixada por `'`, e toda célula **numérica**
  (`BigDecimal` escrito pelo método de número do `CsvWriter`, inclusive negativo
  como `-12.50`) sai sem prefixo, porque ali o `-` é sinal; o CSV de transações de um usuário com 5.000
  lançamentos sai em 1 resposta em fluxo, em lotes de 500, sem carregar a lista
  inteira em memória, e `POST /api/exports/all.json` também sai em fluxo (um
  `JsonGenerator` sobre `StreamingResponseBody`, mesmos lotes de 500 e
  `entityManager.clear()` para `transactions` e `exchangeRates`; seção 5.5).
  Prova: `CsvWriterTest` (6 casos de injeção em texto e 2 de número negativo),
  `TransactionExportStreamingTest` e `AllJsonExportStreamingTest` (5.000
  lançamentos e 1.200 cotações: 10 lotes cheios de lançamentos mais a leitura
  final vazia e 3 lotes de cotações, contados por um espião no leitor de lotes,
  e JSON válido de ponta a ponta).
- [ ] **FX:RF-17** A tela mostra "convertido a <taxa> de <data>" em todo valor
  convertido e nunca mostra um valor convertido sem taxa; um total em
  `RATE_MISSING` mostra a lista de pares e datas sem cotação com um link para
  "Câmbio". O web não calcula regra financeira: só exibe o que a API devolveu.
  `converted` é **opcional** nos tipos do web (`converted?: ConvertedTotal | null`):
  um cofre offline V3 gravado antes do câmbio (`['dashboard', month]` e
  `['budgets', month]`, `offline/queryPersistence.ts:94,106`) não tem a chave, e
  `CurrencyTotal`, `CurrencyStat`, `DashboardPage`, `AccountsPage` e `BudgetsPage`
  caem para a exibição só nativa, sem erro e sem valor convertido inventado.
  Prova: testes Vitest de `CurrencyTotal` e `CurrencyStat` (3 estados com
  `converted` mais 1 com `converted: undefined`), 1 caso com `converted:
  undefined` em cada página citada, mais 1 jornada Playwright por consumidor.
- [ ] **FX:RF-18** Cotação antiga (P-05): com a cotação mais antiga usada há mais de
  `STALE_WARN_DAYS` (7) dias, o `AppliedRate` sai com `stale = true` e a tela
  avisa; há mais de `STALE_WITHHOLD_DAYS` (30) dias, `actionableBlocked = true`,
  os valores convertidos continuam visíveis e o veredito acionável sai com
  status `RATE_STALE` (análise de compra e orçamento) ou retido em
  `aggregateCoverage` (insights). O contrato de resposta está na seção 5.3
  (`AnalysisResponse` com 3ª variante, `BudgetStatus.RATE_STALE`,
  `staleCount`): um orçamento ou um resumo com `RATE_STALE` nunca conta como
  saudável nem como completo (painel, `BudgetSummaryResponse`, selo "Tudo sob
  controle" e `InsightService.budgetAlerts`). Prova: 1 caso por consumidor
  (`*ConvertedApiTest`) com `Clock` fixo, nos limites 7, 8, 30 e 31 dias, mais o
  caso do painel com 1 orçamento `RATE_STALE` sem selo verde.
- [ ] **FX:RF-19** Conflito de versão: `PUT /api/exchange-rates/{id}` com `version`
  desatualizada responde 409 `EXCHANGE_RATE_VERSION_CONFLICT`; uma gravação
  concorrente que levanta `ObjectOptimisticLockingFailureException` de **outra**
  entidade com `@Version` (por exemplo `Budget`) responde 409 `VERSION_CONFLICT`,
  nunca o código do câmbio. Prova: `ExchangeRateApiIntegrationTest` (1 caso) e
  `OptimisticLockMappingTest` (1 caso por código, com `Budget`).
- [ ] **FX:RF-20** Duplicata dentro do mesmo arquivo de importação: a pré-visualização
  e a gravação aplicam a mesma regra (a primeira ocorrência de
  `(from, to, date)` vale; as seguintes viram `DUPLICATE_IN_FILE`, entram nas
  linhas duplicadas e nunca chegam ao banco). Prova:
  `ExchangeRateImportApiTest`, arquivo com 3 linhas do mesmo triplo e taxas
  diferentes: pré-visualização e importação concordam (1 válida, 2 duplicadas) e
  o banco guarda a taxa da primeira, com `onDuplicate=SKIP` e com `OVERWRITE`.

- **Degraus da escada que valem:** lint · typecheck · unitário (JUnit e Vitest) ·
  integração com PostgreSQL real · migração a partir de banco populado ·
  navegador (Playwright, E2E e QA visual) · revisão independente.
- **Evidência exigida no aceite de cada tarefa:** SHA do commit; saída de
  `mvnw verify` (API) e de `lint`, `typecheck`, `test`, `build`, `verify:pwa`
  (web); para fatias com tela, a lista de capturas inspecionadas; para a migração,
  o nome do teste a partir de banco populado.

## 4. Arquitetura

- **Módulos envolvidos:**
  - Novo pacote `exchangerate` (entidade, repositório, serviço, controlador,
    DTOs, conversor, importador de CSV).
  - Novo pacote `report` (relatório anual).
  - Novo pacote `dataexport` (exportação).
  - Consumidores alterados: `dashboard`, `account`, `budget`, `insight`,
    `purchaseanalysis`, `financialcontext`.
  - Web: `apps/web/src/features/exchange-rates`, `reports`, `settings`,
    `components/CurrencyTotal.tsx`, `components/CurrencyStat.tsx`.
- **Já existe e não muda:**
  - `CurrencyCode` e seu catálogo de 8 códigos
    (`common/money/CurrencyCode.java:22-31`).
  - O significado de cada campo atual de `CurrencyTotals`
    (`common/money/CurrencyTotals.java:52-60`). O record ganha **um** componente
    novo e nulável, `ConvertedTotal converted` (seção 5.3): é **aditivo**, um
    cliente antigo ignora a chave nova. O arquivo `CurrencyTotals.java` é escrito
    por FX-S4 (e só por ela).
  - `MoneyRules` (`common/money/MoneyRules.java:30-51`).
  - `BaseCurrencyGuard` e a regra de bloqueio da troca de moeda base
    (`settings/BaseCurrencyGuard.java:64-88`). Cotação não entra na lista de
    dados que bloqueiam a troca: ela não reinterpreta nada.
  - `CurrentUserProvider` como única origem do dono
    (`identity/CurrentUserProvider.java:8-24`), `NotFoundException` para
    recurso alheio (`account/AccountService.java:180`) e o mapeamento
    RFC 9457 de `BusinessRuleException` para 422 com `code`
    (`common/web/GlobalExceptionHandler.java:38-44`).
  - Fila offline e `RequestFingerprint`: nenhuma rota nova entra no registro de
    mutações offline (D-12), então o hash de mutações existentes não muda
    (`docs/multi-currency-core.md:189-208`).
- **A criar:**
  - `V18__exchange_rate_ledger.sql` (seção 5.1).
  - `ExchangeRate` (entidade `AuditableEntity`, `common/persistence/AuditableEntity.java:12-27`),
    `ExchangeRateRepository`, `ExchangeRateService`, `ExchangeRateController`.
  - `CurrencyConverter`: classe pura, sem acesso a banco; recebe um
    `RateBook` (mapa já carregado de `(from,to)` → cotações ordenadas por data)
    e devolve `ConversionResult` (seção 5.3). Isso a torna testável sem Spring e
    sem relógio.
  - `ConvertedTotal`, `AppliedRate` e `MissingRate` (DTOs, seção 5.3), em
    `common/money`, ao lado de `CurrencyTotals`: o pacote `common` não passa a
    depender de `exchangerate`. `RatePolicy` fica em `exchangerate`.
  - `ConflictException(code, message)` em `common/error`, ao lado de
    `BusinessRuleException`, mapeada para 409 RFC 9457 com `code` (FX-S2).
  - `CsvWriter` (RFC 4180, proteção contra injeção de fórmula) em
    `common/csv`.
- **A alterar:**
  - `DashboardService` e `DashboardDtos` (componente `converted`;
    `dashboard/DashboardService.java:127-150`).
  - `AccountService.overview` (saldos convertidos; `account/AccountService.java:73-79`).
  - `BudgetService.toResponse` (`budget/BudgetService.java:255-285`).
  - `InsightService` (`insight/InsightService.java:248`, `:289`, `:375`).
  - `PurchaseAnalysisService.unavailableReasons` e o ramo de disponibilidade
    (`purchaseanalysis/PurchaseAnalysisService.java:144`, `:148-180`).
  - `TransactionRepository`: consultas novas agrupadas por `(data, tipo, moeda)`
    e por `(data, tipo, categoria, moeda)`, com `tipo` `INCOME` e `EXPENSE` (o
    relatório anual precisa dos dois), ao lado das existentes
    (`transaction/TransactionRepository.java:68-77`, `:109-117`).
  - `CardInstallmentRepository` e `InvoiceAdjustmentRepository`: consultas novas
    por `(mês de referência, categoria, moeda do cartão)` sobre uma janela, ao
    lado das de mês único (`:97-108` e `:141-150` na primeira; `:125-140` e
    `:168-179` na segunda). As somas por mês e moeda já existem
    (`:80-91` e `:146-162`) e bastam para painel e orçamentos.
  - `GlobalExceptionHandler` ganha **dois** manipuladores
    (`common/web/GlobalExceptionHandler.java:22-87`, que hoje não trata nenhum):
    `ConflictException` → 409 com o `code` da exceção, e
    `ObjectOptimisticLockingFailureException` → 409 cujo `code` depende da
    entidade: `EXCHANGE_RATE_VERSION_CONFLICT` **só** quando
    `ExchangeRate.class.getName().equals(ex.getPersistentClassName())` e
    `VERSION_CONFLICT` para qualquer outra. Motivo: 12 entidades já usam
    `@Version` (`Budget.java:47-48`, `Transaction.java:122-123`,
    `Goal.java:60-61`, `WishlistItem.java:89-90`, `PurchaseOption.java:78-79` e
    outras sete), e um manipulador global com o código do câmbio rotularia o
    conflito de todas. Hoje esse caso fora do replay offline não tem manipulador
    (`MutationExecutor.java:84` trata só o caminho offline); passa de erro de
    servidor a 409, o que é correção e não regressão. O `PUT` do câmbio confere a
    `version` explicitamente em `ExchangeRateService` e lança
    `ConflictException("EXCHANGE_RATE_VERSION_CONFLICT", …)`. Os demais erros
    novos são `BusinessRuleException`.
  - **`Clock` nos consumidores.** Hoje `DashboardController.java:25`,
    `PurchaseAnalysisController.java:22` e `InsightController.java:25` chamam
    `LocalDate.now()`, `AccountService` e `BudgetService` não injetam `Clock`, e
    `GoalService` chama `LocalDate.now()` em `:45`, `:53`, `:85`, `:103` e `:122`
    (`listForUser`, usado por `InsightService.goalPace`, `InsightService.java:442-444`, e
    pelo painel). Cada fatia que converte injeta o `Clock` de `TimeConfig` no
    consumidor (`DashboardController`, `PurchaseAnalysisController`,
    `InsightController`, `AccountService`, `BudgetService` e **`GoalService`**,
    esta em FX-S8) e passa a data adiante (`LocalDate.now(clock)`); sem isso, os
    testes com `Clock` fixo e o CI em UTC não são determinísticos.
- **Fluxo (conversão de um total de fluxo, por exemplo despesas do mês):**
  1. O serviço do consumidor lê o dono em `CurrentUserProvider` e a moeda base
     em `SettingsService`.
  2. Uma consulta agrupada devolve somas por `(data, moeda)` (limitada a 8
     moedas × dias do período, nunca 1 consulta por lançamento).
  3. O `RateBookLoader` (FX-S4) carrega **uma vez** as cotações do dono com os
     **dois** métodos de `ExchangeRateRepository` que FX-S1 define
     (`findLatestOnOrBefore(userId, date)`: por par, a cotação mais recente com
     `rate_date <= min(data)`; e `findByUserIdAndRateDateBetween(userId, min, max)`: todas as de
     `min(data)` a `max(data)`), para todos os pares de uma vez, inclusive as
     pernas cruzadas pela moeda base. Não há janela de corte por idade: uma
     cotação de 40 dias antes é carregada e sai marcada `stale` (seção 5.2,
     item 3). O índice `(user_id, from, to, rate_date DESC)` atende as duas
     leituras. Nenhum consumidor edita o repositório.
  4. `CurrencyConverter` converte cada grupo `(data, moeda)` na data do grupo,
     com 1 arredondamento por grupo na moeda base (seção 5.2, item 6), e soma os
     grupos arredondados.
  5. O serviço monta `ConvertedTotal`: total, `status`, `appliedRates`
     (deduplicadas por `(from, to, rateDate)`) e `missing`.
- **Fluxo (saldos e limites, fotografias):** mesma sequência, com 1 data só, a
  de hoje pelo `Clock` injetado (`common/config/TimeConfig.java:16-17`), e uma
  moeda zerada não bloqueia nada (`CurrencyTotals.ofSnapshots`,
  `docs/multi-currency-core.md:128-131`).
- **Aspectos transversais:**
  - **Segurança.** Dono sempre de `CurrentUserProvider`; cotação alheia = 404;
    CSRF mantido nos `POST`, `PUT` e `DELETE` (`docs/security.md:36-44`); nenhum
    segredo novo e nenhum provedor externo, o que preserva
    `docs/multi-currency-core.md:216` ("sem provedor externo, sem segredo novo").
  - **Privacidade.** Cotações não são dado pessoal, mas o conjunto de pares
    que o usuário registra revela as moedas que ele usa; ficam no dono. A
    exportação é só do dono, com `Cache-Control: no-store`; nenhum conteúdo
    financeiro vai para log (`docs/multi-currency-core.md:217`). Exportar tira
    dado do servidor para o dispositivo do próprio dono, e o arquivo gerado
    **não é cifrado** no disco do dono: isso entra na tela de exportação como
    aviso (P-02).
  - **Custo.** Zero: sem rede, sem serviço novo.
  - **Observabilidade.** Log só de contagens (`rows=…`, `rejected=…`), nunca de
    valores. O resultado `RATE_MISSING` é dado de produto, não erro, e não gera
    log de nível `WARN`.
  - **Limites.** Importação: 2 MB e 20.000 linhas por arquivo; exportação:
    transações em lotes de 500; consulta de cotações limitada a
    `8 × 7 = 56` pares ordenados possíveis (catálogo fechado).

## 5. Dados e contratos

### 5.1 Tabela e plano de migração

Migração nova `V18__exchange_rate_ledger.sql`. Nenhuma migração existente é
editada (`docs/multi-currency-core.md:60`).

```
exchange_rates
  id             BIGSERIAL PK
  user_id        BIGINT NOT NULL  FK -> users(id)      (como V4, V4__identity_and_ownership.sql:83-86)
  from_currency  VARCHAR(3) NOT NULL  CHECK IN (catálogo de 8 códigos)
  to_currency    VARCHAR(3) NOT NULL  CHECK IN (catálogo de 8 códigos)
  rate_date      DATE NOT NULL
  rate           NUMERIC(20,10) NOT NULL  CHECK (rate > 0)
  source         VARCHAR(16) NOT NULL  CHECK IN ('MANUAL','CSV_IMPORT')
  created_at, updated_at  TIMESTAMPTZ NOT NULL   (AuditableEntity)
  version        BIGINT NOT NULL DEFAULT 0       (otimismo, como Budget.java:47-48)
  CHECK (from_currency <> to_currency)
  UNIQUE INDEX (user_id, from_currency, to_currency, rate_date DESC)
```

- Significado: **1 `from_currency` = `rate` `to_currency`** na `rate_date`.
- O catálogo é repetido em `CHECK`, como em V15 (`V15__multi_currency_core.sql:28-30`,
  `:60-78`).
- Um único índice `UNIQUE` já garante a regra de RF-02 e atende a pergunta "maior `rate_date <= D`" por par; um segundo índice igual dobraria o custo de escrita das importações de até 20.000 linhas.
- `rate_date <= hoje` é regra de serviço (depende do `Clock`), não de `CHECK`:
  um `CHECK` com `CURRENT_DATE` usaria o fuso do banco e divergiria do
  `Clock`, o problema que `AGENTS.md` ("Lógica de datas recebe o `Clock`
  injetado") manda evitar.
- **Compatibilidade.** A migração só **cria** uma tabela vazia: nenhuma linha
  existente é lida ou alterada. Mesmo assim, o teste
  `MigrationFromPopulatedV17Test` parte de um banco populado em V17 (padrão de
  `MigrationFromPopulatedV14Test` e `MigrationFromPopulatedV16Test`) e prova que
  cada valor numérico de contas, lançamentos, orçamentos, cartões e metas é
  idêntico depois da V18, que a tabela nova nasce com 0 linhas, que o
  `UNIQUE` recusa a segunda cotação do mesmo triplo e que o banco recusa
  `rate = 0`, `rate < 0`, `from = to`, moeda fora do catálogo, `source` inválido e
  `user_id` inexistente (`CHECK` e chave estrangeira).
- Nenhuma tabela de importação própria: o lote do CSV é efêmero (pré-visualização
  em memória, sem arquivo bruto no disco), diferente de extratos
  (`docs/security.md:80-88`), porque o CSV de cotações é pequeno (2 MB) e é
  gravado ou descartado no mesmo pedido de confirmação (D-04).

### 5.2 Regras do conversor (Q2)

1. **Qual taxa vale para qual data.** Para converter na data `D`, vale a cotação
   de **maior `rate_date <= D`** do par. Cotação com `rate_date > D` nunca é
   usada, mesmo que seja a única. A data de aplicação e a idade em dias
   (`D - rate_date`) acompanham o resultado.
2. **Dia útil.** O razão não conhece feriados: "dia útil anterior mais próximo"
   é consequência de a cotação existir só nos dias em que o usuário (ou o
   arquivo) a informou. Fim de semana e feriado caem na cotação anterior pela
   regra 1, sem calendário de feriados.
3. **Cotação antiga (P-05).** A conversão sempre usa a cotação de maior
   `rate_date <= D`. Duas constantes nomeadas de serviço, em
   `exchangerate/RatePolicy.java`, regem a idade (`D - rate_date`; em cruzada,
   a da perna mais antiga): `STALE_WARN_DAYS = 7` e `STALE_WITHHOLD_DAYS = 30`.
   Idade `> 7`: `stale = true` e a tela mostra "cotação de <data>, <N> dias
   antes". Idade `> 30`: `actionableBlocked = true`; o valor convertido continua
   visível, mas o veredito acionável (`BUY_CASH`/`BUY_INSTALLMENT`/`WAIT`,
   `HEALTHY`, `WARNING` e `EXCEEDED` de orçamento, insight agregado) é retido
   com status `RATE_STALE` (contrato de resposta na seção 5.3). Os dois valores são o
   padrão recomendado e dependem de P-05: a resposta de Daniel muda só as
   constantes. Nenhum corte esconde um valor; só o veredito é retido.
4. **Qual data cada tipo de valor usa.**
   - **Fluxo de lançamento** (receita e despesa de conta): a data do próprio
     lançamento (`occurredOn`).
   - **Despesa de cartão** (parcela reconhecida e ajuste de fatura): não tem
     data de lançamento; o sistema a soma por mês de referência da fatura
     (`creditcard/installment/CardInstallmentRepository.java:80-91`,
     `creditcard/adjustment/InvoiceAdjustmentRepository.java:146-162`; usada em
     `dashboard/DashboardService.java:275-283` e `budget/BudgetService.java:214-223`).
     A data de conversão é **`min(último dia do mês de referência, hoje)`**,
     uma vez por grupo `(mês de referência, moeda do cartão)`. Motivo: o mês de
     referência é a unidade que o sistema já usa para essa despesa; o fim do mês
     aproxima o fechamento da fatura; o teto em hoje impede cotação futura (mês
     de referência futuro usa a cotação mais recente até hoje, com `stale`
     quando antiga). Rejeitadas: data da compra (parcelas de meses atrás
     seriam cotadas em datas que a fatura não mostra), vencimento (futuro para
     fatura aberta) e dia 1 (ignora o movimento do mês).
   - **Projeção** (`monthlyCommitments` e `nextMonthInstallments` em
     `financialcontext/FinancialContextService.java:101-104`, usados pela
     análise de compra e pelos insights): sem data de lançamento; converte em
     **hoje** pelo `Clock`, pois não existe cotação futura.
   - **Fotografia** (saldo de conta, limite, dívida de cartão): hoje, pelo
     `Clock`.
   - **Item de lista e análise de compra:** hoje.
   - **Mês corrente em andamento:** os fluxos usam a data de cada lançamento e
     a de cartão usa hoje (o teto acima); o resto, hoje.
   - **Média histórica de 3 meses** (`HistoricalAverage`: `averageIncome`,
     `averageExpenses`, `averageSurplus`, `financialcontext/FinancialContextService.java:98-100`,
     `:154-276`, hoje com SQL mensal e divisores por moeda): converte-se por dia
     e moeda, cada grupo na sua data, soma-se o período inteiro na moeda base e
     divide-se por **um único divisor**, o número de meses ativos da janela (mês
     com qualquer movimento em qualquer moeda), arredondando `HALF_UP` uma vez ao
     final. `averageSurplus` é a média de receita menos a média de despesa
     convertidas. Falta de cotação em qualquer grupo torna a média indisponível,
     como `baseAverage` nulo hoje.
   - **Resultado do mês** (`Dashboard.monthResult`, `dashboard/DashboardService.java:132`):
     `converted.result = converted.income − converted.expense`, a diferença dos
     dois totais já arredondados, e o `status` vem de `ConvertedTotal.of` (a união do que se sabe e do que falta nos
      dois lados), não do "pior dos dois"; ver `docs/converted-totals.md`, regra 5.
      Não se converte
     o líquido por grupo: uma receita e uma despesa no mesmo dia e moeda poderiam
     divergir em 1 unidade da menor casa. O relatório anual usa a mesma regra.
   - **Meta em moeda estrangeira** (`InsightService.goalPace`,
     `insight/InsightService.java:442-470`, hoje retida quando a moeda da meta
     difere da base): a contribuição mensal sugerida da meta é convertida para a
     base em **hoje** pelo `Clock` e comparada com o `averageSurplus` convertido;
     sem cotação, meta retida e listada em `aggregateCoverage`.
   - **Lista de desejos acessível** (`InsightService.affordableWishlist`,
     `insight/InsightService.java:493-536`, regra `WISHLIST_AFFORDABLE`, hoje
     retida quando o caixa não é `baseComplete` ou o item não está na moeda
     base): o caixa disponível entra por `availableCash.converted` (hoje pelo
     `Clock`) e só vale com status `COMPLETE`; senão a regra é retida e listada
     em `aggregateCoverage` com as moedas de `converted.missing`. O custo à
     vista mais barato do item em moeda estrangeira é convertido para a base em
     **hoje**, com 1 arredondamento (5.2, item 6), e comparado com
     `caixa − reserva mínima`. Sem cotação (`RATE_MISSING`) ou com a cotação
     `actionableBlocked` (> 30 dias), o item é retido e listado em
     `aggregateCoverage` (motivo `RATE_STALE` no segundo caso), sem insight
     positivo; com a cotação só `stale` (8 a 30 dias), o insight sai e o texto
     cita a taxa e a data.
5. **Direção.** Direta (`from→to`) e inversa (`to→from`) são avaliadas
   **juntas**, ambas pela regra 1: vale a de maior `rate_date`, e em empate a
   direta. A **cruzada** pela moeda base do usuário (`from→base` e `base→to`,
   cada perna resolvida pela regra 1 e, dentro dela, por direta ou inversa) só
   roda quando nem direta nem inversa existem: o par que o usuário registrou
   manda, mesmo que mais antigo que uma cruzada. A data de aplicação da cruzada
   é a **mais antiga** das duas pernas. Não há cruzada por moeda que não seja a
   base: um grafo de moedas arbitrário daria caminhos diferentes para o mesmo
   par.
6. **Arredondamento: uma divisão, um arredondamento.** Cada perna é uma
   fração exata: direta = `taxa/1`, inversa = `1/taxa`. O resultado é
   `valor × n₁ × n₂ / (d₁ × d₂)` (para direta e inversa, só uma perna), com o
   produto exato em `BigDecimal` e **uma** `divide(denominador, fractionDigits,
   HALF_UP)` com as casas da moeda de destino (JPY, 0; as demais, 2). Nada é
   arredondado antes (nem a taxa, nem o valor intermediário da cruzada) e
   `MoneyRules.normalize` não é reaplicado depois: reaplicá-lo devolveria
   `2833.00` para JPY (`common/money/MoneyRules.java:49-51`, escala de
   armazenamento 2). Pelo mesmo motivo, FX-S7 troca as chamadas de `normalize`
   **de 1 argumento** de `PurchaseAnalysisService` (`MoneyRules.normalize(x)`
   em `:250`, `:260`, `:266`, `:331`, `:393`, `:402` e a referência
   `MoneyRules::normalize` em `:481`), que forçam escala 2, pela forma de 2
   argumentos `normalize(valor, moeda)` com a moeda do valor (item ou base,
   seção 5.3); um item em JPY deixa de sair com `.00`. `AppliedRate.rate` (10 casas, `MoneyRules.RATE_SCALE`) é só
   exibição e nunca entra em outra conta.
7. **Mesma moeda.** `from == to` devolve o próprio valor, sem taxa, e
   `appliedRates` fica vazio.
8. **Soma de fluxos.** Converte-se **cada grupo `(data, moeda)`**, arredonda-se
   o grupo e soma-se. Não se converte lançamento a lançamento (custo) nem a soma
   do mês numa taxa única (erro). A diferença para a soma lançamento a lançamento é
   de no máximo `0,5 × (nº de grupos)` unidades da menor casa, e é documentada em
   `docs/exchange-rate-conversion.md` (escrito por FX-S4; seção 9, "Docs de domínio").
9. **Ausência.** Sem cotação aplicável o resultado é `RATE_MISSING`; ver 5.3.
   Nunca 1:1, nunca a moeda base assumida, nunca zero.

### 5.3 Tipos compartilhados (Java e JSON)

```
ConversionResult (sealed)
  Converted(amount: BigDecimal, currency: CurrencyCode, rate: AppliedRate)
  RateMissing(from: CurrencyCode, to: CurrencyCode, asOf: LocalDate)

AppliedRate
  from, to: CurrencyCode
  direction: DIRECT | INVERSE | CROSS
  rate: BigDecimal            // taxa efetiva, 10 casas, só exibição (JSON: string decimal)
  rateDate: LocalDate         // data da cotação usada (a mais antiga, se cruzada)
  ageDays: int                // asOf - rateDate
  stale: boolean              // ageDays > STALE_WARN_DAYS (7)
  actionableBlocked: boolean  // ageDays > STALE_WITHHOLD_DAYS (30)
  source: MANUAL | CSV_IMPORT | MIXED

ConvertedTotal                // o único tipo de "converted", em common/money
  currency: CurrencyCode      // sempre a moeda base
  amount: BigDecimal | null   // total convertido; null sempre que status != COMPLETE
  status: COMPLETE | PARTIAL | RATE_MISSING
  appliedRates: AppliedRate[] // ordenadas por (from, rateDate)
  missing: MissingRate[]      // {from, to, fromDate, toDate}, vazio se COMPLETE

CurrencyTotals                // common/money/CurrencyTotals.java (FX-S4)
  ... campos atuais, inalterados ...
  converted: ConvertedTotal | null   // novo, último componente; null = "não convertido"
```

- **Uma só forma, em todo lugar (D-23).** O `converted` é **sempre** um
  `ConvertedTotal` e **sempre** mora no `CurrencyTotals` do campo que ele
  converte; não há campo irmão (`incomeConverted`) nem objeto paralelo.
  - `CurrencyTotals.java` entra no escopo de escrita de FX-S4. As fábricas
    existentes (`of`, `ofSnapshots`, `single`, `empty`, `build`;
    `CurrencyTotals.java:83-112` e o construtor em `:154`) passam
    `converted = null`; um construtor de 8 argumentos delegando com `null`
    mantém compilando todo chamador e teste que usa o construtor canônico atual.
    Um método `withConverted(ConvertedTotal)` devolve a cópia preenchida, usado
    por FX-S5, S6 e S8; nenhuma fatia constrói o record à mão.
  - O `AnnualReportResponse` usa a mesma forma (seção 5.5): `totals.income`,
    `totals.expense` e `totals.monthResult` são `CurrencyTotals` com `converted`.
  - No web, `CurrencyTotal` e `CurrencyStat` continuam recebendo só
    `totals: CurrencyTotals`; o `converted` vem dentro dele (nenhuma prop nova),
    e o tipo é opcional (`converted?: ConvertedTotal | null`), o que cobre o cofre
    offline V3 anterior ao câmbio (RF-17).
- **Quais campos são convertidos e quais ficam só nativos.** `DashboardResponse`
  (`DashboardDtos.java:165-191`) tem 6 campos `CurrencyTotals` diretos e `cards`
  (`CardsOverview`, `:107-115`) tem mais 3:

  | Campo | Convertido? | Data de conversão |
  | --- | --- | --- |
  | `accountBalances` | sim | hoje (fotografia) |
  | `income`, `expense` | sim | data de cada lançamento; cartão em `min(fim do mês, hoje)` |
  | `monthResult` | sim: `income.converted − expense.converted` | idem (5.2, item 4) |
  | `previousMonthExpense` | sim | idem, no mês anterior |
  | `upcomingCommitmentsTotal` | sim | hoje (projeção) |
  | `cards.outstanding`, `cards.availableLimit` | sim | hoje (fotografia) |
  | `cards.monthCardExpense` | sim | `min(fim do mês de referência, hoje)` |
  | `topCategories` (`CategoryShare`, por moeda), `trend` (série por moeda), `upcomingCommitments`, `goals`, `recentTransactions`, `futureCash`, `budgets` (`BudgetOverview` já escalar na base) | **não**: ficam só nativos | n/a |

  `accounts` devolve `totals` e `archivedTotals` (`AccountDtos.java:73-74`), os
  dois convertidos; `BudgetResponse.consumedTotals` e
  `BudgetSummaryResponse.consumedTotals` carregam o `converted` do consumo
  (FX-S6). Fora dessa lista nenhum DTO ganha `converted`.

- Os `status` são **disjuntos** e sempre determinísticos:
  - `COMPLETE`: todos os grupos resolvidos (convertidos ou já na moeda base).
  - `PARTIAL`: pelo menos 1 grupo estrangeiro convertido e pelo menos 1 sem
    cotação.
  - `RATE_MISSING`: nenhum grupo estrangeiro convertido e pelo menos 1 sem
    cotação.
- `converted.amount` é **nulo** sempre que o `status` não é `COMPLETE`: um
  subconjunto convertido nunca se apresenta como total (o risco de omissão
  silenciosa que `CurrencyTotals` evita). Consumidores que dependem de total
  (razões, `percentUsed`, regras de insight) tratam `PARTIAL` e `RATE_MISSING`
  como indisponível, como hoje tratam `baseComplete = false`; é o desenho do
  `INCOMPLETE` do orçamento (`docs/multi-currency-core.md:172-183`). O CSV
  anual segue a mesma regra (`converted_amount` vazio).
- Compatibilidade de `CurrencyTotals`: **nenhum campo muda de significado**.
  `baseComplete` continua dizendo "tudo já estava em moeda base"; o consumidor
  novo lê `converted.status`. Os testes existentes de contrato dos DTOs
  permanecem verdes: a única diferença no JSON é a chave nova `converted`
  (`null` onde nada foi convertido); se algum teste comparar o JSON inteiro em
  vez de campos, FX-S4 o ajusta para a chave nova e registra isso no PR (RF-09).
- **Contrato de `RATE_STALE` na análise de compra** (FX-S7;
  `purchaseanalysis/PurchaseAnalysisDtos.java:26-29`, `:152-174`):
  - `AnalysisAvailability` ganha a 3ª variante `RATE_STALE`, ao lado de
    `AVAILABLE` e `EXCHANGE_RATE_REQUIRED`.
  - `AnalysisResponse` ganha `appliedRates: List<AppliedRate>` (RF-17; vazio
    quando item e base têm a mesma moeda e em `EXCHANGE_RATE_REQUIRED`). O
    construtor canônico passa a validar **três** formas: `EXCHANGE_RATE_REQUIRED`
    como hoje (sem `assumptions`, `options`, `recommendation` nem `appliedRates`);
    `AVAILABLE` (`assumptions` e `recommendation` não nulos, sem
    `unavailableReasons`); `RATE_STALE` (`assumptions` e `options` não nulos,
    `appliedRates` com pelo menos uma taxa `actionableBlocked`, `recommendation
    = null` e exatamente 1 `unavailableReasons` de código `RATE_STALE`). Fábrica
    nova `rateStale(...)`.
  - **Moeda de cada valor de `OptionAnalysis`** (`PurchaseAnalysisDtos.java:66-84`):
    `OptionAnalysis` ganha `currency` (a moeda do item). `nominalCost`,
    `presentValue`, `upfrontCost` e `monthlyBurden` ficam **na moeda do item**;
    `cashAfterPurchase` fica **na moeda base** e o `OptionAnalysis` ganha
    `nominalCostBase` e `upfrontCostBase` (o custo convertido que alimenta
    `cashAfterPurchase`; iguais aos nativos quando item e base coincidem).
    `AnalysisPanel.tsx:94` formata cada valor com a moeda do campo (nativos com
    `option.currency`, `cashAfterPurchase` e `*Base` com `baseCurrency`), nunca
    uma moeda única. `CardAnalysis` segue na moeda do cartão (D-20).
  - Um `RATE_STALE` mostra todas as `options` e as suposições (valores
    visíveis, RF-18) e nenhum `BUY_*` nem `WAIT`; a tela troca o veredito por
    "cotação de <data>, <N> dias: atualize o câmbio para ver a recomendação".
- **Contrato de `RATE_STALE` em orçamentos** (FX-S6): `BudgetStatus` ganha
  `RATE_STALE` (`BudgetDtos.java:26-31`). `BudgetResponse` com `RATE_STALE` traz
  `consumedAmount`, `remainingAmount` e `percentUsed` **preenchidos** (valores
  visíveis) e `status = RATE_STALE`, sem `HEALTHY`, `WARNING` ou `EXCEEDED`.
  `BudgetSummaryResponse` (`:90-102`) e `DashboardDtos.BudgetOverview`
  (`DashboardDtos.java:46-54`) ganham `staleCount`; `complete` em
  `BudgetService` (`BudgetService.java:112-127`) passa a ser
  `incompleteCount == 0 && staleCount == 0`, e `exceededCount`/`warningCount`
  não contam os orçamentos `RATE_STALE`. `DashboardPage.tsx:187-194` só mostra o
  selo "Tudo sob controle" com `staleCount === 0` além das três contagens que
  já confere, e mostra o selo "cotação antiga" quando `staleCount > 0`.
  `InsightService.budgetAlerts` (`InsightService.java:336-366`) trata
  `RATE_STALE` como `INCOMPLETE` (retém `BUDGET_STATUS` em `aggregateCoverage` e
  não emite alerta). Donos por arquivo: seção 9.
- **JSON.** Valores monetários continuam **número JSON**, como nos DTOs de hoje
  (`DashboardApiIntegrationTest.java:51-58` afirma `5000.00` como número;
  `apps/web/src/lib/money.ts:146-162` tipa os valores como `number`); o Jackson
  não está configurado para escrever `BigDecimal` como string. Só `rate`
  (`NUMERIC(20,10)`) é **string decimal** (`@JsonFormat(shape = STRING)`), porque
  um `number` de JavaScript perderia precisão em 10 casas. Datas ISO-8601.
  `ConvertedTotal` e `AppliedRate` entram nos tipos de `lib/money.ts` (FX-S5).
- **CSV.** A célula de dinheiro é formatada com `currency.getFractionDigits()`
  da própria moeda da linha (JPY com 0 casas, as demais com 2), e **nunca** com
  `MoneyRules.normalize(..).toPlainString()`, que devolveria `2833.00` para JPY e
  violaria o "inteiro de ienes" de RF-05. Vale para o CSV anual e para as
  exportações.

### 5.4 API de cotações e erros (RFC 9457)

Todas as rotas sob `/api/exchange-rates`, autenticadas; mutações exigem CSRF.

| Rota | Efeito |
| --- | --- |
| `GET /api/exchange-rates?from&to&dateFrom&dateTo&page&size` | lista paginada do dono, mais recente primeiro (`common/web/PageResponse.java`) |
| `POST /api/exchange-rates` | cria `{from,to,rateDate,rate}`, `source = MANUAL` |
| `PUT /api/exchange-rates/{id}` | altera só `rate` (par e data são a identidade), com `version` obrigatória; `version` diferente da gravada → 409 `EXCHANGE_RATE_VERSION_CONFLICT` |
| `DELETE /api/exchange-rates/{id}` | remove |
| `POST /api/exchange-rates/import/preview` | CSV `multipart`, devolve linhas válidas, inválidas (com motivo) e duplicadas (no banco ou no próprio arquivo), **sem gravar** |
| `POST /api/exchange-rates/import` | regrava o mesmo arquivo com `onDuplicate=SKIP\|OVERWRITE` (vale só para duplicata **no banco**), grava e devolve contagens |
| `GET /api/exchange-rates/convert?from&to&amount&date` | 200 com `availability` `AVAILABLE` ou `RATE_MISSING`; mesma natureza da disponibilidade tipada da análise de compra (`purchaseanalysis/PurchaseAnalysisDtos.java:16-28`). Validação: `amount > 0` e `MoneyRules.validateScale(amount, from)` (`100.50` em `JPY` → 422 `CURRENCY_FRACTION_INVALID`); `date` ausente = hoje pelo `Clock`, e `date` posterior a hoje → 422 `EXCHANGE_RATE_FUTURE_DATE`; `from == to` → 422 `EXCHANGE_RATE_SAME_CURRENCY`; moeda fora do catálogo → 422 `CURRENCY_UNSUPPORTED` |

Códigos de erro (`BusinessRuleException`, 422, campo `code`,
`common/web/GlobalExceptionHandler.java:38-44`), exceto o 404 e o 409:

| `code` | Quando |
| --- | --- |
| `CURRENCY_UNSUPPORTED` | moeda fora do catálogo (já existente, `CurrencyCode.parse`, `common/money/CurrencyCode.java:72-81`) |
| `EXCHANGE_RATE_INVALID` | taxa `<= 0`, mais de 10 casas ou acima de `9999999999.9999999999` |
| `EXCHANGE_RATE_SAME_CURRENCY` | `from == to` |
| `EXCHANGE_RATE_FUTURE_DATE` | `rateDate` posterior a hoje pelo `Clock` |
| `EXCHANGE_RATE_DUPLICATE` | já existe o triplo `(from, to, rateDate)` do dono |
| `EXCHANGE_RATE_IMPORT_INVALID` | cabeçalho ausente ou fora do contrato, mais de 20.000 linhas, ou arquivo que não é UTF-8 |
| `EXCHANGE_RATE_FILE_TOO_LARGE` | mais de 2 MB, verificado pelo serviço antes de ler o arquivo, como `BusinessRuleException` 422 (molde de `statementimport/StatementImportService.java:99-101`). O limite do servlet continua 5 MB (`apps/api/src/main/resources/application.yml:18`); acima dele o manipulador existente responde 413 com seu código atual (`GlobalExceptionHandler.java:62-72`), sem alteração. |
| `REPORT_YEAR_INVALID` | ano fora de 2000..ano corrente |
| `EXPORT_DATASET_UNKNOWN` | nome de conjunto fora dos 6 |
| 409 `EXCHANGE_RATE_VERSION_CONFLICT` | `PUT` com `version` desatualizada, conferida explicitamente em `ExchangeRateService` (lança `ConflictException`), e `ObjectOptimisticLockingFailureException` **só quando a entidade é `ExchangeRate`** (`getPersistentClassName()`), pelo manipulador novo de `GlobalExceptionHandler` (RFC 9457; seção 4) |
| 409 `VERSION_CONFLICT` | o mesmo manipulador, para as demais entidades com `@Version`; nenhuma rota de câmbio o produz |
| 404 `NotFoundException` | id de cotação inexistente **ou de outro dono**; indistinguíveis |

- **CSV de importação** (contrato próprio, não o de um provedor): cabeçalho
  `date,from,to,rate`; `date` em `YYYY-MM-DD`; `rate` com ponto decimal; moedas
  em código de 3 letras do catálogo. Linha inválida vira item de relatório, não
  derruba o arquivo; mensagem de erro **não ecoa** o conteúdo da célula além de
  um código de 3 letras maiúsculas (padrão de `docs/security.md:93-98`).
- **Duplicata dentro do arquivo (RF-20).** O arquivo é lido **uma vez**, por
  uma única função de leitura usada pela pré-visualização e pela importação,
  que mantém um conjunto de `(from, to, date)` já vistos: a **primeira**
  ocorrência segue o fluxo normal; a 2ª e as seguintes saem como duplicadas com
  motivo `DUPLICATE_IN_FILE` (e o número da linha), na pré-visualização e na
  importação, e **não** vão ao banco. Assim o `UNIQUE` nunca é atingido por
  linha do mesmo arquivo (um `DataIntegrityViolationException` no flush seria um
  409 sem código, `GlobalExceptionHandler.java:74-82`) e os dois endpoints
  concordam. `onDuplicate` só decide o que fazer com a colisão **com o banco**.
- O leitor de arquivos de referência de terceiros (por exemplo o CSV histórico
  do BCE, quotado a partir do euro, ou o CSV de PTAX do BCB) é um adaptador sobre
  o mesmo contrato interno, em tarefa posterior (FX-S12), com amostra sintética
  no teste. O **SPI** nasce em FX-S2: a interface `ReferenceFileImporter`
  (`exchangerate/ReferenceFileImporter.java`: `id()`, `parse(InputStream)` que
  devolve as linhas do contrato interno) e o registro dos adaptadores
  (`List<ReferenceFileImporter>` injetada), que `POST /api/exchange-rates/import/preview`
  e `/import` escolhem pelo parâmetro opcional `format` (padrão `internal`).
  FX-S12 só acrescenta implementações em `exchangerate/importer/**`, sem editar
  FX-S2. O formato exato de cada arquivo será conferido contra o publicado na
  hora da tarefa; este doc não o fixa. A tela de FX-S3 aceita só o formato
  interno; o **seletor de formato** na tela de importação entra na própria FX-S12,
  que por isso corre depois de FX-S3 (D-26): não existe adaptador sem
  caminho na tela para usá-lo, e o fechamento (FX-S13) só vê a funcionalidade
  completa.

### 5.5 Relatório anual e exportação

`GET /api/reports/annual?year=YYYY` → `AnnualReportResponse`:

```
year, baseCurrency
months[12]:
  month (1..12)
  byCategory[]:  { categoryId, categoryName, type: INCOME|EXPENSE,
                   nativeByCurrency[]: { currency, amount, converted: ConvertedTotal },
                   converted: ConvertedTotal }   // soma dos converted de nativeByCurrency[]
  totals:  { income: CurrencyTotals, expense: CurrencyTotals,
             monthResult: CurrencyTotals }       // cada um com o seu converted (5.3)
yearTotals: mesma forma de totals
```

- **`converted` na mesma forma da 5.3.** `totals.income`, `totals.expense` e
  `totals.monthResult` são `CurrencyTotals` com o `converted` embutido (nenhum
  objeto paralelo), e `monthResult.converted = income.converted −
  expense.converted` (5.2, item 4). `yearTotals` é a soma dos 12 `totals`
  mensais já arredondados (nada é reconvertido), com o `status` derivado por
  `ConvertedTotal.of` da união das cotações aplicadas e das que faltam (não o pior
  `status` dos meses).
- **`converted` por moeda.** Cada item de `nativeByCurrency[]` carrega o seu
  `ConvertedTotal` (a moeda é a do item; na moeda base, `COMPLETE`, `amount`
  igual ao nativo e `appliedRates` vazio; nas outras, o resultado da conversão
  do grupo; `PARTIAL` é possível se só parte dos dias da moeda tem cotação). O
  `converted` da categoria é a soma desses itens: `amount` só quando **todos**
  estão `COMPLETE`, senão nulo, e o `status` vem de `ConvertedTotal.of` sobre a
  união dos itens (`PARTIAL` se alguma cotação foi aplicada em qualquer item,
  `RATE_MISSING` se nenhuma; não é o "pior deles", que carregaria cotações num
  `RATE_MISSING`, combinação que o tipo recusa). Assim nenhum subtotal
  multimoeda parcial aparece, e cada linha do CSV (1 por mês, categoria e moeda)
  corresponde 1 a 1 a um item de `nativeByCurrency[]`, com o mesmo `converted`.

- Conteúdo igual ao do painel: mesmos lançamentos e a mesma despesa reconhecida
  de cartão (`dashboard/DashboardService.java:260-285`); o relatório reaproveita
  a regra extraindo-a para um componente compartilhado em vez de duplicá-la
  (`dashboard/MonthlyFlowsReader.java`, criado em FX-S5 e consumido por FX-S9; ver seção 9).
- Quando uma célula tem `PARTIAL` ou `RATE_MISSING`, a tela mostra os nativos e
  a lista de pares sem cotação; o total anual convertido não tem valor e leva o
  pior `status` dos meses (`RATE_MISSING` se algum mês não converteu nada), com a
  lista dos pares sem cotação, e nunca esconde o buraco.
- **Despesa sem categoria.** `InvoiceAdjustment.category` é anulável
  (`creditcard/adjustment/InvoiceAdjustment.java:40-43`), então um ajuste de
  crédito do cartão pode não ter categoria. `byCategory` ganha um balde fixo
  `categoryId = null`, `categoryName = "Sem categoria"`, que recebe esses ajustes
  (e qualquer lançamento sem categoria). O CSV usa a mesma linha, com
  `category` vazio.
- **Soma das categorias.**
  - **Nativa: exata.** Por moeda, a soma de `byCategory` é igual a
    `totals.expense` e `totals.income`. Isso exige que a consulta nova de
    `InvoiceAdjustmentRepository` (FX-S5) use `LEFT JOIN a.category` explícito: as
    consultas atuais usam `a.category.id` e `a.category.name` implícitos, que o
    JPQL compila para `INNER JOIN`, e ainda filtram `a.category is not null`
    (`InvoiceAdjustmentRepository.java:124-139` e `:168-182`), o que descartaria
    em silêncio o ajuste de crédito sem categoria. A consulta nova agrupa por
    `(mês, categoria nula ou não, moeda)` sem esse filtro, e o teste
    `AnnualReportApiTest` tem 1 ajuste sem categoria e confere a igualdade.
  - **Convertida: pode diferir, e a diferença está documentada.** A célula de
    categoria converte por grupo `(data, categoria, moeda)`, enquanto `totals`
    converte por `(data, moeda)` como o painel
    (`DashboardService.java:138-152`), então os arredondamentos por grupo não
    coincidem: 2 despesas de `0,50 USD` no mesmo dia em 2 categorias, a
    `5,01`, dão `2,51 + 2,51 = 5,02` nas células e `1,00 × 5,01 = 5,01` em
    `totals`. Regra: **`totals` (e portanto `yearTotals`) é a fonte da verdade
    e bate com o painel; a soma das células de categoria pode diferir dele em
    no máximo `0,5 × (nº de grupos (data, categoria, moeda) do período)`
    unidades da menor casa.** A API não força as células a somar o total; a tela
    mostra uma nota fixa ("a soma das categorias pode diferir do total em
    centavos por arredondamento por grupo", sem calcular nada) e o
    `docs/annual-report.md` registra a regra e o caso numérico acima (que é
    também um caso de `AnnualReportApiTest`).
- **CSV do relatório**, colunas fixas: `year,month,category,type,currency,
  native_amount,base_currency,converted_amount,rate_dates,status`. Uma linha é
  um item de `nativeByCurrency[]`: `converted_amount` e `status` vêm do
  `converted` desse item (`converted_amount` vazio quando `status !=
  COMPLETE`). `rate_dates` lista as datas de cotação usadas, separadas por
  `;`, como **proveniência** (de onde veio o valor convertido), **não** como
  reprodução: a cotação é editável e removível (D-08) e o valor da taxa não
  está no arquivo, então o CSV não permite refazer a conversão sem o razão
  daquele momento.
- **Exportação de dados brutos**: `POST /api/exports/{dataset}.csv` para
  `transactions`, `accounts`, `categories`, `credit-cards`, `goals`, `wishlist`;
  `POST /api/exports/all.json` com os 6 conjuntos mais `exchangeRates` e
  `settings.baseCurrency` (amplitude sujeita a P-03). `POST` com CSRF e **sem**
  nova senha é o padrão recomendado de P-04; o aviso de P-02 na tela vale do
  mesmo jeito. O web baixa a resposta como arquivo (`blob`). CSV: UTF-8,
  vírgula, ponto decimal, `\n`, cabeçalho em inglês igual ao nome dos campos da
  API. Valor e moeda sempre em colunas adjacentes (`amount`, `currency`), com o
  valor formatado pelas casas da moeda (seção 5.3). `transactions.csv` inclui
  `financiallyActive` (`transaction/Transaction.java:86-87`), sem o qual despesa
  de crédito legado convertida seria recontada ao reimportar. Datas ISO-8601.
  Cabeçalhos de resposta: `Content-Disposition: attachment`,
  `Cache-Control: no-store`. Proteção de fórmula só em célula de texto (prefixo
  `'`); número, inclusive negativo, não é prefixado (RF-16).
- Transações: 1 consulta paginada por chave (`id > :last order by id limit 500`),
  escrita direto na resposta. Como as entidades JPA ficariam no cache de
  primeiro nível da transação, FX-S10 chama `entityManager.clear()` a cada lote
  de 500 linhas ou usa uma projeção JPQL em DTO; memória constante por lote
  (RF-16). A leitura é feita por leitores próprios de `dataexport/`
  (`EntityManager` e JPQL com `id > :last order by id`), **sem** editar os
  repositórios dos outros domínios: assim FX-S10 não colide com FX-S5, que é
  dona de `TransactionRepository` (seção 9). Para as cotações, usa o método de
  paginação por chave que FX-S1 define em `ExchangeRateRepository`.
- **`all.json` em fluxo.** `POST /api/exports/all.json` devolve
  `StreamingResponseBody` e escreve com um `JsonGenerator` do Jackson, nunca um
  DTO montado em memória: os conjuntos pequenos (`accounts`, `categories`,
  `credit-cards`, `goals`, `wishlist`, `settings`) saem como arrays escritos
  direto; `transactions` e `exchangeRates` saem pelos **mesmos lotes de 500 por
  chave** e `entityManager.clear()` por lote. O corpo roda em outra thread,
  fora da requisição: o dono (`userId`) é lido de `CurrentUserProvider` **antes**
  de criar o fluxo e a leitura roda em uma transação própria
  (`TransactionTemplate`, somente leitura). Os cabeçalhos vão antes do corpo.
- **Fora da exportação**: hash de senha, token de sessão, recibos de mutação
  offline, arquivos brutos de extrato e o conteúdo das notificações. O JSON
  declara `schemaVersion: 1`. Hoje a exportação **não** cobre, conforme as
  migrações V1 a V17 (tabelas de dados do dono): `budgets`, `commitments` e
  `commitment_occurrences`, `category_mapping_rules`, `credit_card_purchases`,
  `credit_card_installments`, `credit_card_invoices`, `credit_card_payments` e
  `credit_card_adjustments`, `legacy_credit_conversions`, `purchase_options`,
  `wishlist_price_snapshots`, `notification_preferences` e as demais chaves de
  `app_settings` (`settings/BaseCurrencyGuard.java:32-49`): é a pergunta P-03.
  Os aportes de meta não são uma tabela própria: são `goals.current_amount`
  (`V2__planning_schema.sql:42`) e já saem com `goals`. Ficam de fora por
  desenho, e não entram em P-03, `users`, a sessão, `notifications`,
  `offline_mutation_receipts` e `statement_import_batches`/`statement_import_items`.
- Relatório é `GET` sem efeito colateral; exportação é `POST` (P-04). Ambos só
  online: o Service Worker nunca cacheia API (`docs/security.md:132-140`).

## 6. Alternativas consideradas

| Opção | Por que não (ou quando voltaria) |
| --- | --- |
| Taxa única por par, sem data (valor "atual") | Reescreve o passado a cada ajuste e quebra relatório anual reprodutível. |
| Converter e gravar o valor convertido junto com cada lançamento | Duplica verdade, exige backfill de uma coluna em todas as tabelas e foge de "valores continuam na moeda original". Só voltaria se a performance de leitura medida pedisse cache, nunca como fonte. |
| Provedor de cotação por rede (rota c) | Dependência externa e fluxo novo de dado; ver D-01 e P-01. |
| Arquivo oficial enviado como único meio de entrada (só rota b) | Obriga o usuário a achar e baixar um arquivo para lançar 1 cotação; a rota (a) cobre o caso comum e a (b) cobre o volume. |
| Cruzada por qualquer moeda intermediária | Caminhos diferentes para o mesmo par; só pela moeda base. |
| Corte fixo de idade da cotação (por exemplo 7 dias) | Esconde valor sem aviso; preferido o aviso `stale`. |
| Converter lançamento a lançamento | 5.000 conversões por tela e arredondamento acumulado; o grupo `(data, moeda)` limita a 8 × dias. |
| Previsão consolidada com cotação de hoje projetada | Usaria taxa não observada para datas futuras, o que a regra "sem cotação futura" proíbe (D-09). |
| PDF do relatório anual | Exige biblioteca nova ou renderização de servidor sem requisito que a tela e o CSV não cubram; o navegador imprime a tela em PDF com folha de estilo de impressão. |
| Exportar um único CSV com tudo | Colunas de natureza diferente num arquivo só; 1 CSV por conjunto e 1 JSON completo cobrem os dois usos. |
| Cotação na fila offline | Exigiria estender o registro de mutações e o `RequestFingerprint` (`docs/multi-currency-core.md:189-208`) por ganho pequeno; cotação é entrada rara. |
| Trocar a moeda base com conversão | Fora desta etapa: a regra de bloqueio permanece (`settings/BaseCurrencyGuard.java:64-88`). |

## 7. Decisões

| ID | Decisão | Data | Fonte |
| --- | --- | --- | --- |
| D-01 | **Q1 Fonte de cotação:** padrão sem rede, com 2 entradas: (a) cotação digitada por data e par, e (b) CSV genérico `date,from,to,rate` enviado pelo usuário e lido offline. Adaptadores de arquivos de terceiros (BCE, PTAX) vêm depois, sobre o mesmo contrato (FX-S12). Provedor de rede (c) **não** entra nesta etapa. | 2026-12-08 | `docs/multi-currency-core.md:216`; `docs/roadmap.md:300-303` |
| D-02 | **Q2 Data:** vale a cotação de maior `rate_date <= D`; nunca cotação futura; sem calendário de feriados. | 2026-12-08 | seção 5.2 itens 1 e 2 |
| D-03 | **Q2 Arredondamento:** casas do destino (JPY 0, demais 2), `HALF_UP`, **uma** divisão exata e 1 arredondamento final (seção 5.2, item 6); a taxa de 10 casas é só exibição. Fluxos: converte-se por grupo `(data, moeda)`. | 2026-12-08 | `common/money/MoneyRules.java:30-51` |
| D-04 | **Q2 Direção:** direta e inversa avaliadas juntas (maior `rate_date`, empate para a direta); cruzada **só pela moeda base** e só se nenhuma das duas existe; o CSV de importação tem pré-visualização efêmera, sem tabela de lote. | 2026-12-08 | seção 5.2 item 5 |
| D-05 | **Q2 Ausência:** resultado tipado `RATE_MISSING`, nunca 1:1, nunca moeda base assumida, nunca zero; é dado de produto (200), não erro HTTP. | 2026-12-08 | `purchaseanalysis/PurchaseAnalysisDtos.java:16-28`; `docs/multi-currency-core.md:172-183` |
| D-06 | **Q3 Forma:** componente aditivo e nulável `converted` **dentro** de `CurrencyTotals` (D-23); nenhum campo existente muda de significado. A UI mostra o nativo como hoje e, abaixo, "convertido a <taxa> de <data>". | 2026-12-08 | `common/money/CurrencyTotals.java:40-60`; `AGENTS.md` ("o frontend não calcula regra financeira") |
| D-07 | **Q3 Consumidores que passam a converter:** painel, saldos de contas, orçamentos, insights e análise de compra. Metas, importação de extrato e notificações não mudam. | 2026-12-08 | tabela 9.1 |
| D-08 | O razão é por usuário, editável e removível; relatórios são calculados ao vivo sobre o razão, e o CSV do relatório carrega as datas de cotação usadas como proveniência (não como reprodução: a taxa pode ter sido editada depois e o valor dela não está no arquivo). Sem histórico de edições de cotação nesta etapa. | 2026-12-08 | seção 5.5 |
| D-09 | **Previsão** continua por moeda; não há previsão consolidada, porque exigiria cotação futura. | 2026-12-08 | `docs/multi-currency-core.md:147-152` |
| D-10 | **Q4 Formato do relatório anual:** tela e CSV; sem PDF (impressão do navegador cobre). | 2026-12-08 | seção 6 |
| D-11 | **Q4 Exportação:** CSV por conjunto (6) e JSON completo, só do dono, só online, `no-store`, com proteção contra injeção de fórmula em CSV. | 2026-12-08 | `docs/security.md:61-65`, `:132-140` |
| D-12 | Rotas de câmbio, relatório e exportação ficam fora da fila offline. | 2026-12-08 | `docs/multi-currency-core.md:189-208` |
| D-13 | Cotação não entra na lista de dados que bloqueiam a troca da moeda base. | 2026-12-08 | `settings/BaseCurrencyGuard.java:64-88` |
| D-14 | Docs de domínio ficam com cada fatia, **um dono por arquivo entre fatias paralelas** (tabela "Docs de domínio" na seção 9); `docs/testing.md` e `docs/roadmap.md` só mudam na tarefa de fechamento (FX-S13), para não criar ponto de colisão. Cada fatia lista, na descrição do PR, a linha de teste que o fechamento deve registrar. | 2026-12-08 | `AGENTS.md` ("Ao fechar uma fatia…"); divergência registrada aqui |
| D-15 | **Ordem dos adaptadores de arquivo (FX-S12):** PTAX do BCB primeiro, depois BCE, porque a moeda base padrão é BRL. Reordenar não bloqueia nenhuma outra fatia. | 2026-12-08 | `docs/multi-currency-core.md:46-53` |
| D-16 | **Q2 Data da despesa de cartão e da projeção:** cartão converte em `min(último dia do mês de referência, hoje)`; projeção, em hoje (seção 5.2, item 4). | 2026-12-08 | `creditcard/installment/CardInstallmentRepository.java:80-91`; `financialcontext/FinancialContextService.java:101-104` |
| D-17 | **Revisão v2, JSON e CSV (achado 1, aceito):** dinheiro segue número JSON; só `rate` é string decimal; célula de dinheiro do CSV usa as casas da moeda, nunca `normalize(..).toPlainString()`. | 2026-12-08 | `DashboardApiIntegrationTest.java:51-58`; `apps/web/src/lib/money.ts:146-162`; `MoneyRules.java:49-51` |
| D-18 | **Revisão v2, rotas e relógio (achado 2, aceito):** FX-S3 só edita `NAV_ITEMS` (`AppShell.tsx:37-50`) e não `offlineRouteSupported` (`:171-177`), pois as rotas são online-only (D-12); `Clock` é injetado em `DashboardController:25`, `PurchaseAnalysisController:22`, `InsightController:25`, `AccountService` e `BudgetService`. | 2026-12-08 | seção 4; seção 9 |
| D-19 | **Revisão v2, conversão (achado 3, aceito):** `status` disjuntos e `converted.amount` nulo se não `COMPLETE`; direta e inversa juntas por `rate_date`, cruzada só sem as duas; divisão única com 1 arredondamento. | 2026-12-08 | seções 5.2 e 5.3 |
| D-20 | **Revisão v2, análise de compra e contexto (achado 4, aceito):** `itemCurrency` e `baseCurrency` separados em `AnalysisResponse.available` (`PurchaseAnalysisDtos.java:176-183`) e `AnalysisPanel.tsx:94` formata valores de base com `baseCurrency`; `analyzeCard` compara limite na moeda do cartão (`PurchaseAnalysisService.java:312-313`); regras de `HistoricalAverage`, `monthResult` e `goalPace` na seção 5.2. | 2026-12-08 | seção 5.2 item 4 |
| D-21 | **Revisão v2, grafo e escopos (achado 5, aceito):** S10 bloqueada por S1; S5 por S2, S3 e S4; S8 por S6 e S7; S13 por S12 (e S14 se existir); `lib/money.ts` e consulta por `(data, tipo, categoria, moeda)` em S5; SPI de adaptador em S2. | 2026-12-08 | seção 9 |
| D-22 | **Revisão v2, recomendados (achados 6 a 8, aceitos):** conflito de versão → 409 `EXCHANGE_RATE_VERSION_CONFLICT`; um único índice `UNIQUE` na V18 e teste de migração com `CHECK` e chave estrangeira; export com `financiallyActive`, `POST` com CSRF (recomendado, P-04) e `clear()` por lote; cotação antiga com duas constantes (P-05) e balde "Sem categoria". | 2026-12-08 | seções 5.1, 5.4, 5.5 e 8 |
| D-23 | **Revisão v3, forma de `converted` (achado 1, aceito):** um só tipo, `ConvertedTotal`, num componente nulável de `CurrencyTotals` (`CurrencyTotals.java` em FX-S4; fábricas com `null`; `withConverted`); `ConvertedTotal`, `AppliedRate` e `MissingRate` em `common/money`; 9 campos do painel, `accounts` e `consumedTotals` de orçamentos convertidos, o resto só nativo (5.3); relatório anual alinhado (5.5). Rejeitada a alternativa de campos irmãos (`incomeConverted`): mais campos e uma prop nova em `CurrencyTotal` e `CurrencyStat`. | 2026-12-08 | seção 5.3; `DashboardDtos.java:165-191`; `CurrencyTotals.java:52-60` |
| D-24 | **Revisão v3, `RATE_STALE` (achado 2, aceito):** 3ª variante de `AnalysisAvailability` com `assumptions`, `options` e `appliedRates` e `recommendation = null`; `OptionAnalysis` com `currency` e valores `*Base`; `normalize` de 1 argumento removido; `BudgetStatus.RATE_STALE` e `staleCount` em resumo, painel, selo e insights. | 2026-12-08 | seção 5.3; `PurchaseAnalysisDtos.java:152-174`; `PurchaseAnalysisService.java:250-481`; `BudgetService.java:112-127`; `DashboardPage.tsx:187-194` |
| D-25 | **Revisão v3, relatório e conflitos (achados 3 e 4, aceitos):** somas nativas exatas (`LEFT JOIN a.category`), convertidas com deriva documentada e `totals` como verdade; `converted` por moeda em `nativeByCurrency[]`; `ConflictException` e `ObjectOptimisticLockingFailureException` mapeado a `EXCHANGE_RATE_VERSION_CONFLICT` só para `ExchangeRate` e a `VERSION_CONFLICT` para as demais. | 2026-12-08 | seções 4, 5.4 e 5.5; `GlobalExceptionHandler.java:22-87` |
| D-26 | **Revisão v3, grafo (achado 5, aceito; achado 7, aceito):** `ExchangeRateRepository` é de FX-S1 (já em execução, `t_97067f7f`; S2, S4 e S10 não o editam); `getBlob`/`postBlob` em `lib/api.ts` pertencem a FX-S11, e FX-S9 espera FX-S11; `Clock` em `GoalService` e `features/dashboard/types.ts` em FX-S8; `affordableWishlist` converte (5.2); FX-S12 inclui o seletor de formato e corre depois de FX-S3; leitores de FX-S10 não editam repositórios alheios. | 2026-12-08 | seção 9 |
| D-27 | **Revisão v3, importação e exportação (achado 6, aceito):** duplicata no arquivo = primeira vale, demais `DUPLICATE_IN_FILE`, igual na pré-visualização e na gravação; `all.json` em fluxo com `JsonGenerator`, lotes de 500 e `clear()`. | 2026-12-08 | seções 5.4 e 5.5 |
| D-28 | **Revisão v3, achado 8 (aceito):** validação de `/convert`; `rate_dates` é proveniência; `BUY_CASH`/`BUY_INSTALLMENT`; citações de `AppShell.tsx` e `DashboardService.java` corrigidas. O web trata `converted` como opcional (cofre V3 anterior ao câmbio). | 2026-12-08 | seções 3 (RF-11, RF-17), 5.4, 5.5; `PurchaseAnalysisDtos.java:41-46`; `queryPersistence.ts:92-115` |

## 8. Pendências

Toda pergunta técnica está decidida na seção 7. Só o que é reservado ao mantenedor:

| Pergunta | Recomendação | Dono | Prazo |
| --- | --- | --- | --- |
| P-01 `[Daniel]` Aceitar um provedor de cotação **por rede** (rota c)? É dependência externa, fluxo novo de dado (pares consultados saem do servidor), possível chave de API e possível custo. | **Não adotar agora.** Melhor opção sem rede é D-01 (digitação + CSV). Se Daniel quiser a rota (c) depois, entra como tarefa separada com decisão sobre provedor, custo e política de privacidade. | Daniel | antes de qualquer tarefa de rede; nada nesta etapa depende dela |
| P-02 `[Daniel]` O arquivo exportado sai **sem cifra** no dispositivo do dono (dado financeiro em texto). Aceitar com aviso na tela, ou exigir senha para gerar? | Aceitar com aviso, por ser dado do próprio dono e baixado por ele; cifrar exigiria definir senha e formato novo. | Daniel (privacidade do dado que sai do servidor) | antes de FX-S10 ir a produção |
| P-03 `[Daniel]` Completude da exportação: hoje são os 6 conjuntos raiz mais `exchangeRates` e `settings.baseCurrency`; ficam de fora orçamentos (`budgets`), recorrências (`commitments`, `commitment_occurrences`), regras de mapeamento de categoria, compras, faturas, parcelas, pagamentos e ajustes de cartão, conversões de crédito legado, opções de compra, histórico de preço, preferências de notificação e as demais chaves de `app_settings` (lista completa na seção 5.5; aportes de meta já saem em `goals.current_amount`). Exportar o razão completo (portabilidade total) ou só os 6 conjuntos? | **Razão completo.** Dado que o objetivo é o dono tirar os próprios dados, um export parcial engana. Se aceito, entra a fatia FX-S14 depois de S10; se recusado, o JSON declara os conjuntos cobertos em `schemaVersion: 1`. | Daniel (escopo de dado que sai do servidor) | antes de cortar FX-S10 |
| P-04 `[Daniel]` Método e reautenticação da exportação: `GET` simples sob cookie de sessão de 12 h, `POST` com CSRF, ou `POST` com CSRF e nova senha? | **`POST` com CSRF, sem pedir senha de novo.** O aviso de P-02 continua. Pedir senha exigiria fluxo novo de reautenticação que o projeto não tem. | Daniel (segurança de dado que sai do servidor) | antes de cortar FX-S10 |
| P-05 `[Daniel]` Política de cotação antiga para veredito acionável (análise de compra, orçamentos, insights): só avisar, ou reter o veredito a partir de certa idade? | **Avisar com mais de 7 dias; com mais de 30 dias, reter o veredito acionável (status `RATE_STALE`) e seguir mostrando os valores convertidos.** Implementado como as constantes `STALE_WARN_DAYS = 7` e `STALE_WITHHOLD_DAYS = 30` (`exchangerate/RatePolicy.java`): a resposta muda um valor só. | Daniel (risco de veredito financeiro) | antes de cortar FX-S5 |

## 9. Tarefas

Legenda de risco: **R2** = migração ou escrita de dinheiro/dado que altera o que
o usuário lê como verdade; **R1** = leitura e cálculo sem escrita nova;
**R0** = doc ou UI sem regra. O comando de prova está em forma de CI (da raiz).

Comandos, da raiz, na forma do CI (`AGENTS.md`):
`API = apps/api/mvnw -f apps/api/pom.xml -B verify`
(com `-Dtest=<Classe>` para a prova focada) e
`WEB = npm --prefix apps/web run lint && … run typecheck && … run test && … run build && … run verify:pwa`.
Fatias com tela somam o E2E descrito em `docs/testing.md:264-330`, em Postgres
descartável (`AGENTS.md`, "E2E"), nunca no banco de desenvolvimento.

**Regras de escopo (valem para todas as fatias).**

1. **Um dono por arquivo entre fatias que podem correr em paralelo.** Dois
   arquivos iguais só aparecem em fatias ligadas por uma cadeia de "bloqueada
   por" (a matriz abaixo foi conferida por script contra o grafo: 0 pares
   paralelos com arquivo comum).
2. **`ExchangeRateRepository.java` é só de FX-S1.** FX-S2, S4, S10 e S12 usam
   os métodos listados abaixo e **não editam** o repositório. A FX-S1 **já está
   em execução** (`t_97067f7f`, cortada da v2): a lista de métodos é um **adendo
   do líder àquele cartão**; se a S1 fechar sem ela, o líder corta a **FX-S1b**
   (mesmo arquivo de repositório e de teste, sem outro arquivo) e S2, S4 e S10
   passam a ser bloqueadas por S1b em vez de só por S1.
3. **Repositório de outro domínio só é editado pelo seu dono** (tabela da
   coluna "Escopo"): `TransactionRepository`, `CardInstallmentRepository` e
   `InvoiceAdjustmentRepository` são de FX-S5; S6, S7, S8 e S9 só leem. FX-S10 e
   FX-S14 (que podem correr em paralelo com S5) leem por leitores próprios em
   `dataexport/` (5.5), nunca por método novo num repositório alheio.
4. **`common/**` por arquivo:** `common/money/**` é de S4 (inclui
   `CurrencyTotals.java`); `common/error/ConflictException.java`,
   `common/csv/CsvReader.java` e `common/web/GlobalExceptionHandler.java` são
   de S2; `common/csv/CsvWriter.java` é de S10.

**`ExchangeRateRepository` (FX-S1): os métodos e quem os usa.** Os tipos são os
da entidade (`CurrencyCode`, `LocalDate`); `userId` é sempre o do dono.

| Método | Usado por |
| --- | --- |
| `Optional<ExchangeRate> findByIdAndUserId(Long id, Long userId)` | S2 (`GET`, `PUT`, `DELETE`; alheio = 404) |
| `Page<ExchangeRate> search(Long userId, CurrencyCode from, CurrencyCode to, LocalDate dateFrom, LocalDate dateTo, Pageable page)` (parâmetro nulo é ignorado; ordem `rateDate desc, id desc`) | S2 (lista paginada) |
| `Optional<ExchangeRate> findByUserIdAndFromCurrencyAndToCurrencyAndRateDate(Long userId, CurrencyCode from, CurrencyCode to, LocalDate rateDate)` | S2 (`EXCHANGE_RATE_DUPLICATE` e `OVERWRITE`) |
| `List<ExchangeRate> findByUserIdAndRateDateBetween(Long userId, LocalDate min, LocalDate max)` | S2 (duplicata no banco de um lote de importação); S4 (`RateBookLoader`, cotações de `min` a `max`) |
| `List<ExchangeRate> findLatestOnOrBefore(Long userId, LocalDate date)` (consulta nativa `DISTINCT ON (from_currency, to_currency)`, `rate_date <= :date`, `order by from_currency, to_currency, rate_date desc`; no máximo 56 linhas) | S4 (`RateBookLoader`, a cotação vigente em `min(data)`) |
| `List<ExchangeRate> findByUserIdAndIdGreaterThanOrderByIdAsc(Long userId, Long lastId, Pageable limit)` | S10 (`exchangeRates` do `all.json`, lotes de 500) |
| `save`, `saveAll`, `delete` herdados de `JpaRepository` | S2 |

`FX-S1` prova os métodos em `ExchangeRateRepositoryTest` (PostgreSQL real, 2
usuários: 0 linha de outro dono em cada método).

| ID | Tarefa (fatia vertical) | Bloqueada por | Escopo de escrita (disjunto entre as que correm em paralelo) | Aceite e prova | Risco |
| --- | --- | --- | --- | --- | --- |
| FX-S1 | **Razão: migração e persistência.** `V18__exchange_rate_ledger.sql`, entidade, repositório **com todos os métodos acima**, `docs/exchange-rates.md` (esqueleto). Sem endpoint. Em execução (`t_97067f7f`); a lista de métodos chega como adendo. | nenhuma | `apps/api/src/main/resources/db/migration/V18__*`, `exchangerate/ExchangeRate.java`, `exchangerate/ExchangeRateRepository.java`, `docs/exchange-rates.md`, testes `MigrationFromPopulatedV17Test` e `ExchangeRateRepositoryTest` | RF-02. Prova: `API -Dtest="MigrationFromPopulatedV17Test,ExchangeRateRepositoryTest"` | **R2** (migração) |
| FX-S2 | **Razão: API.** CRUD, importação de CSV com pré-visualização (duplicata no arquivo, RF-20), erros 5.4 (inclui 409 de versão e `ConflictException`), **SPI de adaptador** `ReferenceFileImporter` e seu registro, `ExchangeRateOwnershipTest`. Não edita o repositório. | FX-S1 | `exchangerate/ExchangeRateService.java`, `ExchangeRateController.java`, `ExchangeRateDtos.java`, `ExchangeRateCsvImporter.java`, `ReferenceFileImporter.java`, `ReferenceFileImporterRegistry.java`, `common/csv/CsvReader.java`, `common/error/ConflictException.java`, `common/web/GlobalExceptionHandler.java`, `docs/exchange-rates.md` (seções da API e da importação), testes `ExchangeRate{Api,Ownership,Import}*Test` e `OptimisticLockMappingTest` | RF-01, RF-02, RF-03, RF-19, RF-20. Prova: `API -Dtest="ExchangeRate*Test,OptimisticLockMappingTest"` | **R2** (escrita que muda todo total lido) |
| FX-S3 | **Razão: tela "Câmbio".** Lista, formulário, importação com pré-visualização, rota `/exchange-rates`. | FX-S2 | `apps/web/src/features/exchange-rates/**`, `apps/web/src/App.tsx` (1 linha de rota), `apps/web/src/components/AppShell.tsx` (**só** `NAV_ITEMS`, `:37-50`; `offlineRouteSupported`, `:171-177`, não muda, D-12), `docs/exchange-rates.md` (seção da tela; o arquivo é de S1, S2 e S3 em sequência) | RF-17 (parte do razão); E2E `exchange-rates.spec.ts` + QA visual. Prova: `WEB` + `npm --prefix apps/web run e2e -- exchange-rates` | R0 |
| FX-S4 | **Conversor determinístico e o tipo `converted`.** `CurrencyConverter`, `RateBook`, `RateBookLoader` (usa os 2 métodos de S1), `ConversionResult`, `RatePolicy`, `ConvertedTotal`, `AppliedRate`, `MissingRate`, **`CurrencyTotals.converted`** (fábricas com `null`, construtor de 8 argumentos, `withConverted`) e `GET /api/exchange-rates/convert` com a validação de 5.4. | FX-S1 | `common/money/CurrencyTotals.java`, `common/money/ConvertedTotal.java`, `AppliedRate.java`, `MissingRate.java`, `exchangerate/CurrencyConverter.java`, `RateBook.java`, `RateBookLoader.java`, `ConversionResult.java`, `RatePolicy.java`, `ExchangeRateConvertController.java`, `docs/exchange-rate-conversion.md` (novo), testes `CurrencyConverterTest`, `ExchangeRateConvertApiTest` e `CurrencyTotalsTest` | RF-04 a RF-08. Prova: `API -Dtest="CurrencyConverterTest,ExchangeRateConvertApiTest,CurrencyTotalsTest"` | R1 |
| FX-S5 | **Painel e saldos convertidos** + componentes web `CurrencyTotal`/`CurrencyStat` com "convertido a taxa X de D". Cria as consultas por `(data, tipo, moeda)` e `(data, tipo, categoria, moeda)` (esta com `LEFT JOIN a.category`, 5.5) e `MonthlyFlowsReader`. Injeta `Clock` em `DashboardController` e `AccountService`. Preenche `converted` nos 9 campos de 5.3 e em `accounts`. `converted` opcional no web, com o caso `undefined` (RF-17). | FX-S2, FX-S3, FX-S4 (S2 e S3 porque o E2E semeia cotação pela API pública e segue o link para `/exchange-rates`) | `dashboard/**`, `account/AccountService.java` e `AccountDtos.java`, `transaction/TransactionRepository.java` (todas as consultas novas, para S6 e S9 só lerem), `creditcard/installment/CardInstallmentRepository.java`, `creditcard/adjustment/InvoiceAdjustmentRepository.java`, `apps/web/src/lib/money.ts` (tipos `ConvertedTotal`, `AppliedRate`, para todos os consumidores), `apps/web/src/components/CurrencyTotal.tsx`, `CurrencyStat.tsx`, `apps/web/src/features/dashboard/**`, `apps/web/src/features/accounts/**` (a página de contas, criada no PR #28, renderiza `overview.totals` e `archivedTotals` com `CurrencyStat`, `AccountsPage.tsx:116-120`, `:304`, `:324`; recebe o `converted` do saldo e os testes `accounts.test.tsx`), `docs/converted-totals.md` (novo; painel, saldos e componentes) | RF-09, RF-17, RF-18. Prova: `API -Dtest="DashboardConvertedApiTest"` + `WEB` + E2E `dashboard-converted.spec.ts` | R1 |
| FX-S6 | **Orçamentos convertidos e `RATE_STALE` de orçamento.** Usa as consultas de S5, a data de cartão da seção 5.2, item 4, e o contrato de 5.3: `BudgetStatus.RATE_STALE`, `staleCount` em `BudgetSummaryResponse` e `BudgetOverview`, selo do painel e `budgetAlerts`. Injeta `Clock` em `BudgetService`. É a dona de **todo consumidor de `BudgetStatus`**, e por isso edita os trechos de outras pastas listados ao lado (S5 já fechou; S8 vem depois). | FX-S5 | `budget/**`, `apps/web/src/features/budgets/**` (tipos novos ficam aqui; `lib/money.ts` é de S5), **só** `BudgetOverview` em `dashboard/DashboardDtos.java` e o bloco que o monta em `dashboard/DashboardService.java` (`:173-176`), **só** o selo "Tudo sob controle" em `apps/web/src/features/dashboard/DashboardPage.tsx` (`:187-194`) e `staleCount` em `apps/web/src/features/dashboard/types.ts`, **só** `budgetAlerts` em `insight/InsightService.java` (`:336-366`), `docs/converted-totals.md` (seção de orçamentos; arquivo de S5, S6 e S8 em sequência) | RF-10, RF-18. Prova: `API -Dtest="BudgetConvertedApiTest"` + `WEB` + E2E `budgets-converted.spec.ts` (inclui o painel com 1 orçamento `RATE_STALE` sem selo verde) | R1 |
| FX-S7 | **Análise de compra convertida** e o contexto financeiro que a alimenta: `itemCurrency` e `baseCurrency` separados, `OptionAnalysis.currency` e `*Base`, 3ª variante `RATE_STALE` com `appliedRates`, `normalize` de 2 argumentos no lugar dos de 1 (5.2, item 6), `analyzeCard` na moeda do cartão, `HistoricalAverage` com divisor único. Injeta `Clock` em `PurchaseAnalysisController`. As mudanças em `financialcontext/**` são **aditivas** (componentes novos com fábrica compatível), para `insight/**` continuar compilando até S8. | FX-S5 | `purchaseanalysis/**`, `financialcontext/**`, `apps/web/src/features/wishlist/**` (inclui `AnalysisPanel.tsx:94`), `docs/purchase-analysis.md` | RF-11, RF-18. Prova: `API -Dtest="PurchaseAnalysisConvertedApiTest"` + `WEB` + E2E `purchase-analysis-converted.spec.ts` | R1 |
| FX-S8 | **Insights convertidos** (`aggregateCoverage` passa a considerar `converted.status`; `goalPace` em moeda estrangeira; `affordableWishlist` com a regra de 5.2, item 4; `BUDGET_STATUS` lê o resumo convertido de S6). Injeta `Clock` em `InsightController` **e em `GoalService`** (troca os 5 `LocalDate.now()` por `LocalDate.now(clock)`). Não edita `budgetAlerts` (é de S6). | FX-S6, FX-S7 | `insight/**` (exceto `budgetAlerts`), `goal/GoalService.java` e seus testes, `apps/web/src/features/dashboard/InsightsPanel.tsx`, `apps/web/src/features/dashboard/types.ts` (importado por `InsightsPanel.tsx:3`), `docs/insights.md`, `docs/converted-totals.md` (seção de insights) | RF-12, RF-18. Prova: `API -Dtest="InsightConvertedApiTest"` + `WEB` + E2E `insights-converted.spec.ts` | R1 |
| FX-S9 | **Relatório anual**: API, tela `/reports`, CSV (usa o `CsvWriter` de S10, o `MonthlyFlowsReader` e as consultas de S5, e o `getBlob` de `lib/api.ts` que S11 entrega). | FX-S3, FX-S5, FX-S10, FX-S11 | `report/**`, `apps/web/src/features/reports/**`, `apps/web/src/App.tsx` (1 linha de rota), `apps/web/src/components/AppShell.tsx` (só `NAV_ITEMS`), `docs/annual-report.md` (novo; inclui a regra de deriva de 5.5) | RF-13, RF-14, RF-17 (parte do relatório). Prova: `API -Dtest="AnnualReport*Test"` + `WEB` + E2E `annual-report.spec.ts` | R1 |
| FX-S10 | **Exportação de dados do dono** (6 CSV + `all.json` em fluxo com `exchangeRates`), `CsvWriter` com proteção de fórmula, `transactions.csv` com `financiallyActive`, `clear()` a cada 500 linhas. O CSV não depende de câmbio. Lê por leitores próprios (`EntityManager`), e o repositório de cotações pelo método de S1; **não edita nenhum repositório**. | FX-S1 | `dataexport/**`, `common/csv/CsvWriter.java`, `docs/data-export.md` (novo; arquivo de S10 e S14 em sequência), testes `DataExport*Test`, `CsvWriterTest`, `TransactionExportStreamingTest` e `AllJsonExportStreamingTest` | RF-15, RF-16. Prova: `API -Dtest="DataExport*Test,CsvWriterTest,TransactionExportStreamingTest,AllJsonExportStreamingTest"` | R1 |
| FX-S11 | **Tela de exportação** em Configurações, com o aviso de P-02 e o `POST` de P-04, e o **helper de download em `lib/api.ts`**: `postBlob` e `getBlob`, sobre a mesma função interna de `request` (`lib/api.ts:118-155`), que mantém o CSRF de duplo envio, a guarda offline e o `toApiError` e só troca `response.json()` (`:154`) por `response.blob()` + nome do `Content-Disposition`. Quem usa `getBlob` é S9. | FX-S10 | `apps/web/src/features/settings/DataExport*.tsx`, `SettingsPage.tsx`, `apps/web/src/lib/api.ts` (e o teste do helper com `fetch` simulado: CSRF presente, erro 403/422 vira `ApiError`, offline recusa) | RF-15 (lado web). Prova: `WEB` + E2E `data-export.spec.ts` | R0 |
| FX-S12 | **Adaptadores de arquivo de referência** (PTAX, BCE) como implementações do SPI de S2, com amostras sintéticas, **mais o seletor de formato** na tela de importação (parâmetro `format` de 5.4). | FX-S2, FX-S3 | `exchangerate/importer/**`, `apps/web/src/features/exchange-rates/**` (o diálogo de importação; arquivos de S3, que já fechou), `docs/exchange-rate-importers.md` (novo), testes `*ReferenceFileImporterTest` e o Vitest do seletor | importa 1 arquivo sintético por adaptador com 100% das linhas esperadas; formato conferido contra o publicado; o seletor envia `format`. Prova: `API -Dtest="*ReferenceFileImporterTest"` + `WEB` | **R2** (escrita no razão) |
| FX-S13 | **Fechamento da etapa:** E2E multi-moeda ponta a ponta, QA visual (4 estados × 4 viewports × 2 temas), `docs/testing.md`, `docs/roadmap.md`, `docs/multi-currency-core.md` ("Limitações conhecidas"). | FX-S3, FX-S6, FX-S8, FX-S9, FX-S11, FX-S12 (e FX-S14 se P-03 aceitar o razão completo) | `docs/testing.md`, `docs/roadmap.md`, `docs/multi-currency-core.md`, `apps/web/e2e/fx-closing*.spec.ts` | todas as RF; matriz visual inspecionada. Prova: `API` + `WEB` + `npm --prefix apps/web run e2e` completo | R0 |
| FX-S14 | **Condicional a P-03:** exportação do razão completo (orçamentos, recorrências e ocorrências, regras de mapeamento de categoria, compras, faturas, parcelas, pagamentos e ajustes de cartão, conversões de crédito legado, opções de compra, histórico de preço, preferências de notificação, `app_settings`; a lista da seção 5.5). Só é cortada se Daniel aceitar a recomendação de P-03. Leitores próprios, sem editar repositório. | FX-S10 | `dataexport/**` (arquivos novos por domínio), `docs/data-export.md` (seção do razão completo; S11 não escreve doc, então não há colisão), testes `DataExportFull*Test` | RF-15 ampliada; prova: `API -Dtest="DataExportFull*Test"` | R1 |

**Matriz fatia → bloqueada por → arquivos compartilhados com outra fatia** (o
que não está aqui é exclusivo da fatia; todo par que compartilha arquivo está
ligado por uma cadeia de dependência):

| Fatia | Bloqueada por | Arquivos que outra fatia também escreve (e a ordem) |
| --- | --- | --- |
| S1 | — | `docs/exchange-rates.md` (S1 → S2 → S3) |
| S2 | S1 | `docs/exchange-rates.md` |
| S3 | S2 | `docs/exchange-rates.md`; `App.tsx` e `AppShell.tsx` (S3 → S9); `features/exchange-rates/**` (S3 → S12) |
| S4 | S1 | nenhum (`common/money/**` é só dela) |
| S5 | S2, S3, S4 | `docs/converted-totals.md`, `features/dashboard/**`, `dashboard/**` (S5 → S6 → S8) |
| S6 | S5 | `BudgetOverview`, `DashboardService:173-176`, `DashboardPage`, `dashboard/types.ts`, `docs/converted-totals.md` (S5 → S6 → S8); `budgetAlerts` (S6 → S8, que não a edita) |
| S7 | S5 | nenhum |
| S8 | S6, S7 | `dashboard/types.ts`, `docs/converted-totals.md` (depois de S5 e S6) |
| S9 | S3, S5, S10, S11 | `App.tsx` e `AppShell.tsx` (depois de S3); `lib/api.ts` só lido (de S11) |
| S10 | S1 | `dataexport/**` e `docs/data-export.md` (S10 → S14) |
| S11 | S10 | `lib/api.ts` (S11 → S9, que só o lê) |
| S12 | S2, S3 | `features/exchange-rates/**` (depois de S3) |
| S13 | S3, S6, S8, S9, S11, S12 (e S14) | nenhum (docs de fechamento) |
| S14 | S10 | `dataexport/**`, `docs/data-export.md` (depois de S10) |

**Grafo de dependências** (fatia → bloqueada por): S1 → nenhuma; S2 → S1; S3 → S2;
S4 → S1; S5 → S2, S3, S4; S6 → S5; S7 → S5; S8 → S6, S7; S9 → S3, S5, S10, S11;
S10 → S1; S11 → S10; S12 → S2, S3; S13 → S3, S6, S8, S9, S11, S12 (e S14 se
existir); S14 → S10.

**Ordem e paralelismo.** Razão (S1, S2) → conversor (S4) → analytics (S5-S8) →
relatórios (S9). Depois de S1 correm em paralelo S2, S4 e S10 (arquivos
disjuntos: `exchangerate/` por classe, `common/` por arquivo, `dataexport/`; o
repositório de cotações é só de S1). Depois de S5 correm em paralelo S6 e S7
(`budget/**`, trechos listados de `dashboard/`, `insight/` e `features/budgets/**`
contra `purchaseanalysis/**`, `financialcontext/**` e `features/wishlist/**`); S8
espera as duas. S11 corre depois de S10 (e S9 depois de S11, por causa de
`lib/api.ts`); S12 corre depois de S3 em paralelo a S4-S8. S4 depende só de S1 (o
conversor é puro e usa um `RateBook` montado em teste).

**Fatias R2:** FX-S1 (migração V18), FX-S2 (escrita de cotações, que alteram
todo total lido) e FX-S12 (importação em lote no razão). Pedem revisão que
confira a migração a partir de banco populado, a posse (404 alheio) e a
ausência de qualquer caminho que grave valor convertido em tabela financeira.

**Docs de domínio** (um dono por arquivo; fatias paralelas nunca dividem arquivo):

| Arquivo | Escrito por (em sequência) |
| --- | --- |
| `docs/exchange-rates.md` | S1 (esqueleto), depois S2, depois S3 |
| `docs/exchange-rate-conversion.md` | S4 |
| `docs/converted-totals.md` | S5, depois S6, depois S8 |
| `docs/purchase-analysis.md` (existente) | S7 |
| `docs/insights.md` (existente) | S8 |
| `docs/annual-report.md` | S9 |
| `docs/data-export.md` | S10, depois S14 |
| `docs/exchange-rate-importers.md` | S12 |
| `docs/testing.md`, `docs/roadmap.md`, `docs/multi-currency-core.md` | S13 |

S2, S4, S10 e S12 correm em paralelo ou perto e escrevem arquivos de doc
distintos; S12 só lê `docs/exchange-rates.md`, que já fechou com S3.

**Pontos de colisão e como ficam resolvidos:** `apps/web/src/App.tsx` e
`AppShell.tsx` são editados por S3 e S9; S9 é bloqueada por S3, então nunca
correm em paralelo. `apps/web/src/lib/api.ts` é só de S11 (S9 só o lê, depois).
`docs/testing.md` e `docs/roadmap.md` só mudam em S13 (D-14).
`TransactionRepository.java`, `CardInstallmentRepository.java`,
`InvoiceAdjustmentRepository.java`, `DashboardService.java` e
`apps/web/src/lib/money.ts` são alterados por S5; S6 toca só o bloco de
`BudgetOverview` do `DashboardService` (depois de S5, antes de S8); S7, S8 e S9
apenas leem o resto. `MonthlyFlowsReader.java` nasce em S5 (`dashboard/**`) e S9
o consome. `features/dashboard/**` é de S5; S6 altera só o selo de
`DashboardPage.tsx` e `types.ts`; S8 altera `InsightsPanel.tsx` e `types.ts`,
sempre depois na cadeia. `InsightService.java` é de S8, exceto `budgetAlerts`
(S6, antes). `common/csv/` tem 1 arquivo por fatia: `CsvReader.java` em S2 e
`CsvWriter.java` em S10. `common/web/GlobalExceptionHandler.java` e
`common/error/ConflictException.java` são só de S2. `common/money/**` é só de S4.
`exchangerate/` é repartido por classe entre S1 (entidade e repositório), S2, S4
e S12 (`importer/**`), sem arquivo comum.

### 9.1 Consumidores e o que muda em cada um

| Consumidor | Hoje (fonte) | Depois |
| --- | --- | --- |
| Painel: receitas, despesas, resultado, saldos | `CurrencyTotals`; razões nulas se `!baseComplete` (`dashboard/DashboardService.java:127-150`) | `converted` por total; `savingsRate` e `variation` calculadas pela API quando `COMPLETE` |
| Saldos de contas | `ofSnapshots`, por moeda (`account/AccountService.java:73-79`) | `converted` por fotografia na data de hoje |
| Orçamentos | `INCOMPLETE`, `remainingAmount` e `percentUsed` nulos (`budget/BudgetService.java:259-281`) | consumo convertido por `(data, moeda)`; `INCOMPLETE` só se algum grupo for `RATE_MISSING` |
| Insights | regras agregadas retidas (`insight/InsightService.java:144-152`, `:248`, `:289`, `:375`) | regras rodam com operandos `COMPLETE`; retidas com `PARTIAL`/`RATE_MISSING` |
| Análise de compra | `EXCHANGE_RATE_REQUIRED` (`purchaseanalysis/PurchaseAnalysisService.java:148-180`) | disponível com cotação de hoje; texto cita taxa e data; sem cotação, igual a hoje |
| Despesa de cartão (parcelas e ajustes) em painel, orçamentos e relatório | somada por mês de referência e moeda do cartão (`CardInstallmentRepository.java:80-91`) | `converted` por grupo `(mês de referência, moeda)`, na data `min(fim do mês, hoje)` |
| Previsão | por moeda (`docs/multi-currency-core.md:147-152`) | **não muda** (D-09) |
| Metas, importação de extrato, notificações | moeda nativa por recurso | **não mudam** |

## 10. Escada de testes

O que o projeto já tem (`docs/testing.md:3-10`, `:264-330`):

| Degrau | Existe | Lacuna para esta etapa |
| --- | --- | --- |
| Lint e typecheck do web | `oxlint`, `tsc -b` (`apps/web/package.json`) | nenhuma |
| Unidade do backend | JUnit puro (`CurrencyCodeTest`, `CurrencyTotalsTest`) | `CurrencyConverterTest` e `CsvWriterTest`: os casos numéricos de RF-04 a RF-07 e RF-16 |
| Integração do backend | MockMvc + Testcontainers (PostgreSQL real), `AbstractIntegrationTest` | testes de API e de posse das rotas novas; datas relativas ao `Clock` (`AGENTS.md`), nunca ao calendário, pois o CI roda em UTC |
| Migração a partir de banco populado | 1 teste por migração, de V5 a V16 (`MigrationFromPopulatedV16Test`, entre outros) | `MigrationFromPopulatedV17Test` para a V18 |
| Unidade do web | Vitest + Testing Library (`currency-presentation.test.tsx`) | 3 estados de `CurrencyTotal` e `CurrencyStat` com `converted` |
| E2E | Playwright em Postgres descartável, ~35 specs em `apps/web/e2e` | 1 jornada por consumidor (S3, S5, S6, S7, S8, S9, S11) e o fechamento (S13) |
| QA visual | `VISUAL_QA=1`, capturas em `qa-screenshots/` (não versionado) | matriz visual das telas novas (Câmbio, Relatório anual, Exportação) e dos 3 estados de total convertido |
| Revisão independente | revisão de código por pull request; avaliação visual por página | revisão de R2 (S1, S2, S12) com atenção a posse e a migração |

Regras de teste que valem para todas as fatias:

- Testes de comportamento, não de snapshot; E2E com localizadores acessíveis
  (roles e labels), dados criados pela API pública e fixtures sintéticas
  (`AGENTS.md`).
- Nenhum dado financeiro real em fixture (repositório público).
- Datas relativas ao `Clock` injetado.
- E2E só em Postgres descartável `finora-e2e-<id>`; nunca no banco de
  desenvolvimento da porta 5433.
- O aceite usa a forma do CI: `mvnw verify` e `verify:pwa`, não só
  `scripts/verify.ps1` (`AGENTS.md`).
