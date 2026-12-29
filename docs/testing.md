# Estratégia de testes

## Camadas

| Camada | Ferramentas | O que protege |
| --- | --- | --- |
| Backend integração | JUnit 5 + MockMvc + Testcontainers (PostgreSQL real) | contratos HTTP, validação, regras de negócio, migrações Flyway |
| Backend unidade | JUnit 5 puro | matemática de datas (`occurrenceIn`, ciclo de fatura), distribuição de parcelas em centavos, derivação de status de fatura e valor presente |
| Frontend unidade | Vitest + Testing Library (jsdom) | formatação pt-BR, normalização de erros da API, aritmética de meses, componentes (labels/erros/interação) |
| E2E | Playwright (Chromium) | fluxos reais UI → API → PostgreSQL, incluindo análise de compra e navegação mobile |

### Contagens medidas na versão estável

Números medidos na última verificação completa, não metas:

| Camada | Comando | Resultado medido |
| --- | --- | --- |
| API | `apps/api/mvnw -f apps/api/pom.xml -B verify` | 1354 testes, 0 falhas |
| Web (unidade) | `npm --prefix apps/web run test` | 2074 testes em 130 arquivos |
| E2E | `npm --prefix apps/web run e2e` | 233 aprovados, **3 falhas**, 66 pulados |

Os testes pulados são as suítes de QA visual, as únicas que o código pula, e só
rodam com `VISUAL_QA=1` (ver "QA visual"). As contagens crescem a cada fatia; os
números de suítes citados mais adiante neste documento valem para o fechamento
da fatia em que foram escritos.

**Falhas conhecidas do E2E.** As três falhas medidas são `isolation.spec.ts`
("planejamento de compra de A é inacessível para B", linha 81) e
`plan-purchase.spec.ts` ("compara opções e recomenda a compra à vista mais
barata", linha 31, e "rejeita parcelas que não fecham com o total informado",
linha 60). A causa é uma corrida no formulário de novo item da lista de desejos
(`WishlistItemForm`): enviar o item antes de `/settings` carregar deixa o erro
"Escolha a moeda do item." na tela e o diálogo continua aberto. É uma corrida
conhecida, **ainda sem correção**; os testes foram deixados como estão, sem
relaxar nenhuma asserção.

## Backend (`apps/api`)

```bash
./mvnw test      # Windows: .\mvnw.cmd test
```

- `AbstractIntegrationTest` sobe o contexto completo com um PostgreSQL efêmero
  (Testcontainers, `@ServiceConnection`) e roda cada teste em transação com
  rollback — nenhum estado vaza entre testes. **Docker é obrigatório.** Cada teste
  registra usuários reais pelo endpoint público e reusa o cookie de sessão emitido;
  o helper `csrf()` usa o fluxo real de double-submit (cookie + header), não o
  post-processor do spring-security-test.

### Identidade, sessão e posse

- **Autenticação** (`AuthFlowTest`): registro cria usuário + categorias padrão +
  settings atomicamente e estabelece sessão; senha guardada como hash BCrypt;
  normalização do nome de usuário e rejeição de duplicata case-insensitive; login
  válido, falhas genéricas (senha errada e nome de usuário inexistente produzem
  corpos idênticos, sem enumeração); logout invalida a sessão; CSRF ausente/
  inválido é rejeitado e o bootstrap funciona; troca de senha invalida as outras
  sessões mantendo a atual.
- **Recuperação** (`RecoveryCodeFlowTest`): código mostrado uma vez e guardado só
  como hash, leitura tolerante a espaços, hífens e minúsculas, recusas idênticas
  byte a byte, exatamente uma comparação BCrypt por forma válida, corridas de
  escrita de credenciais com um só vencedor e geração de código no perfil.
- **Limites de tentativa** (`AuthThrottleFlowTest`, `RecoveryThrottleFlowTest`,
  `LoginThrottleTest`): chaves por nome de usuário e por endereço, mapas
  separados de login e recuperação e a liberação do bloqueio de login pela
  recuperação.
- **Migração para nome de usuário** (`MigrationFromPopulatedV19Test`): a V20 sobre
  um banco V19 populado, com ocorrências vinculadas, e o caminho V18 → V19 → V20;
  `UsernameMigrationLoginTest` prova que a conta antiga entra com o texto que já
  usava e `SessionAcrossUpgradeTest`, que a sessão aberta antes continua válida.
- **Persistência de sessão** (`AuthFlowTest.sessionsArePersistedInTheJdbcStore`):
  verifica a linha em `SPRING_SESSION` indexada pelo principal — prova o store JDBC,
  não sessões em memória.
- **Transacionalidade do registro** (`RegistrationTransactionalityTest`): forçando a
  criação de settings a falhar, nenhum usuário ou categoria permanece (rollback
  atômico); roda fora da transação de rollback do teste para provar o commit real.
- **Ataques por ID direto** (`OwnershipAttackTest`): usuário B tentando ler, listar,
  editar, excluir, referenciar como FK, contribuir em meta, gerenciar opção de
  compra ou analisar recursos de A — tudo resolve para 404 e não altera os dados de
  A; `?userId=` é ignorado; desativação de categoria é isolada por usuário.
- **Isolamento de agregados**: dashboards de dois perfis opostos permanecem
  independentes (`DashboardApiIntegrationTest`); consumo de orçamento não vaza
  (`BudgetIsolationTest`); contexto financeiro e recomendação de compra ignoram os
  dados de outro usuário (`FinancialContextServiceTest`,
  `PurchaseAnalysisEngineTest.anotherUsersFinancesCannotChangeTheRecommendation`);
  insight de outro usuário não aparece para mim.
- **Migração e claim legado**: `LegacyDataMigrationTest` roda a V4 (via Flyway
  programático em containers) contra um banco **com dados v1** — todas as linhas
  sobrevivem sob o dono pendente — e contra um banco limpo — sem usuário legado nem
  seeds globais. `LegacyClaimFlowTest` prova que o dono pendente não autentica, que
  o claim com token válido transfere a identidade e mantém os dados uma única vez,
  que token errado não transfere nada, e que registro comum não herda os dados.
### Cartões de crédito

- **Ciclo de fatura** (`InvoiceCycleCalculatorTest`): compra antes/no dia/depois
  do fechamento; fechamento antes do vencimento e no mês anterior; dia 31 em
  fevereiro, ano bissexto e meses de 30 dias; virada dezembro→janeiro; e duas
  propriedades varridas (fechamentos crescem estritamente com o mês; toda compra
  cai numa fatura cujo fechamento a inclui).
- **Parcelas** (`InstallmentAllocatorTest`): soma sempre exata, resto de centavos
  nas últimas parcelas, R$ 0,01, valores que não dividem, normalização sub-centavo.
- **Status derivado** (`InvoiceStatusDerivationTest`): os seis estados e a
  precedência PAID → OVERDUE → PARTIALLY_PAID → CLOSED → OPEN → UPCOMING.
- **Compras** (`CardPurchaseApiIntegrationTest`): fatura correta, parcelas
  consecutivas, limite consumido/liberado, cancelamento, edição com regeneração,
  categoria de outro dono, cartão arquivado — com datas fixas no futuro para o
  status nunca virar com o calendário real.
- **Concorrência** (`PurchaseLimitConcurrencyTest`): duas compras simultâneas não
  estouram o limite (lock pessimista no cartão).
- **Mudanças simultâneas no cartão** (`CardConcurrentChangeIntegrationTest`, `CardBalanceConcurrencyIntegrationTest`): duas transações reais disputam o lock do cartão.
- **Guardas da dívida do cartão** (`CardDebtGuardIntegrationTest`):
  - cartão arquivado recusa edição financeira da compra;
  - cancelamento ou edição nunca deixa uma fatura abaixo de zero;
  - arquivar verifica cada fatura;
  - o detalhe da conversão anuncia o bloqueio por crédito
    (`PURCHASE_COVERED_BY_CREDIT`) antes do estorno.
- **Pagamentos** (`InvoicePaymentApiIntegrationTest`): compra sozinha não toca a
  conta; pagamento total/parcial reduz o saldo exatamente uma vez, a partir da
  data do pagamento, e restaura limite; overpayment rejeitado; estorno devolve
  tudo uma vez e não repete;
  ajustes de débito/crédito; fatura vencida; dois usuários isolados.
- **Contabilidade** (`CardAccountingIntegrationTest`): parcelas consomem orçamento
  nos meses das faturas exatamente uma vez; cancelamento remove o consumo;
  dashboard conta parcela uma vez e pagamento nunca; `CREDIT` genérico rejeitado.
- **Migração** (`MigrationFromPopulatedV5Test`): V5 populado → mais recente
  preservando dados e marcando crédito legado; constraint de fatura única; FKs
  cross-owner rejeitadas no banco.
- **Wishlist → compra real** (`WishlistPurchaseExecutionTest`): execução à vista
  e parcelada, retry não duplica, opção/cartão de outro dono inacessíveis.

### Conversão de crédito legado

- **Ciclo de vida pela API** (`LegacyConversionApiIntegrationTest`): inventário
  com resumo e filtros; elegibilidade estruturada (fonte incompatível, gerada
  por recorrente, id alheio como 404); preview determinístico (cronograma,
  centavos exatos, limite, redistribuição mensal, primeira fatura divergente,
  limite insuficiente, data futura); conversão move a despesa sem nunca dobrar
  (dashboard e saldo); falha não deixa rastro; cartão arquivado/alheio;
  estorno restaura exatamente uma vez e reconversão cria registros novos;
  pagamento concluído bloqueia estorno (`CONVERSION_SETTLED`); cancelamento
  direto da compra gerada bloqueado; lote independente e idempotente com
  limite de 50.
- **Posse** (`LegacyConversionOwnershipTest`): inventário nunca vaza fontes de
  outro usuário (mesmo com filtros que casariam); preview/conversão/detalhe/
  estorno de recursos alheios respondem 404 e deixam a vítima intocada.
- **Concorrência real** (`LegacyConversionConcurrencyTest`): threads contra o
  PostgreSQL de verdade — conversões simultâneas produzem exatamente uma
  conversão e uma compra; estornos simultâneos elegem um vencedor (200 + 422)
  e restauram a origem uma vez; conversão × estorno termina num único estado
  consistente (invariantes: no máximo uma conversão ativa, origem ativa ⇔ sem
  conversão ativa, nenhuma compra/parcela órfã); lotes idênticos concorrentes
  nunca duplicam.
- **Contabilidade** (`LegacyConversionAccountingTest`): orçamentos deslocam o
  consumo do mês de origem para os meses das faturas e voltam no estorno —
  sempre uma vez; a previsão troca o efeito de caixa da origem por uma única
  saída de fatura (`CARD_INVOICE`) com o mesmo fecho.
- **Mapeamento de recorrente** (`LegacyCardMappingIntegrationTest`): definição
  legada ganha alvo real sem retroativos (process-due materializa zero
  ocorrências históricas); não-legado e cartão arquivado rejeitados;
  recursos alheios como 404.
- **Migração** (`MigrationFromPopulatedV9Test`): V9 populado → V10 preservando
  linhas, crédito legado financeiramente ativo e constraints da conversão.

### Importação de extratos

- **Parsers** (`CsvStatementParserTest`, `OfxStatementParserTest`): UTF-8 com e
  sem BOM, Windows-1252, vírgula e ponto e vírgula, aspas e aspas escapadas,
  CRLF/LF, cabeçalho presente/ausente, decimal com vírgula e com ponto, colunas
  separadas de débito/crédito, linhas em branco, colunas obrigatórias
  ausentes, aspas malformadas, linha e valor acima do limite, excesso de
  linhas, valor zero, data/valor inválidos; OFX 1.x (SGML) e 2.x (XML),
  múltiplos `STMTTRN`, `FITID` presente e ausente, fallback `NAME`/`MEMO`,
  sufixo de fuso não move a data, aninhamento malformado, tipo de conta não
  suportado, fatura de cartão detectada e bloqueada, `<!DOCTYPE`/`<!ENTITY`
  rejeitados, limites de entrada/campo — todos com fixtures sintéticas, nunca
  dados reais. Moeda declarada: `CURDEF` em OFX 1.x e 2.x, normalização de caixa
  e de espaços, repetição do mesmo código aceita, códigos divergentes recusados,
  ausência reportada como nula, `<CURDEF>` dentro de `STMTTRN` e agregado
  `CURRENCY` por transação ignorados, valor sem forma de código recusado **sem
  eco do conteúdo**, `CURDEF` junto a `DOCTYPE`/`ENTITY` ainda rejeitado pela
  barreira de declarações, campo acima do limite ainda limitado, fatura de cartão
  que declara moeda ainda bloqueada.
- **Contrato de origem de moeda** (`StatementCurrencySourceTest`): quais origens
  exigem consentimento e qual delas pode carregar uma moeda declarada, mais o
  construtor da entidade recusando cada pareamento ilegal — a regra é afirmada
  para todo valor do enum, não inferida dos fluxos que a consomem.
- **Moeda da importação pela API** (`StatementImportCurrencyTest`, 20 casos): CSV
  em BRL sem regressão e em USD expondo a moeda da conta sem conversão; troca de
  conta movendo a moeda efetiva e recalculando duplicidade; iene inteiro
  importável e fracionado inválido antes da confirmação, recuperado por edição, e
  revalidado nas duas direções ao trocar de conta; `CURDEF` coincidente virando
  origem `FILE` para BRL/USD/JPY; divergente, fora do catálogo e conflitante
  recusados **sem criar lote ou transação**; ausência virando `ACCOUNT_ASSUMED`
  que bloqueia a confirmação, importa uma vez após o consentimento e permanece
  idempotente; consentimento provado fora da identidade financeira ao reimportar
  a mesma linha de outro arquivo; confirmação que não materializaria nada
  dispensando o consentimento; lote `FILE` que só troca entre contas da moeda
  declarada, com a recusa não alterando o destino anterior; lote legado exigindo
  consentimento **sem afirmar** que o arquivo omitiu o `CURDEF` e sem reescrever a
  procedência; lote legado concluído legível; e isolamento provando que a conta de
  outro dono responde 404 sem vazar a moeda.
- **Denominação da materialização**
  (`StatementImportMaterializationCurrencyTest`): a transação importada usa a
  moeda da conta em todo o catálogo, a conta vence a `baseCurrency` do usuário,
  iene sai inteiro, e desfazer um importado estrangeiro preserva a moeda da conta
  e os metadados de moeda do lote.
- **Ciclo de vida pela API** (`StatementImportApiIntegrationTest`): upload CSV
  aguardando mapeamento e OFX direto para pré-visualização; mapeamento
  contraditório rejeitado; prévia e parse autoritativo; edição de item antes
  da confirmação; troca de conta de destino reclassificando duplicatas;
  confirmação com resultado por item; retentativa após correção; desfazer
  item e lote; fatura de cartão bloqueada com mensagem apontando para Cartões.
- **Posse** (`StatementImportOwnershipTest`): lote, item e regra de outro
  usuário respondem 404; contagem única de saldo/orçamento/categoria mesmo
  com múltiplos usuários importando extratos parecidos.
- **Concorrência real** (`StatementImportConcurrencyTest`): confirmações
  simultâneas do mesmo item produzem uma única transação; reenvio do mesmo
  arquivo e uploads concorrentes permanecem consistentes — threads contra o
  PostgreSQL de verdade.
- **Contabilidade** (`StatementImportAccountingTest`): saldo de conta,
  dashboard, orçamento e categoria contam a transação importada exatamente
  uma vez; itens excluídos, com falha ou pulados por duplicidade nunca
  contam; desfazer remove o efeito uma única vez.
- **Migração** (`MigrationFromPopulatedV10Test`): banco V10 populado (com
  conversões de crédito legado) → V11 preservando todos os dados; tabelas
  novas nascem vazias; nenhuma transação antiga nasce marcada como
  importada; constraints e índices únicos parciais válidos.

### Recorrentes e previsão

- **Calculadora** (`RecurrenceCalculatorTest`): sequência semanal ancorada;
  dia 31 mensal em fevereiro (bissexto e não bissexto) voltando a 31 em março;
  29/02 anual; fronteiras inclusivas de início/fim; pausado sem ocorrências;
  nenhuma ocorrência antes do início.
- **Materialização em conta** (`RecurringMaterializationTest`): receita e
  despesa com valor/categoria/conta exatos e rastreabilidade; repetição não
  duplica; conta arquivada e destino somente-planejamento falham com erro de
  negócio; retry após falha; estorno restaura o saldo exatamente uma vez e é
  terminal; edição da definição não reescreve histórico; isolamento entre
  usuários em toda a família de mutações.
- **Materialização no cartão** (`RecurringCardMaterializationTest`): compra
  real com parcelas pelo alocador existente na fatura do ciclo correto; limite
  insuficiente falha sem artefato parcial (sem compra órfã, sem parcela, sem
  mutação de fatura) e permanece re-executável; estorno usa o cancelamento do
  domínio de cartões.
- **Processamento** (`RecurringProcessingTest`): process-due materializa tudo
  que venceu (catch-up desde o início), segunda execução não duplica; pausa
  interrompe; ocorrência pulada não regenera; **concorrência real** — dois
  processadores com `CountDownLatch` sobre o mesmo banco não criam dois
  artefatos (constraint de identidade + lock).
- **Trava do recorrente** (`OccurrenceBillLockTest`): com duas transações reais,
  execução e edição (fim, pausa) esperam uma pela outra, `process-due` lança os
  demais enquanto um é editado, a execução automática obedece à pausa, à troca
  para manual, à nova data e ao novo início da automação gravados enquanto
  esperava, não refaz o que falhou nesse intervalo, e pedidos de outro usuário
  respondem 404 sem esperar pela trava.
- **Ocorrência movida e fim** (`OccurrenceEndedBillTest`, relógio controlado):
  recorrente encerrado não lança ocorrência movida (conta e cartão, pelo serviço
  e por `process-due`), nem por execução manual; pular e reativar, ou pausar e
  retomar, não a traz de volta; agendada até o fim e movida para depois lança no
  dia novo; antecipada lança uma vez; tirar ou adiar o fim a devolve; horizonte
  da automação; listas de próximos, previsão e `nextDueDate` acompanham movidas,
  puladas e lançadas. Uma linha `FAILED` depois do fim sai de
  `failedOccurrences` (recorrente e painel) e volta sem o fim; na data do fim,
  continua contada. A resposta de cada ocorrência diz se ela é posterior ao
  fim (`afterEnd`); no web, `features/commitments/occurrences-ended.test.tsx`
  cobre o texto, as ações retiradas e as que continuam.
- **Forecast** (`ForecastApiIntegrationTest`): saldo de abertura; transações
  futuras reais; recorrentes projetados; fatura corrente e futura no
  vencimento; compra recorrente projetada no ciclo real; pagamento parcial
  reduz a projeção e estorno a restaura; ocorrência materializada substitui a
  projeção; pulada/estornada excluídas; fluxos sem conta separados; primeira
  data negativa; filtro por conta; validação do horizonte máximo.
- **Eventos** (`DueEventApiIntegrationTest`): vencido/vence hoje/em breve,
  falha de execução, caixa insuficiente projetado; validação de range e
  isolamento entre usuários.
- **Contas pendentes na previsão** (`ForecastPendingBillsTest`): vencimento
  real, situação e data agendada de cada evento; saldo provisório quando já há
  lançamento igual, por moeda; parcelas no vencimento da fatura salva.
- **Listas de próximos** (`UpcomingOccurrencesTest`): resolvidas saem e
  pendentes (inclusive com falha) ficam; reagendada na data efetiva, na lista e
  no dashboard; isolamento entre usuários. A pagar e a receber saem separados,
  nunca somados (`CommitmentApiIntegrationTest`; `upcoming-totals.test.tsx` em
  Recorrentes, onde o total a pagar aparece como "A vencer"; o do Resumo do mês
  só confere que a tela não mostra próximos compromissos).
- **Eventos de reagendadas** (`DueEventMovedOccurrenceTest`): o período segue a
  data efetiva (entra, sai e respeita os limites), e a antecipada para antes
  dele continua se a data agendada estiver dentro; um evento só, com ID na data
  agendada; inativas, agendadas depois do encerramento, resolvidas e de outro
  usuário não aparecem. A previsão também ignora as agendadas depois do
  encerramento.
- **Notificações de reagendadas** (`NotificationMovedOccurrenceTest`): o sync
  avisa a conta trazida para a janela, mantém a mesma linha ao mover de novo, a
  resolve quando é adiada para depois dela e a mantém quando é antecipada para
  antes.
- **Notificações de risco de caixa** (`NotificationCashRiskRolloverTest`, com as
  regras da linha em `NotificationTest`): o sync em dias diferentes mantém o
  aviso lido, dispensado ou adiado enquanto o saldo segue negativo.
- **Migração** (`MigrationFromPopulatedV8Test`): banco V8 populado → V9
  preservando todos os dados; legados migram `MANUAL`/`PROJECTION_ONLY` (nunca
  auto-executam); constraints e FKs de posse do V9 válidas.

- **Saldo até hoje** (`AccountBalanceDateTest`, relógio controlado): lançamento de
  amanhã fora do saldo (conta, visão geral, painel, "Posso comprar isso?" e
  abertura da previsão) e uma vez na previsão; o de hoje dentro; transferência
  (despesa e receita) só a partir da data; cada moeda com o seu saldo; ao virar o
  dia, o lançamento entra sem nenhuma escrita.
- **Pagamento de fatura com data futura** (`AccountBalanceFuturePaymentTest`,
  relógio controlado): o dinheiro sai do saldo no dia do pagamento, não antes; a
  fatura fica paga e o limite livre na hora; até lá, um só evento na previsão.
- **"Compra viável" e os próximos dias** (`InsightWishlistUpcomingExpensesTest`):
  o insight desconta o que já está lançado, como "Posso comprar isso?"; receita de
  hoje cobre a despesa, a do dia seguinte não; fora de 30 dias, de outro usuário
  ou transferência própria não mudam nada; moeda sem cotação, cotação antiga ou
  defasada nos lançamentos futuros.
- **O que "Compra viável" e "Posso comprar isso?" não contam**
  (`PurchaseAnalysisUncountedBillsTest`, datas relativas ao relógio): conta
  prevista, fatura aberta sem conta pagadora, conta atrasada e lançamento futuro
  sem conta entram uma vez cada; lançamento com conta e pagamento de fatura não;
  o dia 30 conta e o 31 não; só receita não gera texto; um total por moeda, a
  base primeiro; o aviso é o último em `BUY_CASH`, `BUY_INSTALLMENT` e `WAIT`;
  veredito e valores não mudam; outro usuário não muda nada; insight e análise
  dizem o mesmo valor e data; a previsão é lida uma vez por pedido e nenhuma
  quando não há texto. Transferência entre contas próprias com os dois lados
  ainda previstos não é dita, na análise nem no insight; o mesmo par com outra
  forma de pagamento, uma ponta só ou as duas pontas na mesma conta são ditos; ao
  lado de uma conta real de mesmo valor e dia, só a conta real é dita. Com a
  entrada já lançada na outra conta, a saída prevista é dita, e essa entrada não
  cancela uma segunda saída igual quando só há um par ainda previsto; com a saída
  já lançada e a entrada prevista, nada é dito. Em
  `PurchaseAnalysisUpcomingExpensesTest`, o lançamento sem conta só acrescenta
  esse aviso.

- `PurchaseAnalysisEngineTest` fixa a data de referência (2026-07-15) e cobre os
  cenários críticos: à vista mais barato e seguro; à vista violando a reserva;
  parcelado sem juros vencendo à vista com taxa positiva; parcela acima da sobra;
  parcela estourando o teto da renda; `WAIT` com estimativa de meses; ausência de
  histórico; empate preferindo à vista; frete invertendo a opção preferida.
- `PresentValueTest` valida o PV puro, inclusive taxa zero e arredondamento.
- Fronteiras cobertas de propósito: dia 31 em meses curtos e ano bissexto
  (`RecurrenceCalculatorTest`), tolerância exata de reconciliação de parcelas
  (`OptionReconciliationBoundaryTest`), médias com histórico parcial e exclusão
  do mês corrente (`FinancialContextServiceTest`), datas alvo no mês corrente e
  no passado (`GoalContributionEdgeTest`), despesas de outros meses fora do
  consumo do orçamento.

## Frontend (`apps/web`)

```bash
npm run test         # Vitest
npm run typecheck    # tsc -b
npm run lint         # oxlint
```

Um arquivo CSS alterado faz `npm run test -- --changed <base>` rodar todos os testes web.

Testes de comportamento, não de snapshot: `formatDate/formatMonth/formatPercent`
(inclusive imunidade a timezone), `<Money>` com moeda obrigatória (BRL, USD sem
`R$`, JPY sem centavos), `parseMoneyInput` pt-BR, `ApiError`/`NetworkError`,
associação label/erro do `FormField`, navegação do `MonthPicker`, retry do
`ErrorState`; formulário recorrente (campos condicionais por cadência e
destino, sem `CREDIT` genérico, validação de destino, submit completo),
rótulos pt-BR de status de ocorrência, invalidação de queries após
materialização; página de previsão (KPIs, alerta de saldo negativo, fluxos sem
conta, rótulos de fonte por evento, link para fatura, estado vazio); a
experiência de importação de extratos (`statement-imports.test.tsx` e
`statement-imports-currency.test.tsx`, o segundo cobrindo apresentação de moeda:
CSV em BRL e em USD, valores nunca renderizados na moeda errada, CAD e AUD
distinguíveis de outros dólares, iene sem centavos, valor ausente como travessão e
não zero, duplicata comparada na moeda da transação casada, totais na moeda do
lote, as quatro explicações de origem com texto genuinamente diferente,
consentimento começando desmarcado e bloqueando a confirmação com motivo,
consentimento descartado ao trocar de conta, recusa de troca nomeando as duas
moedas, e uma guarda que falha se o nome `formatBRL` (função já removida)
reaparecer em qualquer componente de produção da feature) — texto de privacidade no upload, mapeamento CSV com débito/crédito e delimitador,
renderização da prévia e de linhas inválidas, sugestão e correção de
categoria com salvar-como-regra, revisão de duplicata lado a lado com
duplicata exata bloqueada e possível duplicata com override explícito,
inclusão/exclusão em lote, bloqueio de confirmação, resultado parcial,
retentativa, histórico, confirmação de desfazer e bloqueio, invalidação de
queries, nomes acessíveis; a importação esperando todo salvamento de linha e de
conta, e a linha recusada ficando na tela pelo nome. As recusas das regras de
categoria ficam em `category-rule-refusals.test.tsx`: resposta depois de fechar
o diálogo (X e Escape; criar, salvar, ativar e excluir), cada recusa presa à sua
regra, duas recusas ao mesmo tempo e a resposta atrasada que não fecha nem
renomeia o formulário de outra regra.

Escritas de dinheiro (`singleFlight.test.tsx`): dois envios no mesmo instante fazem um pedido só, e a resposta, a recusa ou a queda liberam o próximo.
Na tela da fatura (`invoice-payment-presses.test.tsx`): o diálogo de pagamento sob cliques repetidos e a pergunta de estorno com valor, data e conta.

A confirmação de registro compartilhada (`useRecordConfirmation.test.tsx`) cobre
o diálogo ocupado só para o registro enviado, a recusa que chega depois de
fechar e fica presa ao seu registro, e o lugar dessas recusas numa lista.

O Resumo do mês é coberto por `month-summary.test.tsx` (frase, tabela, troca de
mês, ano seguinte e foco) e `month-picture.test.tsx` (barras, mês negativo, zero,
sem lançamento e sem cotação).

A edição offline de um item já salvo no servidor
(`wishlist-item-queued-edit.test.tsx`, fila e replay reais) cobre a página e o
formulário partindo da edição pendente, o campo limpo que continua limpo, a
recusa nomeada como `Conflito` ou `Falha`, o descarte que volta aos valores do
servidor e a opção ainda na fila depois que o item foi enviado. Em
`open-form-sync-local-id.test.tsx`, a edição de observação aberta durante o envio
salva o vínculo com o id do servidor. Em `OfflineSyncPage.test.tsx`, o diálogo de
uma edição ou exclusão já enviada só informa, com um botão, e não descarta nada,
mesmo quando a recusa chega com ele aberto.

O preço digitado ligado a uma opção na fila que é descartada (`untie.test.ts`,
fila e replay reais) cobre o vínculo salvo que se mantém, a observação nova que
não fica presa nem some e a dependência da criação que substitui uma recusada.
Com um servidor falso idempotente, cobre também a observação enviada e sem
resposta, inclusive com a opção recusada no reenvio, e sequências aleatórias com
semente fixa: cada preço digitado fica no servidor uma única vez.
`discard-tied-option.test.tsx` cobre o texto do descarte e o aviso na linha;
`option-delete-dialog.test.tsx`, o aviso ao excluir uma opção na fila, com
observação enviada ou não.
`open-forms-local-id.test.tsx` salva, exclui e aporta, pelo id do servidor, o que
estava aberto durante o envio, e `budgets-refused-edit.test.tsx` fixa que um limite recusado
deixa de cobrir a linha depois de outro aceito.

O clique numa notificação do Windows (`notificationClick.test.tsx`) cobre a
sessão que a criou, que abre a página e marca como lida, e qualquer outra, até a
mesma conta que entrou de novo: a janela só vem para a frente e o aviso fecha.
A cópia offline deixada pela 1.1.0 (`olderCopy.test.tsx`) é atualizada sem perder
mudança da fila, cada pendente é enviada uma única vez, uma atualização que falha
deixa o registro como estava e uma sincronização que termina no meio não é
desfeita.

Os formulários de conta (`auth.test.tsx` e `profile.test.tsx`: login, cadastro,
recuperação, nome, senha e código de recuperação) mantêm o foco do teclado no
botão durante o pedido: ele fica com `aria-disabled`, não `disabled`, e um segundo
envio não sai.

O contrato visual (`foundation-css.test.ts`) lê o front matter de
`docs/design/DESIGN.md` e exige que cada token de cor da folha de estilo esteja
nele com o mesmo valor, nos dois temas, além dos raios, do espaçamento e dos
tamanhos de tipo. Também mede os contrastes de texto (4,5:1), de controles e de
séries (3:1), com pisos declarados para as marcas de categoria, e confere que
toda animação e transição vive dentro de `prefers-reduced-motion: no-preference`.

## E2E (`apps/web/e2e`)

A suíte grava dados (registra usuários e altera transações via `docker exec`),
então roda contra um Postgres **descartável**, nunca contra o banco de
desenvolvimento do `docker-compose.yml`:

```bash
# 1. Banco descartável numa porta livre
docker run -d --name finora-e2e-<id> -p <porta livre>:5432 \
  -e POSTGRES_DB=finora -e POSTGRES_USER=finora -e POSTGRES_PASSWORD=finora_dev \
  postgres:16.6-alpine

# 2. API (em apps/api) apontando para esse banco e aceitando a origem do preview
FINORA_DB_URL=jdbc:postgresql://localhost:<porta>/finora \
FINORA_CORS_ALLOWED_ORIGINS=http://localhost:4173 ./mvnw.cmd spring-boot:run

# 3. Suíte (em apps/web), com a API em :8080
FINORA_PG_CONTAINER=finora-e2e-<id> npm run e2e

# 4. Ao terminar, remover o banco
docker stop finora-e2e-<id>
docker rm finora-e2e-<id>
```

A senha `finora_dev` é o default de desenvolvimento da API (`application.yml`);
com outra senha, passe também `FINORA_DB_PASSWORD`.
O CI sobe a API com `FINORA_RECURRING_AUTO_PROCESSING_ENABLED` e
`FINORA_NOTIFICATIONS_AUTO_SYNC_ENABLED` em `false`, para os jobs agendados não disputarem com os testes.

Variáveis lidas pela suíte (`apps/web/e2e/env.ts` e `apps/web/e2e/pg.ts`):

| Variável | Padrão | Efeito |
| --- | --- | --- |
| `FINORA_API_URL` | `http://localhost:8080` | origem da API usada pelos specs e pelo proxy do preview |
| `FINORA_WEB_PORT` | `4173` | porta do preview de produção (`--strictPort`: porta ocupada falha, não muda de porta) |
| `FINORA_PG_CONTAINER` | nenhum | container PostgreSQL em que `legacy-conversions.spec.ts` e `visual-qa.spec.ts` forjam linhas via `docker exec` |

`FINORA_PG_CONTAINER` é **obrigatória localmente**: sem ela esses dois specs
falham com um erro, em vez de adivinhar um container. Só no CI (`CI` definida) a
suíte descobre o container de serviço pela imagem. Para rodar contra outro banco,
nomeie o container explicitamente.

A suíte roda contra o **preview de produção** (por padrão em `:4173`), não contra
o dev server em `:5173`. A API precisa aceitar essa origem
(`FINORA_CORS_ALLOWED_ORIGINS`, com a mesma porta do preview), ou toda requisição
não-GET do navegador volta `403 Invalid CORS request` e os cenários falham no
cadastro. O CI já faz isso (`.github/workflows/ci.yml`); localmente é fácil subir
a API com o default de desenvolvimento e interpretar a falha como defeito do
produto.

### Segunda execução em paralelo

Cada execução precisa do seu próprio banco, da sua API, do seu preview e do seu
**próprio checkout** (por exemplo, um `git worktree add` separado): duas execuções
no mesmo checkout compartilham `apps/web/dist`, `apps/web/test-results` e
`apps/api/target`, e o build ou a limpeza de uma derruba a outra de forma
intermitente. Use também portas e nomes distintos (exemplo: segunda execução com
banco em `55440`, API em `:8081` e preview em `:4174`):

```bash
# 1. Banco descartável próprio
docker run -d --name finora-e2e-<id2> -p 55440:5432 \
  -e POSTGRES_DB=finora -e POSTGRES_USER=finora -e POSTGRES_PASSWORD=finora_dev \
  postgres:16.6-alpine

# 2. API própria (em apps/api): porta, banco e origem do preview desta execução
FINORA_API_PORT=8081 \
FINORA_DB_URL=jdbc:postgresql://localhost:55440/finora \
FINORA_CORS_ALLOWED_ORIGINS=http://localhost:4174 ./mvnw.cmd spring-boot:run

# 3. Suíte (em apps/web) apontando para a API, a porta e o container desta execução
FINORA_API_URL=http://localhost:8081 \
FINORA_WEB_PORT=4174 \
FINORA_PG_CONTAINER=finora-e2e-<id2> npm run e2e

# 4. Ao terminar, remover o banco
docker stop finora-e2e-<id2>
docker rm finora-e2e-<id2>
```

Risco residual: uma API iniciada sem `FINORA_DB_URL` usa o banco de
desenvolvimento por padrão; confira sempre a variável antes de subir a API.

Em `offline-sync.spec.ts`, todos os blocos registram os erros do navegador
(`e2e/browser-errors.ts`): um teste que falha, mesmo por causa de um `beforeAll`,
anexa `browser-errors.txt` com os erros de console, os erros de página e as
requisições que falharam. Cada linha diz a origem (`página 2.1` é a primeira página
do segundo contexto), e `--- começa:` marca onde cada teste começa.

Isolamento por identidade: cada cenário **registra um usuário único** (nome de
usuário de até 32 caracteres, gerado por `uniqueIdentity`) via UI, passando pelo
passo do código de recuperação, então enxerga apenas os próprios dados — não há mais limpeza
global destrutiva por API aberta (que seria um bypass de posse). Cenários: registrar
e entrar no app; registrar receita/despesa e conferir lista + dashboard; orçamento
com consumo/estado e prevenção de duplicidade; planejar compra com opções à
vista/parcelada e conferir recomendação; **cartões** (criar cartão; compra à vista
e parcelada com fatura/limite corretos; pagar fatura total e parcial com saldo
reduzido uma única vez; estorno; execução de wishlist no cartão sem duplicar;
crédito legado preservado e novo crédito genérico redirecionado; fluxo mobile a
390px); **isolamento entre usuários** (B não vê os
dados de A pela UI nem por ID direto na API, e sua análise de compra é inacessível);
**ciclo de sessão** (expiração leva ao login e permite reentrar; troca de senha
mantém a sessão atual e permite login com a nova); **recuperação de conta**
(`account-recovery.spec.ts`: esqueci a senha com o código guardado, senha nova
entrando, código novo mostrado uma vez e o antigo recusado; código em minúsculas
e com espaços; código errado recusado); navegação e autenticação mobile
(390px: registro, drawer, criar transação, menu de usuário, logout);
**sincronização offline** (`offline-sync.spec.ts`, 29 jornadas: criar offline sem
nenhuma requisição sair do navegador, indicador do shell, aviso de totais
desatualizados, cofre bloqueado sem replay, recarregar preservando a fila
criptografada, sincronizar exatamente uma vez, resposta perdida sem duplicar,
criar-e-excluir sem escrita no servidor, orçamento e meta offline, aporte e
cartões bloqueados, saída com pendências exigindo decisão, descarte confirmado
removendo o cofre, item de desejo criado offline visível como pendente, opção de
compra nomeando um item que só existe na fila, observação de preço nomeando essa
opção, a cadeia inteira sincronizando na ordem de dependência, conflito com
comparação legível, aplicar-local com confirmação, manter-servidor sem enviar
nada, falha permanente acionável, falha temporária reenviada com a mesma
identidade, duas abas do mesmo dono sem duplicar o efeito, isolamento entre donos
e a central a 390px);
**recorrentes** (criar despesa e receita recorrentes; preview de ocorrências;
executar manualmente com estorno exato e terminal; pular/reativar/reagendar
mantendo a identidade; "Processar vencidos" idempotente — segunda execução não
muda saldo; compra recorrente parcelada na fatura correta; falha por limite
visível e re-executável após corrigir a causa; isolamento entre usuários);
**previsão** (recorrentes projetados; caixa de cartão aplicado na data de
vencimento da fatura — provado que todo evento projetado de cartão cai no dia
de vencimento, nunca na data da compra; alerta de saldo negativo; fluxos sem
conta; ocorrência materializada substitui a projeção sem contagem dupla;
jornada mobile de recorrentes e previsão);
**conversão de crédito legado** (inventário com filtros; assistente completo com
cronograma determinístico e conversão sem contagem dupla — verificado no
dashboard antes/depois; retentativa idempotente devolvendo a mesma conversão;
parcelamento em três faturas com alocação conferida; limite insuficiente
bloqueando a confirmação; estorno com motivo restaurando a origem e bloqueio
após pagamento concluído; lote com sucesso e falha convivendo e retentativa só
das falhas; mapeamento de recorrente legado sem retroativos; isolamento entre
usuários; e o fluxo principal completo a 390px — fontes legadas são forjadas
via SQL no contêiner, exatamente como a migração V7 as criou);
**moeda na importação de extratos** (`statement-import-currency.spec.ts`, 12
jornadas: CSV em BRL sem regressão; CSV em USD declarando a moeda de destino,
importando em dólar e nunca exibindo `R$`; CSV em iene sem decimais cuja linha
fracionada não pode ser confirmada até ser corrigida; OFX declarando a moeda da
conta sem pedir nada; declaração divergente recusada sem lote nem transação;
moeda fora do catálogo recusada; OFX sem declaração que pré-visualiza, bloqueia a
confirmação, importa uma vez após o consentimento e não duplica ao repetir; troca
de conta de um lote suposto movendo a suposição e descartando o consentimento;
lote com moeda declarada que não pode ir para outra moeda, com o destino anterior
intacto; revisão de duplicidade, categorias e desfazer funcionando numa importação
estrangeira; conta de outro dono inacessível sem vazar moeda; e OFX malicioso que
declara moeda por entidade ainda rejeitado) e a matriz visual dedicada
(`statement-import-currency-visual.spec.ts`, três estados × quatro viewports ×
dois temas = 24 capturas, cada uma com rota, lote, dono, moeda, procedência,
viewport, tema, ausência de skeleton, transições assentadas, ausência de rolagem
horizontal e de explicação cortada afirmados **antes** do disparo);
**moeda nas notificações** (`notifications-currency.spec.ts`, 11 jornadas:
notificação em reais sem regressão; recorrente em dólar que nunca exibe `R$`;
recorrente em iene sem centavos inventados; fatura de cartão em dólar anunciada
na moeda do cartão; reais e dólares ficando negativos ao mesmo tempo gerando dois
alertas independentes, com valores próprios, sem soma entre moedas e com
resolução independente; dono só em dólar cuja moeda base é real recebendo risco
em dólar; entrega privada que não revela nem valor nem moeda nem `sourceKey`,
enquanto a caixa autenticada mantém os dois e o item continua não lido; entrega
divulgada desenhada em dólar com `tag` de `id:revisão`; entrega privada com corpo
genérico e sem denominação nenhuma; id de outro dono respondendo 404; e ações de
ciclo de vida sobre uma notificação estrangeira — a API do navegador é o único
limite dublado, porque o Chromium sob Playwright não levanta a interface nativa
de forma determinística, e o lado servidor da reivindicação é exercido pela API
real em todos os casos) e a matriz visual dedicada
(`notifications-currency-visual.spec.ts`, quatro estados × quatro viewports ×
dois temas = 32 capturas: central em reais, moeda estrangeira, iene sem centavos
e risco de caixa em duas moedas, cada uma com rota, tema, viewport, títulos,
valores na moeda certa, severidade em texto, ausência de `R$` nos estados
estrangeiros, ausência de centavo de iene, exatamente dois riscos no estado misto
sem nenhuma soma entre moedas, nomes acessíveis das ações, ausência de rolagem
horizontal e de texto cortado afirmados **antes** do disparo);
**importação de extratos** (`statement-imports.spec.ts`: jornada CSV completa
com mapeamento, categorização, efeito contábil e reenvio idempotente
detectando duplicatas; colunas separadas de débito/crédito; possível
duplicata contra transação manual exigindo override explícito; correção de
categoria salva como regra e reaproveitada em outra conta; OFX XML, OFX
malformado bloqueado com mensagem segura e fatura de cartão redirecionada
para Cartões; falha parcial retentável até tudo importar; desfazer item e
lote preservando o ledger de auditoria; isolamento entre usuários; e o fluxo
CSV principal completo a 390px — arquivos sintéticos em memória, datas
fixas em 2026-06, sem dados bancários reais).
**insights e moedas** (`insights-multi-currency.spec.ts`, 14 jornadas: um mês
inteiramente em reais mantendo crescimento de gastos, categoria dominante,
peso dos compromissos e viabilidade de compra; uma fatura vencida em dólares e
um cartão em ienes anunciados na própria moeda, sem centavos inventados e sem
símbolo de real em lugar nenhum do painel; gastos mistos suprimindo crescimento
e dominância enquanto o alerta nativo de fatura permanece ao lado, com **uma**
explicação de cobertura; compromisso estrangeiro, meta em dólar e item
estrangeiro cada um suprimindo a sua regra; caixa misto impedindo a viabilidade;
conta vazia sem aviso nenhum; dados estrangeiros de outra pessoa não produzindo
nem suprimindo nada; e o contrato conferido diretamente na API — todo valor com
moeda, nenhum código de regra na tela);

**análise de compra e moedas** (`purchase-analysis-multi-currency.spec.ts`,
11 jornadas: contexto completo em reais recomendando comprar à vista; o mesmo
contexto recomendando parcelado quando o à vista fura a reserva; nenhuma opção
segura ainda virando aguardar; usuário sem histórico nenhum recebendo a análise
de caixa com aviso — não indisponibilidade; item estrangeiro devolvendo o estado
indisponível sem `Comprar à vista`, `Comprar parcelado`, `Aguardar`, badge de
segurança, premissas ou comparação de opções, com as opções e o histórico de
preços continuando visíveis e operáveis pelo teclado; saldo, histórico e
compromisso recorrente estrangeiros bloqueando cada um por si; rótulos separando
`USD`, `CAD` e `AUD`; uma análise em ienes sem centavos inventados; e o item de
outra pessoa devolvendo 404 pela API e nada pela UI). As asserções de ausência
usam `toHaveCount(0)` sobre roles e texto exato, então um veredito escondido
visualmente ainda reprovaria.

**câmbio e relatórios** (jornadas de navegador contra a API real; as cotações são
sempre semeadas por `POST /api/exchange-rates`): `exchange-rates.spec.ts` (10
jornadas: primeira cotação, navegação, recusas junto do campo, lista com filtro e
paginação, edição só da taxa, conflito de versão, exclusão confirmada e a importação
de CSV com pré-visualização, substituição e recusa de arquivo); `dashboard-converted.spec.ts`
(2: saldo convertido com a taxa e usuário só em reais sem nota); `budgets-converted.spec.ts`
(5: consumo convertido, cotação de mais de 30 dias sem veredito nem selo verde, dia sem
cotação, cotação de outro usuário e selo mantido em reais); `purchase-analysis-converted.spec.ts`
(6: cotação de hoje, mesma resposta na API e na tela, 12 dias, 40 dias, sem cotação e
cotação de outro usuário); `insights-converted.spec.ts` (3: meta e item em dólar, 8 a
30 dias e 31 dias); `annual-report.spec.ts` (6: sem e com cotação, CSV com e sem
cotação, ano vazio, posse e navegação); `data-export.spec.ts` (7) e o fechamento
`fx-closing.spec.ts` (1 jornada em 8 passos, descrita em "Câmbio e relatórios: mapa
RF -> teste"). Os specs de câmbio, relatório e exportação, exceto `budgets-converted`,
`insights-converted` e o fechamento, têm um bloco `visual` que só roda com
`VISUAL_QA=1`; as capturas ficam fora do Git.

As datas dos cenários recorrentes são calculadas por offset a partir de hoje —
as asserções derivam dos mesmos offsets, então o resultado independe do dia de
execução. Localizadores acessíveis (roles e labels), sem seletores CSS frágeis.

### Início (primeira tela)

`src/features/home/home.test.tsx` cobre cada resposta, o desfazer, os erros, o
saldo provisório, a cotação em falta, a previsão que falha, a conta vazia, as
linhas que abrem uma de cada vez, o foco, os lançamentos anteriores, a compra
parcelada no cartão e o pagamento cuja resposta se perdeu. Cobre também os
números depois de uma resposta (leituras atrasadas, fora de ordem ou que falham:
o valor antigo não passa por atual, no saldo, na previsão e no sino) e a linha
das atrasadas com e sem `lateCount` e `lateTotal`. Cobre ainda o que protege os
registros: resposta recusada (4xx) não vira resposta perdida e não oferece
"Desfazer"; cada lançamento parecido é perguntado antes de oferecer o lançamento, inclusive
o salvo depois da primeira leitura (a lista é relida a cada previsão nova);
nada é lançado nem pago com a previsão sendo relida ou com a releitura falhada;
a linha de anotar avisa quando não dá para confirmar se salvou, não envia moeda
em "Sem conta" e não apaga o que foi digitado durante o envio; e a fatura paga em
parte só oferece o que falta. E cobre o que a tela pode afirmar: saldo zero ou
negativo, conta ativa nenhuma ou ainda não lida, "provisório" na segunda moeda,
lançamentos carregando, não carregados ou desatualizados (inclusive o terceiro
mês da janela e o mês com mais de uma página), e a releitura que falha sem que
nada tenha mudado (os números ficam, com aviso) ou depois de uma mudança (não
aparecem). Cobre também que nenhuma linha afirma um fato com `/accounts`,
`/dashboard` ou `/forecast` sem resposta, e para onde vai o foco quando a própria
resposta substitui o botão apertado ("Conferir de novo", "Tentar novamente"), sem
tirá-lo de quem já seguiu adiante. `e2e/home.spec.ts` mede a
primeira tela de 390×844 (saldo, menor saldo, contas fechadas e a linha de
anotar inteira), paga uma fatura atrasada e lança uma conta atrasada e desfaz as
duas, confere que um saldo de nove dígitos, em reais ou em outra moeda, cabe em
390 px e em 320 px com texto a 200% (no cabeçalho do Início; o cabeçalho do
aplicativo não entra nessa medida), confere alvos de 44 px e ausência de rolagem
horizontal em 390 e 320 px, percorre a tela pelo teclado e mede os espaços de
uma conta aberta. `e2e/home-visual.spec.ts` captura os estados, o cabeçalho com
a linha de anotar fora de vista e a rolagem da tela nova e do Resumo do mês com
`VISUAL_QA=1`, no navegador em pt-BR (`HOME_SHOTS_DIR` muda o destino), espera
as leituras voltarem antes da captura de uma conta lançada e conta as palavras
da primeira tela: no máximo 120 em 1440 e 92 em 390.

### Kit de interface

As peças de página (`Section`, `ListRow`, `Stat`, `Pagination`) têm testes
próprios em `src/components/*.test.tsx`, com e sem as propriedades opcionais, e
os estados de vazio, erro e carregamento em `components.test.tsx`.

`e2e/kit-isolation-visual.spec.ts` (só com `VISUAL_QA=1`, com os dados
inventados de `e2e/screens.ts` e sem API) confere que a página de Transações acompanha a troca de tema aberta e,
com `KIT_BASE_URL` apontando um build anterior, que o resto continua igual pixel
a pixel: as rotas carregadas fora de Transações, o cabeçalho sobre ela e um
diálogo de formulário de outra página. As páginas passam ao kit uma a uma; a que
passar sai da comparação. Os estados de vazio, erro e carregamento já são do kit
em todas, por isso as rotas comparadas têm dados em todas as listas.

### Capturas de tela (`npm run shots`)

Um comando só para fotografar as telas, sem API, sem servidor e sem porta: o
navegador é respondido com os arquivos de um build **já feito** em
`apps/web/dist` e com uma API de mentira, de dados inventados. O comando nunca
compila; sem `dist/index.html` ele para e pede o `npm run build`.

```bash
npm --prefix apps/web run build
npm --prefix apps/web run shots
npm --prefix apps/web run shots -- --workers 3
```

Há um teste por página, estado, tamanho (1000x700, 1280x800, 1920x1080) e tema
(claro e escuro), e o título diz os quatro: `transactions menu 1000x700 dark`.
A página carregada se chama `loaded`. Um estado sem cliques (o carregado, o de
erro e o vazio) é fotografado com a página inteira; um estado com cliques (menu,
diálogo, validação, recusa, foco pelo teclado) fotografa a janela, salvo quando
ele pede a página inteira (`whole`).
Cada página do `App.tsx` tem o estado carregado, inclusive `/` (`root`) e uma
rota desconhecida (`unknown-route`).

Além do carregado, os estados de entrada, perfil, avisos e relatórios são:

- entrada (`login`): validação, recusa e foco pelo teclado. A sessão expirada
  não é coberta: nenhum código do produto a define;
- cadastro (`register`): validação, recusa e código de recuperação;
- recuperação de senha (`forgot-password`): validação e recusa;
- perfil (`profile`): validação, recusa, salvo, sem código de recuperação,
  formulário do código e código exibido;
- avisos (`notifications`): filtro vazio, "Não lidas" vazio, erro, ações
  recusadas, mais de uma página e o painel do sino com avisos e vazio;
- relatório anual (`reports`): carregando, erro, ano sem lançamentos, todos os
  meses abertos, moeda estrangeira com as taxas usadas e a marca de cotação
  defasada (`foreign-stale`), cotação ausente e download recusado;
- resumo do mês (`month-summary`): carregando, erro, mês sem lançamentos,
  "Observações" aberto e com erro, erro na comparação dos seis meses, cotação
  ausente e aviso de código de recuperação (também no Início, `dashboard`).

O teste **falha** quando o texto exigido pelo estado não aparece (ou um passo
não acontece), quando o aplicativo faz uma chamada que a API de mentira não
conhece (a mensagem diz método e caminho), quando há um erro de página e quando
algo, na tela deste build:

- rola para o lado, a página ou o diálogo aberto (`sideways scroll`);
- tem o texto cortado na horizontal (`cut text`);
- fica fora da janela (`outside the window`);
- tem uma linha de texto pintada mais de 1 px além da lateral de um bloco que o
  contém, como o cartão, mesmo dentro da janela (`spills`).

Não são medidos o texto cortado para baixo (altura fixa, `line-clamp`) nem o
texto cortado dentro de um campo ou `select`.

A mensagem diz a página, o estado, qual dos quatro e o elemento. Ela vai numa
linha só, que é a que o relatório guarda.

**Nomes longos.** Cada estado de quem está com a sessão aberta e mostra dados
(fora os de erro, vazio, carregando e primeiro uso) tem mais um teste, só em
1000x700 claro, com o título terminado em `long-names`. Nele, todo texto que uma
pessoa digita (nomes, descrições, lojas, observações) começa como nos dados de
sempre e segue até o limite da API, uns sem nenhum espaço a mais e outros em
palavras. Um texto novo nos dados inventados precisa entrar em `PERSON_TEXTS`
(`screens.ts`), com o limite do campo. O teste da página carregada (`loaded`)
também exige um texto longo visível, para uma tela de erro não passar; as
páginas que não mostram texto digitado estão em `NO_TYPED_TEXT`, com o motivo.
Para rodar só eles:

```bash
npm --prefix apps/web run shots -- --grep long-names
```

O relatório deles é `report/long-names.md`, com os totais e os elementos, e com
os cortes que terminam em "…" à parte; eles não entram no `report.md`.

**As duas listas**, em `apps/web/e2e/screen-states.ts`, cada entrada com o
motivo:

- `ELLIPSIS`: os elementos que terminam um texto em "…" de propósito, por
  seletor CSS e nunca por página. Vale para todos os testes de captura. O corte
  só passa se o elemento casa com um seletor **e** termina mesmo em "…"
  (`text-overflow: ellipsis` ou `line-clamp`); qualquer outro corte falha.
- `KNOWN_FAULTS`: falhas de hoje aceitas por enquanto, por página, estado, qual
  dos quatro e elemento (escrito como a mensagem o nomeia). Vale só para os testes
  `long-names`. Uma falha listada que deixou de acontecer faz o teste falhar, e
  uma entrada de página e estado sem teste `long-names` para a execução. Está
  vazia.

Para escolher o que rodar, vale o filtro do próprio Playwright:

```bash
# um estado (o trecho é uma expressão regular sobre o título)
npm --prefix apps/web run shots -- -g "transactions menu 1000x700 dark"
# só o que falhou da última vez
npm --prefix apps/web run shots -- --last-failed
# um conjunto escolhido
npm --prefix apps/web run shots -- --test-list ../../lista.txt
```

No arquivo do `--test-list` vai uma linha por teste, com o título completo, e o
caminho do arquivo é lido a partir de `apps/web`:

```text
screens.spec.ts › transactions menu 1000x700 dark
screens.spec.ts › accounts loaded 1280x800 light
```

**Saída**, em `apps/web/qa-screenshots/screens/` (ignorado pelo Git):

- `after/<página>-<estado>-<L>x<A>-<tema>.png`: as capturas desta árvore;
- `before-<hash>/`: as capturas do outro build (abaixo);
- `report/report.md`: o resumo **desta execução**, também dito no console. Por
  captura: rolagem lateral da página e do diálogo aberto, texto cortado,
  elementos fora da janela, texto que passa do seu bloco, se o elemento com foco
  tem anel visível e a diferença para o antes. A rolagem, o corte, o que está
  fora da janela e o que passa do bloco falham o teste, como acima; o foco e a
  diferença são só para olhar. O relatório lista
  todo corte, inclusive os permitidos por `ELLIPSIS`. Quando nenhum teste roda
  (como em `--list`), o relatório anterior fica como está.

"Anel visível" é algo que o foco acrescenta: `outline`, `box-shadow`, borda ou
fundo do elemento (ou, em um campo, da moldura que o envolve) que não aparecem
no mesmo elemento sem foco. Uma sombra permanente não conta.

**Antes e depois.** `SHOTS_BEFORE` aponta a pasta de outro build (a que tem o
`index.html`), por caminho absoluto ou relativo à pasta de onde o comando é
chamado:

```powershell
$env:SHOTS_BEFORE = "C:\caminho\do\outro\dist"
npm --prefix apps/web run shots
Remove-Item Env:SHOTS_BEFORE
```

A captura "antes" é tirada uma vez para `before-<hash>` (o hash é o do
`index.html` daquele build) e reaproveitada enquanto o arquivo existir. O
relatório diz quantos pixels mudaram e onde; diferença não falha o teste. Com
tamanhos diferentes, ele informa os dois, compara a área comum e conta como
diferentes as linhas e colunas que só uma das imagens tem, sem realinhar o
conteúdo que se deslocou. Um estado que o build antigo não alcança aparece como
não comparado. Depois de mudar um estado, os dados inventados ou a forma de
fotografar, apague a pasta `before-*`: ela foi tirada com os anteriores.

**Para acrescentar um estado**, escreva uma entrada em
`apps/web/e2e/screen-states.ts`: página, nome do estado, caminho, `signedIn`
(só quando for `false`), `replies` com o que a API responde de diferente, por
método e caminho (`'GET /goals'`, com `status` quando for uma recusa, `hold`
para a chamada que fica sem resposta, no estado de carregamento), `steps`
com os cliques e `requires`, o texto que precisa estar visível no fim. Os
tamanhos e temas vêm sozinhos. Para um erro de leitura use um status 4xx: um
5xx é repetido pelo aplicativo antes de aparecer. Os dados comuns ficam em
`apps/web/e2e/screens.ts`, o mesmo arquivo usado por
`kit-isolation-visual.spec.ts`. Sem `VISUAL_QA` (a configuração de capturas o
define), `screens.spec.ts` não declara teste nenhum, e a suíte E2E não muda.

### QA visual

```bash
VISUAL_QA=1 npx playwright test e2e/visual-qa.spec.ts
```

Semeia dados demo determinísticos e captura os estados principais em
1440/1280/768/390px, claro e escuro, em `qa-screenshots/`
(ignorado pelo Git). Inclui a área recorrente e a previsão: lista de
recorrentes, formulário, histórico de ocorrências, ocorrência com falha,
diálogo de reagendamento, previsão com saldo negativo — desktop e mobile, claro e escuro.

Os estados de sincronização offline ficam separados no mesmo arquivo, porque
exigem cofre desbloqueado e navegador desconectado — condições sob as quais o
restante da suíte não pode rodar. São **quatro grupos por tema**, cada um com sua
própria conta e seu próprio contexto de navegador, rerodáveis isoladamente:

```powershell
$env:VISUAL_QA = "1"
npx playwright test e2e/visual-qa.spec.ts -g "sincronização offline"
npx playwright test e2e/visual-qa.spec.ts -g "estados de conflito \(dark\)"
Remove-Item Env:VISUAL_QA
```

| Grupo | Estados |
| --- | --- |
| base e pendentes | central vazia; linha pendente com descrição longa; exclusão pendente; item e opção criados offline; fila com dependências |
| ações destrutivas | cofre bloqueado com trabalho pendente; aviso de saída bloqueado; confirmação destrutiva final; aviso de saída com pendências conhecidas; descarte de uma alteração da fila |
| falhas | falha temporária; falha permanente com mensagem longa |
| conflito | conflito; comparação servidor/local aberta |

Os treze estados exigidos, mais o descarte de uma linha da fila, em quatro
viewports (1440, 1280, 768, 390) e dois temas: **112 capturas**.

A análise de compra tem a sua própria suíte, com os mesmos cuidados e uma conta
por cenário — os dois estados não cabem no mesmo usuário, porque a conta em euros
que torna a análise indisponível tornaria a outra indisponível também:

```powershell
$env:VISUAL_QA = "1"
npx playwright test e2e/purchase-analysis-visual.spec.ts
Remove-Item Env:VISUAL_QA
```

| Estado | O que precisa estar visível |
| --- | --- |
| `available` | recomendação, premissas, comparação de opções, valores com a moeda explícita |
| `exchange-rate-required` | explicação, moeda do item, moeda base, moedas a converter, motivos — e nenhum veredito, premissa ou badge |

Os insights têm a sua, com três estados — tudo comparável, um mês em dólares com
os agregados retidos, e um cartão em ienes:

```powershell
$env:VISUAL_QA = "1"
npx playwright test e2e/insights-visual.spec.ts
Remove-Item Env:VISUAL_QA
```

Três estados × quatro viewports × dois temas: **24 capturas**, em
`qa-screenshots/insights/`. Cada quadro confere, antes do disparo, que o estado é
o esperado: exatamente uma explicação de cobertura quando deve haver e nenhuma
quando não deve, nenhum agregado retido vazando de volta, nenhum valor ausente
virando zero, nenhum símbolo de real num valor estrangeiro e nenhum tooltip de
gráfico congelado por onde o ponteiro parou.

Dois estados × quatro viewports × dois temas: **16 capturas**, em
`qa-screenshots/purchase-analysis/`, com o estado, o viewport e o tema no nome do
arquivo. Além das checagens comuns, cada quadro confere a rota, o nome de
usuário autenticado, o nome do item, e — no estado indisponível — que nenhum
veredito, badge de segurança, bloco de premissas ou valor monetário chegou à tela.
Um zero disfarçado de valor ausente reprovaria pela mesma asserção.

Nada é fotografado no escuro. Antes de cada quadro o teste confere o tema no
documento renderizado (não a preferência armazenada), lê a largura de volta da
janela (não a assume do resize), exige o marcador do estado na tela, exige que
nenhum esqueleto reste e espera as animações terminarem em vez de dormir um
tempo fixo. Cada quadro também afirma que nem a página nem o diálogo aberto
rolam na horizontal — a falha que uma miniatura esconde melhor. Uma falha nomeia
o estado, o viewport e o tema.

A entrega de notificações acrescenta migração PostgreSQL populada V11→V12,
identidade estável de eventos, API/ownership/lifecycle, quatro testes reais de
corrência com threads e Testcontainers, scheduler em lotes, testes Vitest do
sino/painel/preferências/browser e 20 jornadas Playwright em
`notifications.spec.ts`. O QA visual inclui sino, painel, histórico e settings
nos quatro viewports e dois temas.

A moeda nas notificações acrescenta `NotificationCurrencyIntegrationTest`
(11 casos: moeda do compromisso em BRL/USD/JPY, moeda do cartão na fatura,
sincronização de fundo com o contexto de segurança limpo para um dono com
cartão — o caminho que o agendador usa, e que lançava
`AuthenticationCredentialsNotFoundException` antes do proprietário passar a ser
explícito —, risco
estrangeiro nunca rotulado com a moeda base, um risco de caixa por moeda com
resolução independente, privacidade da reivindicação nos dois sentidos com o
conjunto exato de campos afirmado, baseline que não reproduz o histórico herdado
mas ainda entrega a revisão seguinte, filtro de severidade e claim único,
imutabilidade da moeda do recorrente, e isolamento entre donos em todas as ações),
`NotificationTest` (8 casos de unidade sobre a própria linha: construção exige
moeda; classificação `UNCHANGED`/`UPDATED`/`REVISED`, inclusive uma fonte que
*desce* de tipo sem escalar e ainda assim precisa ser contada como alterada;
descasamento de moeda que retira o valor uma vez e depois é idempotente entre
sincronizações; volta à moeda armazenada que devolve o valor sem re-notificar;
escalada que ainda cancela o adiamento; e reativação preservando a denominação) e
`MigrationFromPopulatedV16Test` (PostgreSQL real a partir de um V16 populado:
reparo determinístico de compromisso e de fatura, linha órfã intocada, previsão
nunca rerrotulada, valor de previsão posterior à V15 retirado, valor anterior à
V15 preservado, linha de outro dono apontando para o mesmo id intocada, mapa de
sondagens idêntico antes e depois, e `ck_notifications_currency` revalidada).

```powershell
$env:VISUAL_QA = "1"
npx playwright test e2e/notifications-currency-visual.spec.ts
Remove-Item Env:VISUAL_QA
```

Quatro estados × quatro viewports × dois temas: **32 capturas**, em
`qa-screenshots/notifications-currency/`.

| Estado | O que precisa estar visível |
| --- | --- |
| `brl` | central inalterada, `R$ 1.250,00` e `R$ 189,90` |
| `estrangeira` | `US$ 1.200,00` e `US$ 82,40`, e nenhum `R$` na lista |
| `jpy` | `JP¥ 128.000` e `JP¥ 9.800`, sem decimais e sem `R$` |
| `mista` | exatamente dois riscos de caixa, `-R$ 400,00` e `-US$ 250,00`, e nenhum `650,00` |

## Câmbio e relatórios: mapa RF -> teste

Cada critério `FX:RF-01` a `FX:RF-20` da seção 3 de
[design/2026-12-08-cambio-e-relatorios.md](design/2026-12-08-cambio-e-relatorios.md)
com o teste que o prova nesta árvore. Todos os nomes foram conferidos no código;
onde o design nomeava outra classe, vale a que existe. Classes de API ficam em
`apps/api/src/test/java/com/finora/api/<pacote>/`; as de web em
`apps/web/src/`; os specs em `apps/web/e2e/`.

| RF | Requisito | API (JUnit) | Web (Vitest) e E2E (Playwright) |
| --- | --- | --- | --- |
| RF-01 | `POST` grava a cotação do dono e recusa taxa `<= 0`, mais de 10 casas, moedas iguais, moeda fora do catálogo e data futura pelo `Clock` | `ExchangeRateApiIntegrationTest`: `createsAManualRateOwnedByTheCaller`, `acceptsTheTenDecimalAndTheMaximumBoundaries`, `unsupportedCurrencyIsRefused`, `sameCurrencyPairIsRefused`, `zeroNegativeOverPreciseAndOverMaximumRatesAreRefused`, `aDateAfterTodayByTheClockIsRefused` | `exchange-rates.test.tsx` (registrar cotação: casas demais repassadas ao servidor, moeda não suportada como erro do formulário); E2E `exchange-rates.spec.ts` ("o servidor recusa data futura, mesmo par e data repetidos e moedas iguais, junto do campo") |
| RF-02 | no máximo 1 cotação por `(dono, de, para, data)`; a segunda recebe `EXCHANGE_RATE_DUPLICATE` | `ExchangeRateApiIntegrationTest`: `aSecondRateForTheSamePairAndDateIsADuplicate`, `anotherDateOrTheInversePairIsNotADuplicate`; `ExchangeRateRepositoryTest`: `aSecondRateForTheSameOwnerPairAndDateIsRefusedByTheDatabase`; `ExchangeRateServiceRaceTest`: `losingTheRaceOnTheUniqueConstraintIsADuplicateNotAnUnlabelledConflict`; `MigrationFromPopulatedV17Test` (pacote `exchangerate`): `uniqueIndexAllowsOneRatePerOwnerPairAndDateOnly`, `populatedV17GainsAnEmptyLedgerWithoutMovingAnyExistingValue` | E2E `exchange-rates.spec.ts` (mesmo par e data repetidos, no mesmo teste da RF-01) |
| RF-03 | usuário B recebe 404 em toda rota que cita um id de A e a lista de B não tem linha de A | `ExchangeRateOwnershipTest`: `foreignIdIsNotFoundOnGetPutAndDelete`, `attackAttemptsLeaveTheOwnersRowIntact`, `theOtherOwnersListHasNoRowsOfTheTitular`, `importNeverSeesOrTouchesTheOwnersRows`, `duplicateDetectionNeverCrossesOwners`; `ExchangeRateRepositoryTest`: `findByIdAndOwnerTreatsAnotherOwnersIdAsMissing` | E2E `fx-closing.spec.ts` (passo "outro usuário": lista vazia, 404 em `GET` e `PUT` do id de A, taxa de A intacta) |
| RF-04 | vale a cotação de maior `rate_date <= D`, nunca a posterior, e a data usada acompanha o resultado | `CurrencyConverterTest`: `usesTheQuotationOfTheExactDate`, `fallsBackToTheQuotationOfThePreviousDay`, `aWeekendGapUsesTheQuotationOfThreeDaysBefore`, `aQuotationAfterTheDateIsNeverUsedEvenWhenItIsTheOnlyOne`, `withoutAnyQuotationTheResultIsRateMissingCarryingThePairAndTheDate`, `aQuotationDatedTodayIsUsedAndTomorrowsIsNot`; `RateBookTest`: `latestOnOrBeforeReturnsTheNewestQuotationNotAfterTheDate` | n/a |
| RF-05 | arredonda às casas do destino, `HALF_UP` (JPY inteiro) | `CurrencyConverterTest`: `brlToJpyRoundsToWholeYen`, `usdToBrlRoundsToTwoDecimals`, `jpyOriginConvertsFromWholeYenToTwoDecimals`, `roundsHalfUpAtTheDestinationScale`, `negativeAmountsRoundHalfUpAwayFromZeroSymmetrically`, `usesTheFullTenDecimalsOfTheStoredRate`; `ConvertedAmountsTest`: `aYenIsNeverWidenedToTwoPlaces`, `halfIsRoundedUp`; `ExchangeRateConvertApiTest`: `aJpyDestinationIsAWholeNumberOfYen`, `aJpyOriginTakesWholeYenAndRoundsTheBrlResultToCents` | n/a |
| RF-06 | inversa com uma divisão e um arredondamento; cruzada pela base com 1 arredondamento final, nas 4 combinações de pernas | `CurrencyConverterTest`: `anInverseOnlyQuotationDividesOnceInsteadOfMultiplyingARoundedInverse`, `anInverseQuotationConvertsWithTheReciprocal`, `crossViaTheBaseWithTwoDirectLegs`, `crossViaTheBaseWithADirectThenAnInverseLeg`, `crossViaTheBaseWithAnInverseThenADirectLeg`, `crossViaTheBaseWithTwoInverseLegs`, `aCrossRoundsOnlyOnceAtTheEnd`, `whenDirectAndInverseShareTheNewestDateTheDirectOneWins`, `aCrossNeedsBothLegs`, `aPairWithTheBaseOnOneSideHasNoCrossPath` | n/a |
| RF-07 | sem cotação o resultado é `RATE_MISSING` tipado, nunca 1:1, zero ou o valor original; `PARTIAL` e `COMPLETE` por consumidor | `CurrencyConverterTest`: `rateMissingHasNoAmountToLeakAndTheConsumerSwitchNeedsNoDefault`; `ConvertedTotalTest`: `nothingConvertedAndSomethingMissingIsRateMissingWithANullAmount`, `someConvertedAndSomeMissingIsPartialWithANullAmount`, `nothingMissingIsCompleteAndKeepsTheSum`; por consumidor: `DashboardConvertedApiTest`: `withoutAQuotationTheTotalIsRateMissingWithNoAmountAndNoRatio`, `oneForeignCurrencyConvertedAndAnotherNotIsPartialWithNoAmount`; `BudgetConvertedApiTest`: `oneSpendDayWithoutARateBringsTheBudgetBackToIncomplete`; `InsightConvertedApiTest`: `aMonthWithoutAnyRateWithholdsGrowthAndDominanceAndNamesTheCurrency`, `aPartiallyConvertedMonthIsWithheldAndBlamesOnlyTheCurrencyWithoutARate`; `PurchaseAnalysisConvertedApiTest`: `withoutAnyRateTheAnalysisStaysExactlyAsUnavailableAsBefore`; `AnnualReportApiTest`: `withoutAnyQuotationTheConvertedHasNoAmountAndNamesTheMissingPair`, `aCurrencyWithAQuotationForOnlyPartOfItsDaysIsPartialInThatCell` | `converted-totals.test.tsx` (`CurrencyStat`/`CurrencyTotal`: "keeps the native amounts and links to the quotations when a rate is missing", "says a partial conversion is incomplete and still links to the quotations"); E2E `fx-closing.spec.ts` (contas, relatório com euro sem cotação, outro usuário), `dashboard-converted.spec.ts`, `budgets-converted.spec.ts`, `annual-report.spec.ts` |
| RF-08 | `GET /api/exchange-rates/convert` devolve 200 com `AVAILABLE` ou `RATE_MISSING`, a taxa e a data aplicada | `ExchangeRateConvertApiTest`: `convertsWithTheDirectRateOfTheDayAndReturnsTheRateAndItsDate`, `withoutAQuotationTheAnswerIsRateMissingAndCarriesNoValue`, `aQuotationOnlyInTheFutureIsRateMissingNotTheFutureRate`, e as validações (`aDateAfterTodayByTheClockIsRefused`, `sameCurrencyIsRefused`, `moreFractionDigitsThanTheOriginCurrencyHasIsRefused`) | n/a |
| RF-09 | os 10 campos `CurrencyTotals` do painel (e as contas) trazem `converted`; `savingsRate` e `expenseVariationPercent` saem com `COMPLETE`; só a chave `converted` é nova no JSON | `DashboardConvertedApiTest`: `incomeExpenseAndResultAreConvertedAtTheRateOfEachDay` (inclui `previousMonthExpense`, `savingsRate` e `expenseVariationPercent`), `accountBalancesAreConvertedAtTodaysQuotation`, `aCardSnapshotIsConvertedAtTodaysQuotation`, `cardExpenseIsConvertedAtTheLastDayOfTheReferenceMonthCappedAtToday`, `upcomingCommitmentsAreConvertedAtTodaysQuotation`, `theAccountsOverviewConvertsActiveAndArchivedTotalsSeparately`; `CurrencyTotalsTest`: `jsonKeepsEveryExistingKeyAndOnlyAddsConverted` | `converted-totals.test.tsx` (`DashboardPage with converted totals`); `accounts-converted.test.tsx`; E2E `dashboard-converted.spec.ts`, `fx-closing.spec.ts` (passos contas e painel) |
| RF-10 | orçamento com gasto em USD e cotação em todo dia de gasto sai de `INCOMPLETE`; 1 dia sem cotação volta | `BudgetConvertedApiTest`: `aForeignSpendWithARateOnEverySpendDayIsConvertedAndGetsAStatus`, `aConvertedSpendCanExceedTheLimit`, `oneSpendDayWithoutARateBringsTheBudgetBackToIncomplete`, `aCardInstallmentIsConvertedAtTheEndOfItsReferenceMonth` | `budgets-converted.test.tsx`; E2E `budgets-converted.spec.ts`, `fx-closing.spec.ts` (passo orçamentos) |
| RF-11 | análise de compra de item em USD com cotação do dia devolve veredito e cita taxa e data; sem cotação, `EXCHANGE_RATE_REQUIRED` | `PurchaseAnalysisConvertedApiTest`: `convertsTheItemAtTodaysRateAndKeepsBothCurrenciesApart` (`BUY_CASH`), `listsTheAppliedRateAndCitesItWithDateAndRateInPortuguese`, `withoutAnyRateTheAnalysisStaysExactlyAsUnavailableAsBefore`, `aRateDatedInTheFutureIsNeverUsed` | `analysis-converted.test.tsx` ("cites the applied rate with its date and age, in pt-BR"); E2E `purchase-analysis-converted.spec.ts`, `fx-closing.spec.ts` (passo análise de compra) |
| RF-12 | insights agregados rodam com operandos `COMPLETE` e ficam retidos em `aggregateCoverage` com `PARTIAL`/`RATE_MISSING` | `InsightConvertedApiTest`: `expenseGrowthAndDominanceAreComputedOnTheConvertedMonth`, `aDollarItemWithinTheCashIsAffordableInReais`, `aMonthWithoutAnyRateWithholdsGrowthAndDominanceAndNamesTheCurrency`, `aPartiallyConvertedMonthIsWithheldAndBlamesOnlyTheCurrencyWithoutARate`, `partiallyConvertedCashWithholdsAffordabilityAndBlamesOnlyTheMissingCurrency` | `insights-coverage.test.tsx`; E2E `insights-converted.spec.ts`, `fx-closing.spec.ts` (passo painel: "Compra viável" citando a taxa) |
| RF-13 | `GET /api/reports/annual` devolve 12 meses com `converted` por moeda e por categoria, somas nativas exatas, deriva documentada e `REPORT_YEAR_INVALID` fora de 2000..ano corrente | `AnnualReportApiTest`: `anEmptyYearHasTwelveMonthsWithNothingInThemAndACompleteZero`, `theNativeSumsOfTheCategoriesEqualTheTotalsExactlyPerCurrency` (3 moedas, 1 sem cotação), `eachCurrencyOfACategoryCarriesItsOwnConvertedTotalAndTheCategorySumsThem`, `aCreditAdjustmentWithoutACategoryLandsInTheSemCategoriaBucketAndTheSumsStayExact`, `theCellsMayDifferFromTheTotalsByGroupRounding` (caso numérico da deriva), `theYearIsTheSumOfTheTwelveRoundedMonthsNotAConversionOfTheYear`, `theMonthResultIsTheDifferenceOfTheTwoRoundedTotals`, `theYearResultFollowsTheWorstMonthAndListsNoRateEvenWhenTheYearIncomeConverted` (o resultado do ano é a soma dos doze resultados mensais, com o pior status e sem cotação listada, mesmo com a receita do ano convertida; falharia com `income − expense` do ano, que daria `PARTIAL` listando a cotação), `aYearOutsideTwoThousandAndTheCurrentYearIsRefusedWithAProblemDetail`, `theFirstAndTheLastAcceptedYearsAreServed` | `reports.test.tsx` ("mostra o ano, o resumo e a seção de cada mês com movimento", "mostra a nota fixa sobre a diferença de arredondamento por grupo", "um ano fora da faixa volta ao ano corrente"); E2E `annual-report.spec.ts`, `fx-closing.spec.ts` (passo relatório anual) |
| RF-14 | `GET /api/reports/annual.csv` tem 1 linha por `(mês, categoria, moeda)`, 1 a 1 com `nativeByCurrency[]` do JSON, com o mesmo `converted` | `AnnualReportCsvTest`: `itIsAnAttachmentThatIsNeverCachedWithTheFixedColumns`, `everyRowEqualsAnItemOfTheJsonInTheSameOrderWithTheSameConverted`, `theConvertedAmountIsEmptyWheneverTheStatusIsNotComplete`, `theRateDatesListEveryQuotationUsedSortedAndSeparatedBySemicolons`, `aYenHasNoDecimalPlacesInTheNativeCellAndTheConvertedCellHasTheBasePlaces` | `reports.test.tsx` ("pede o CSV do ano mostrado e entrega o arquivo ao navegador"); E2E `annual-report.spec.ts` ("o CSV baixado tem as colunas do contrato…", "sem cotação, o CSV deixa o valor convertido vazio…") |
| RF-15 | `POST /api/exports/{dataset}.csv` (6) e `all.json` só devolvem linhas do dono; `POST` sem CSRF recebe 403 | `DataExportOwnershipTest`: `csvHasTheContractHeaderAndOnlyTheCallersRows` (parametrizado nos 6 conjuntos), `allJsonHasTheCallersRowsOnlyInEverySet`, `transactionsCsvCarriesFinanciallyActive`, `postWithoutTheCsrfTokenIsRefusedForCsvAndJson`; `DataExportFormatTest`: `ownerComesFromTheSessionNeverFromTheQuery`, `anonymousCallerGets401`, `getIsNotAllowedBecauseTheExportIsAPost` | `DataExportSettings.test.tsx` ("offers exactly seven downloads, each with its own name", "posts the JSON export to /exports/all.json"); E2E `data-export.spec.ts` ("os dados de outro usuário nunca entram no arquivo") |
| RF-16 | célula de texto com gatilho de fórmula sai com `'`, número (inclusive negativo) sem prefixo; transações e `all.json` saem em fluxo, em lotes de 500 | `CsvWriterTest`: `textCellStartingWithAFormulaTriggerIsPrefixedWithAnApostrophe` (parametrizado), `negativeBigDecimalNumberIsNeverPrefixed`, `negativeLongNumberIsNeverPrefixed`; `DataExportFormatTest`: `textCellsThatCouldBeFormulasLeavePrefixedAndNumbersDoNot`; `TransactionExportStreamingTest`: `fiveThousandTransactionsLeaveInOneStreamedResponseInBatchesOf500`, `persistenceContextIsEmptiedAfterEveryBatchSoMemoryStaysBounded`; `AllJsonExportStreamingTest`: `transactionsLeaveInTenFullBatchesPlusTheFinalEmptyRead`, `exchangeRatesLeaveInBatchesOf500500And200`, `allJsonIsOneValidDocumentWithEverySetAndTheSchemaDeclaration` | E2E `data-export.spec.ts` ("baixa o CSV de transações com o cabeçalho e a descrição, e protege fórmulas") |
| RF-17 | "convertido a <taxa> de <data>" em todo valor convertido, nunca valor sem taxa; `RATE_MISSING` lista os pares e leva a "Câmbio"; `converted` opcional no web | n/a | `converted-totals.test.tsx` (`CurrencyStat` e `CurrencyTotal`: completo, taxa antiga, ausente, parcial e `converted` indefinido ou nulo; `DashboardPage` sem o bloco `converted`); `accounts-converted.test.tsx` ("keeps the native presentation when the overview has no converted block"); `budgets-converted.test.tsx` (`"converted" ausente (cofre offline anterior ao câmbio): só o valor nativo, sem erro e sem taxa inventada`); `reports.test.tsx` ("sem a chave `converted` (cofre antigo) cai para o valor original, sem erro"). E2E, 1 jornada por consumidor: `dashboard-converted.spec.ts`, `budgets-converted.spec.ts`, `purchase-analysis-converted.spec.ts`, `insights-converted.spec.ts`, `annual-report.spec.ts`, `exchange-rates.spec.ts` e o fechamento `fx-closing.spec.ts` |
| RF-18 | cotação com mais de 7 dias sai `stale`; com mais de 30, o veredito acionável é retido (`RATE_STALE`) e os valores seguem visíveis | `CurrencyConverterTest`: `theDefaultThresholdsAreSevenAndThirtyDays`, `ageFlagsFlipAfterTheWarnAndWithholdThresholds`; `DashboardConvertedApiTest`: `aSevenDayOldQuotationIsNotStaleAndAnEightDayOldOneIs`, `aThirtyDayOldQuotationIsStaleButStillActionable`; `BudgetConvertedApiTest`: `aRateOlderThanThirtyDaysWithholdsTheVerdictButKeepsTheValues` (7, 8, 30 e 31 dias), `aStaleBudgetIsNeverCountedAsExceededOrWarning`, `theDashboardCountsTheStaleBudgets`, `aStaleBudgetOverItsLimitRaisesNoAlertAndBlamesNoCurrency`; `PurchaseAnalysisConvertedApiTest`: `aRateOlderThanThirtyDaysKeepsTheFiguresAndWithholdsTheVerdict`, `theThirtyDayBoundaryStillGivesAVerdict`, `aSevenDayRateWarnsAboutNothing`, `anEightDayRateIsTheFirstOneThatWarns`; `InsightConvertedApiTest`: `aWishlistItemFollowsTheAgeOfTodaysRate`, `expenseGrowthFollowsTheAgeOfTheRateOfTheDay` (parametrizados) | `dashboard-stale-seal.test.tsx` (painel com 1 orçamento `RATE_STALE` sem selo verde); `budgets-converted.test.tsx` (`RATE_STALE`); `analysis-converted.test.tsx` (`AnalysisPanel — stale rate`); E2E `budgets-converted.spec.ts` (40 dias), `purchase-analysis-converted.spec.ts` (12 e 40 dias), `insights-converted.spec.ts` (20 e 31 dias) |
| RF-19 | `PUT` com `version` desatualizada responde 409 `EXCHANGE_RATE_VERSION_CONFLICT`; conflito de outra entidade (`Budget`) responde `VERSION_CONFLICT` | `ExchangeRateApiIntegrationTest`: `aStaleVersionIsAnExchangeRateVersionConflict`; `OptimisticLockMappingTest`: `budgetConflictByClassIsGenericVersionConflictNeverTheExchangeRateCode`, `budgetConflictByEntityNameIsGenericVersionConflict`, `exchangeRateConflictByClassIsExchangeRateVersionConflict`, `exchangeRateConflictByEntityNameIsExchangeRateVersionConflict`, `conflictExceptionIs409WithItsOwnCode` | `exchange-rates.test.tsx` ("diz que a cotação está desatualizada num conflito de versão e recarrega a pedido"); E2E `exchange-rates.spec.ts` ("um conflito de versão avisa que a cotação está desatualizada…") |
| RF-20 | duplicata dentro do arquivo: a primeira vale e as seguintes viram `DUPLICATE_IN_FILE`, igual na pré-visualização e na gravação | `ExchangeRateImportApiTest`: `previewKeepsTheFirstOfThreeLinesOfTheSameTripleAndFlagsTheOthers`, `importAgreesWithPreviewAndKeepsTheFirstRateWithSkip`, `importAgreesWithPreviewAndKeepsTheFirstRateWithOverwrite`, `withOverwriteTheFirstLineOverwritesTheDatabaseAndTheRestNeverArrive`, `duplicateInFileIsTheSameTripleWhateverTheCaseOfTheCurrency` | `exchange-rates-import.test.tsx` ("separa a repetição dentro do arquivo da colisão com o razão e mostra a taxa guardada"); E2E `exchange-rates.spec.ts` (importação de CSV) |

Lacunas conhecidas desta tabela, registradas em vez de escondidas:

- **RF-11.** Só o veredito `BUY_CASH` de um item convertido é afirmado em
  `PurchaseAnalysisConvertedApiTest`; `BUY_INSTALLMENT` e `WAIT` com item em moeda
  estrangeira não têm caso próprio (a lógica de escolha é a de
  `PurchaseAnalysisEngineTest`, na moeda base).
- **Conjunto desconhecido na exportação.** O design (5.4) e o código concordam: o
  nome fora dos seis responde 404 com problema RFC 9457, como qualquer recurso
  inexistente, e não há um código `EXPORT_DATASET_UNKNOWN`
  (`DataExportFormatTest.unknownDatasetIsAProblemDetailsNotFound`).

### Jornada de fechamento do câmbio

`fx-closing.spec.ts` é uma jornada só, de um usuário novo, em 8 passos, tudo criado
pela API pública (inclusive as cotações) e com datas relativas a hoje: sem cotação, a
tela de contas mostra cada moeda, nomeia o par que falta e leva a "Câmbio"; depois de
registradas as cotações, contas, painel (saldo e "Compra viável"), orçamentos, análise
de compra e relatório anual mostram **um** valor convertido com "convertido à taxa
<taxa> de <data>" (ou "Convertido a <taxa> de <data>" nos orçamentos), o relatório
mostra um gasto em euro sem cotação com o par que falta e o link para "Câmbio", a tela
"Câmbio" lista as mesmas cotações, e um segundo usuário não vê cotação nenhuma
(lista vazia, 404 no id de A, "falta cotação" nas próprias contas). Não grava no banco
por fora da API: roda no CI, contra um Postgres descartável, e não entra nas capturas
do QA visual.

## Cobertura do que a 1.1.0 entrega

Classes de API ficam em `apps/api/src/test/java/com/finora/api/<pacote>/`; as de web
em `apps/web/src/`.

- **Vínculo de uma conta recorrente a um lançamento já feito:**
  `OccurrenceLinkIntegrationTest` (conta uma vez só, desfazer, posse, entradas
  inelegíveis, concorrência) e `OccurrenceLinkMigrationTest` (migração a partir de um
  banco populado), no pacote `commitment`; no web,
  `features/commitments/occurrences-link.test.tsx`.
- **Cartão de crédito nas médias mensais:** `FinancialContextCardExpenseTest`
  (`financialcontext`) para a média, `PurchaseAnalysisCardExpenseTest`
  (`purchaseanalysis`) para "Posso comprar isso?" e `InsightGoalPaceCardTest`
  (`insight`) para o ritmo das metas.
- **Cópia offline de outra conta continua bloqueada:**
  `offline/VaultProvider.owner.test.tsx` e
  `features/offline-sync/OfflineSyncPage.owner.test.tsx`.
- **O estado da conexão segue a API, não a rede do computador:**
  `offline/connection.test.tsx` e `offline/connectionSession.test.tsx`. Depois da
  1.1.0, `offline/connectionProbe.test.tsx`: enquanto a API não responde, o cliente
  pergunta a cada 3 s, uma pergunta por vez, e volta sozinho.
- **Passagem da 0.0.1 para a 1.1.0 no aplicativo para Windows:**
  `apps/desktop/shell/test/guard.test.js` (a 1.1.0 é aceita como atualização; voltar à
  0.0.1 ou à 1.0.0 é recusado).

## Cobertura do que a 1.2.0 entrega

Classes de API ficam em `apps/api/src/test/java/com/finora/api/<pacote>/`; as de web
em `apps/web/src/`.

- **Entrada por usuário e código de recuperação:** `UsernameMigrationLoginTest`,
  `SessionAcrossUpgradeTest` e `RecoveryCodeFlowTest` (`identity`); no web,
  `features/auth/auth.test.tsx`.
- **Saldo até hoje e despesas já lançadas para os próximos dias:**
  `AccountBalanceDateTest` (`account`), `PurchaseAnalysisUpcomingExpensesTest`
  (`purchaseanalysis`) e `InsightWishlistUpcomingExpensesTest` (`insight`).
- **Previsão, recorrente encerrado e conta remarcada:** `ForecastPendingBillsTest` e
  `DueEventMovedOccurrenceTest` (`forecast`), `OccurrenceEndedBillTest` (`commitment`).
- **Cartões:** `CardArchivedBalanceIntegrationTest` e `CardDebtGuardIntegrationTest`
  (`creditcard`), `OccurrenceDestinationChangeTest` e `OccurrencePurchaseCardTest`
  (`commitment`).
- **Senha e sessões:** `PasswordByteLimitTest` e `PasswordChangeSessionsTest`
  (`identity`).
- **Resposta perdida ao salvar e bloqueio da cópia offline:**
  `lib/api-lost-answer.test.ts`, `offline/lockKeepsScreen.test.tsx` e
  `offline/lockTimers.test.tsx`.
- **Aplicativo para Windows sem escrita offline e o que a 1.1.0 deixou:**
  `offline/desktopOffline.test.tsx`,
  `features/offline-sync/desktopSyncCentral.test.tsx` e `offline/olderCopy.test.tsx`.
- **Casca** (`apps/desktop/shell/test/`): `guard.test.js` (a 1.2.0 é aceita como
  atualização da 1.1.0 e da 0.0.1; voltar à 1.1.0 é recusado), `port.test.js` (porta em
  uso ou recusada), `webCache.test.js` (telas novas na primeira abertura),
  `main.test.js` (outro processo usando os dados), `processes.test.js` e
  `supervisor.test.js` (banco que ficou rodando depois de um encerramento forçado).

## Cobertura do que a 1.3.0 entrega

Classes de API ficam em `apps/api/src/test/java/com/finora/api/<pacote>/`; as de web
em `apps/web/src/`.

- **Previsão com conta arquivada:** `ForecastArchivedAccountTest` (`forecast`).
- **Previsão com entrada e saída no mesmo dia e transferência entre contas
  próprias:** `ForecastSameDayOrderTest` e `ForecastOwnTransferTest` (`forecast`),
  `OwnTransfersTest` (`transaction`) e `PurchaseAnalysisUpcomingExpensesTest`
  (`purchaseanalysis`).
- **Observações com cotação antiga:** `InsightConvertedApiTest` (`insight`).
- **Janela que espera a resposta do salvamento:** `components/dialog-busy.test.tsx`,
  `components/dialog-busy-leave.test.tsx`, `components/dialog-navigation.test.tsx`,
  `components/AppShell.test.tsx`,
  `features/credit-cards/invoice-save-pending.test.tsx`,
  `features/credit-cards/card-edit-reopen.test.tsx`,
  `features/transactions/transactions-save-pending.test.tsx`,
  `features/commitments/occurrences-save-hold.test.tsx`,
  `features/statement-imports/category-rule-reopen.test.tsx`,
  `features/notifications/notification-hold.test.tsx` e
  `features/shared/own-footer-save-pending.test.tsx`.
- **Crédito legado, lista atualizada durante a conversão:**
  `features/legacy-conversions/legacy-conversions-freshness.test.tsx`.
- **Metas, a linha "Guarde":** `features/goals/goals-layout.test.tsx` e
  `features/goals/goals-faults.test.tsx`.
- **"A pagar" e "A receber" em "Recorrentes", fora do "Resumo do mês":**
  `features/commitments/upcoming-totals.test.tsx` e
  `features/dashboard/upcoming-totals.test.tsx`.
- **"Resumo do mês":** `features/dashboard/month-summary.test.tsx` e
  `features/dashboard/month-picture.test.tsx`.
- **Telas com desenho novo:** `features/forecast/forecast.test.tsx`,
  `features/budgets/budgets-board.test.tsx`,
  `features/accounts/accounts-picture.test.tsx`,
  `features/credit-cards/cards-list/cards-list.test.tsx`,
  `features/credit-cards/invoice-detail-layout.test.tsx`,
  `features/commitments/commitments-panel.test.tsx`,
  `features/transactions/transactions-window-layout.test.tsx`,
  `features/goals/goals-wall.test.tsx`,
  `features/wishlist/list/wishlist-chart.test.tsx`,
  `features/exchange-rates/exchange-rates.test.tsx` e
  `features/legacy-conversions/legacy-conversions-list.test.tsx`.
- **Janelas de formulário e estorno de pagamento:**
  `features/transactions/transaction-dialog-focus.test.tsx`,
  `features/credit-cards/invoice-dialogs.test.tsx` e
  `features/credit-cards/invoice-payment-presses.test.tsx`.
- **Envio repetido e aplicativo que parou de responder:** `lib/singleFlight.test.tsx` e
  `offline/connectionProbe.test.tsx`.
- **Casca** (`apps/desktop/shell/test/`): `guard.test.js` (a 1.3.0 é aceita como
  atualização da 1.2.0, da 1.1.0 e da 0.0.1; voltar à 1.2.0 é recusado),
  `processes.test.js` (processo mais antigo que o banco fica de fora), `icon.test.js`
  (ícone nas janelas, no instalador e no atalho) e `windowsTheme.test.js` (janelas de
  abertura e de erro no tema claro ou escuro).

## Cobertura do que a 1.3.1 entrega

Classes de API ficam em `apps/api/src/test/java/com/finora/api/<pacote>/`; as de web
em `apps/web/src/`.

- **Pergunta antes de descartar um formulário preenchido:**
  `components/Dialog.test.tsx`.
- **Tela mantida enquanto um salvamento não tem resposta, inclusive o feito no
  Extrato:** `features/auth/require-auth-save.test.tsx` e
  `features/home/useKeptOnScreen.test.tsx`.
- **Crédito legado, salvamento não confirmado e foco:**
  `features/legacy-conversions/legacy-conversions.test.tsx`.
- **"Já está lançado" com mais de uma data:**
  `features/commitments/occurrences-link.test.tsx`.
- **Importação de extrato:** `features/statement-imports/statement-imports.test.tsx`.
- **Orçamento no limite e cotação antiga:**
  `features/budgets/budgets-layout.test.tsx`,
  `features/dashboard/insights-coverage.test.tsx` e `InsightConvertedApiTest`
  (`insight`).
- **Extrato com conta arquivada:** `features/home/home.test.tsx`.
- **"Resumo do mês" e controle do mês:** `features/dashboard/month-summary.test.tsx` e
  `components/components.test.tsx`.
- **Casca** (`apps/desktop/shell/test/`): `guard.test.js` (a 1.3.1 é aceita como
  atualização da 1.3.0, da 1.2.0, da 1.1.0 e da 0.0.1; voltar à 1.3.0 é recusado),
  `icon.test.js` (nome e ícone no `Finora.exe` e o instalador) e
  `startMenu.test.js` (remoção do atalho antigo "Electron").

## Cobertura do que a 1.3.2 entrega

As classes de teste abaixo são as do web, em `apps/web/src/`; as jornadas ficam em
`apps/web/e2e/`.

- **Barra do topo e menus:** `components/AppShell.test.tsx` e
  `e2e/mobile-navigation.spec.ts`.
- **Campos de data e de valor:** `components/DateField.test.tsx`,
  `components/MoneyField.test.tsx`, `lib/dateText.test.ts`,
  `features/transactions/TransactionForm-date.test.tsx` e
  `features/goals/goal-form-fields.test.tsx`.
- **Janelas e menus de ações:** `components/Dialog.test.tsx` e
  `components/ActionMenu.test.tsx`.
- **Partes de página:** `components/ListRow.test.tsx`,
  `components/Pagination.test.tsx`, `components/Section.test.tsx`,
  `components/Segmented.test.tsx` e `components/Stat.test.tsx`.
- **Câmbio:** `features/exchange-rates/exchange-rates.test.tsx`,
  `features/exchange-rates/exchange-rates-import.test.tsx`,
  `features/exchange-rates/pairs.test.ts` e `e2e/exchange-rates.spec.ts`.
- **Nomes longos:** `components/foundation-css.test.ts`,
  `features/home/write-line-layout.test.ts` e
  `features/wishlist/verdict-long-name-css.test.ts`.
- **Valores da fatura e rodapé preso das janelas de cartão:**
  `features/credit-cards/credit-cards-table-containment.test.tsx` e
  `features/credit-cards/card-forms-held-foot.test.tsx`.
- **Pergunta antes de excluir uma regra:**
  `features/statement-imports/category-rule-removal.test.tsx`.
- **Ação recusada nas notificações:**
  `features/notifications/notification-refusals.test.tsx`.
- **Acesso offline desativado:**
  `features/offline-sync/OfflineSyncPage.absent.test.tsx` e
  `features/offline-sync/OfflineSyncPage.storage-unread.test.tsx`.
- **Página de um desejo que não existe ou não carregou:**
  `features/wishlist/wishlist-item-load-failure.test.tsx`.
- **Abertura que falha:** `e2e/start-failure.spec.ts`.
- **Casca** (`apps/desktop/shell/test/`): `guard.test.js` (a 1.3.2 é aceita como
  atualização da 1.3.1, da 1.3.0, da 1.2.0, da 1.1.0 e da 0.0.1; voltar à 1.3.1 é
  recusado).

## Cobertura do que a 1.3.3 entrega

As classes `*Test.java` são da API, em `apps/api/src/test/java/com/finora/api/`; os
arquivos do web ficam em `apps/web/src/`, e as jornadas em `apps/web/e2e/`.

- **Contas recorrentes depois de uma mudança:** `commitment/RecurringEditHorizonTest`,
  `commitment/OccurrenceOwedDatesTest`, `commitment/OccurrenceReleaseTest`,
  `commitment/OccurrenceReleaseMigrationTest`, `commitment/OccurrenceRunRaceTest`,
  `commitment/OccurrenceBillLockTest`,
  `features/commitments/occurrences-confirm.test.tsx` e `e2e/recurring.spec.ts`.
- **Linhas de extrato já salvas:** `statementimport/StatementImportRepeatedRowTest`,
  `statementimport/StatementImportBankIdColumnTest`,
  `statementimport/StatementImportInvoicePaymentTest`,
  `statementimport/StatementImportHalfConfirmedTest`,
  `statementimport/StatementImportLargeHistoryTest`,
  `statementimport/MigrationFromPopulatedV20Test` e
  `features/statement-imports/duplicate-review.test.tsx`.
- **Linhas editadas antes de importar:** `statementimport/StatementImportRepeatedRowTest`.
- **Valores sem conta definida no Início:** `features/home/home.test.tsx`.
- **Análise de compra:** `purchaseanalysis/PurchaseAnalysisUncountedBillsTest`,
  `purchaseanalysis/PurchaseAnalysisUpcomingExpensesTest` e
  `financialcontext/FinancialContextNextMonthBillsTest`.
- **Telas de acesso enquanto enviam:** `features/auth/auth.test.tsx`.
- **Preferências de notificação:** `features/notifications/notification-save.test.tsx` e
  `features/notifications/notifications.test.tsx`.
- **Telas no kit:** `components/kit-look.test.tsx`, `components/foundation-css.test.ts`,
  `features/dashboard/month-summary.test.tsx`,
  `features/settings/SettingsPage.test.tsx`,
  `features/settings/CategoryManager.test.tsx` e
  `features/settings/DataExportSettings.test.tsx`.
- **Casca** (`apps/desktop/shell/test/`): `guard.test.js` (a 1.3.3 é aceita como
  atualização da 1.3.2, da 1.3.1, da 1.3.0, da 1.2.0, da 1.1.0 e da 0.0.1; voltar à
  1.3.2 é recusado). A suíte da casca tem 772 testes: 770 aprovados e 2 pulados.

## Aplicativo para Windows

Casca (`apps/desktop/shell`): `npm --prefix apps/desktop/shell test` roda `node --test`
sem dependência extra e cobre comparação de versões e recusa de versão mais antiga,
rotação e cópia fria de backup, navegação da janela, processos sobrados, formato e
verificação da assinatura Ed25519, o portão de decisão da atualização e o script de
assinatura (772 testes na última execução: 770 aprovados e 2 pulados). As chaves de teste nascem
na memória; nenhuma chave privada vai a disco nem é impressa.

API (perfil `desktop`): testes `Desktop*Test` em `apps/api/src/test/java/com/finora/api/desktop`
(porta padrão, filtro de `Host`, parada por token, servir a web, CORS, caminhos, banco
embutido e migração a partir de um banco populado), dentro do `mvnw verify`.

Teste de atualização de ponta a ponta, só local e fora do CI: `npm --prefix
apps/desktop/shell run update-test` instala a 0.0.1, atualiza para a 0.0.2 por dentro do
aplicativo e exige que cinco atualizações inválidas sejam recusadas com os dados
intactos. Ele recusa rodar sobre instalação ou dados existentes. Pré-requisitos e
passos: [`apps/desktop/README.md`](../apps/desktop/README.md).

## CI

### PWA e offline

`vaultCrypto.test.ts`, `vaultStorage.test.ts`, `queryPersistence.test.ts` e
`api.test.ts` cobrem criptografia autenticada, corrupção, storage, allowlist e
mutação bloqueada antes da rede. Após `npm run build`, `npm run verify:pwa` valida
manifesto/ícones/SW/fallback e `/api` NetworkOnly. `pwa-offline.spec.ts` contém 13
jornadas Chromium no preview de produção, inclusive reload sem rede, a fonte do
app carregada do precache e ausência de plaintext/JSON de API nos storages.

### Sincronização offline

Backend, com PostgreSQL real: `MigrationFromPopulatedV13Test` migra um banco V13
populado (dois donos, transação importada, gerada por recorrente e de crédito
legado inativa, orçamentos, metas, itens, opções, snapshot com versão própria,
notificações e importação) e prova que nada se moveu, que versões começam em zero,
que a versão de snapshot é preservada e que nenhuma identidade de cliente ou recibo
é fabricado. `OfflineSyncContractTest` cobre a forma do endpoint (autenticação,
CSRF, lote vazio/grande demais, payload grande demais, tipo e operação fora da
lista, alvo ambíguo/ausente, versão base obrigatória, ordem e sucesso parcial).
`OfflineSyncIdempotencyTest` cobre resposta perdida, chave reutilizada com conteúdo
diferente, diferenças de formatação que não são diferenças de conteúdo, donos
independentes com a mesma chave e ausência de recibo para recusas.
`OfflineSyncConflictTest` cobre versão desatualizada, exclusão remota, unicidade de
orçamento, dependência ausente e a ausência de vazamento no retrato do servidor.
`OfflineSyncDomainTest` cobre o ciclo completo de cada domínio, as cinco recusas de
registros protegidos e a impossibilidade de contrabandear a atualização da opção
vinculada. `OfflineSyncOwnershipTest` prova que "não é seu" e "não existe" são
indistinguíveis. `OfflineSyncConcurrencyTest` roda corridas reais: criações
idênticas simultâneas, duas criações com a mesma identidade de recurso, duas
edições sobre a mesma versão base, edição contra exclusão, orçamentos duplicados e
o lote inteiro enviado duas vezes ao mesmo tempo. `OfflineSyncDeletedReferenceTest`
cobre a recusa do banco a uma escrita repetida: referência excluída durante a
repetição (categoria, conta, cartão, item ou opção), item já comprado que não pode
ser excluído, registro criado duas vezes e erro de banco com o alvo ainda existente
ou já excluído.

A proteção da moeda base acrescenta, com PostgreSQL real:
`BaseCurrencyConcurrencyTest` (corridas com threads e travas seguradas por uma
transação de teste: cada escritor dependente da base — orçamento, edição de
orçamento, lançamento sem conta, meta, item da lista — espera uma troca em voo e
depois lê a base confirmada; a troca espera um escritor em voo e é então
bloqueada pela linha dele; dois escritores com a linha compartilhada não se
bloqueiam; `GET /api/settings` nunca espera pela trava; e a corrida liberada por
trava entre `PUT` da base e cada escrita termina em um dos dois desfechos
documentados, nunca "base nova com linha gravada na antiga"),
`BaseCurrencyApiIntegrationTest` estendido (uma sonda por domínio sobre as 17
tabelas que bloqueiam a troca, dado de outro dono que não bloqueia, e o recibo
de mutação offline sozinho bloqueando) e `OfflineSyncBaseCurrencyTest`
(`BASE_CURRENCY_CHANGED` para orçamento criado e editado sob outra base, envelope
sem `baseCurrency` lido como BRL — conflito sob USD e aplicado sob BRL —, JPY
nunca virando recusa de fração, lançamento com conta ou com moeda explícita,
meta e item da lista com e sem moeda, atualização e exclusão fora da regra,
resposta perdida ainda `ALREADY_APPLIED`, e as duas únicas ações oferecidas).
`RequestFingerprintLegacyShapeTest` fixa o hash do envelope sem `baseCurrency` e
`OfflineSyncContractTest` recusa um código inválido na validação de forma.

No frontend, `queue.test.ts` e `replay.test.ts` cobrem o carimbo da base no
`enqueue` (inclusive o hook, com cache presente, ausente e inválido), a
compactação que mantém a base da entrada mais antiga, o envelope que carrega o
campo, a entrada antiga que atravessa o cofre sem mudar um byte e o
`BASE_CURRENCY_CHANGED` virando conflito com as opções do servidor.
`BaseCurrencySetting.test.tsx` (14 casos) cobre a guarda local da troca em cada
estado de risco, a recusa do servidor com a mensagem exibida, a confirmação, o
controle focável com o motivo ligado por `aria-describedby` e o rótulo da reserva
mínima nas três moedas; `ConflictComparison.test.tsx` fixa a ordem da moeda do
conflito (retrato, payload, item pai, e só então BRL legado) e que o componente
não importa nenhum formatador só de BRL. O cenário entre dois contextos reais
(aparelho offline contra aparelho que troca a base) não é coberto aqui: é do
E2E.

`transactions-offline-currency.test.tsx` cobre ainda, pela fila e pelo replay: a
entrada antiga sem `baseCurrency` presa ao BRL, os centavos de um valor antigo sob
base sem centavos e a mudança recusada que não cobre uma posterior aceita (e
continua visível sem nenhuma aceita), a troca de conta de um lançamento salvo
para outra moeda (barrada no formulário; numa fila antiga, reenviada sem a troca)
e a linha antiga que segue em BRL depois de a base mudar, inclusive ao reabrir o
app. Essa regra da mudança recusada também é testada em
`goals-offline-edit.test.tsx`, `wishlist-list-currency.test.tsx` e
`offlineDetail.test.ts`.

`replay.test.ts` cobre também a opção cancelada com uma edição de preço ligada a
ela (ou descartada, ou recusada depois de cancelada), a exclusão do que o servidor
já não tem, a fila danificada em `claimBatch` e a criação editada durante o envio.
Cobre ainda a edição mais nova de um preço salvo, que fica na fila sem a opção.
`queued-edits-local-id.test.tsx` cobre os formulários depois de uma edição recusada
seguida de outra aceita.

Frontend: `queue.test.ts` (compactação, cancelamento em cascata, limites,
ordenação e ciclos), `replay.test.ts` (aplicação, já aplicado, perda de conexão,
backoff, recusa permanente, conflito, dependência e lote limitado),
`projection.test.ts` (sobreposição pendente sem reescrever o retrato do servidor) e
`VaultProvider.test.tsx` (ciclo real de habilitar, enfileirar, persistir, bloquear,
desbloquear, resolver e remover). `offline-sync.spec.ts` contém 36 jornadas
Chromium, incluindo perda de resposta simulada abortando a resposta depois do
commit, conflito entre dois contextos reais e isolamento entre donos.

Aplicativo para Windows sem escrita offline (o user agent é trocado no teste):
`lib/desktop.test.ts`, `offline/desktopOffline.test.tsx` (nenhum hook enfileira,
as duas recusas, salvamento sem resposta e cópia desbloqueada sem conexão),
`features/offline-sync/desktopSyncCentral.test.tsx` (fila como a 1.1.0 gravou,
outra conta e conflito com mudança posterior) e `components/desktopCopy.test.tsx`
(faixa, configurações e histórico de preços). Uma jornada de `offline-sync.spec.ts`
enfileira como web e reabre como aplicativo; `flow-pwa.mjs` confere que o user
agent do aplicativo instalado traz `Electron/`.

`destructiveRisk.test.tsx` cobre a proteção das ações destrutivas com 22 casos:
cofre ausente e cofre desbloqueado e vazio saem direto; cofre desbloqueado com
pendências mostra as contagens exatas; cofre bloqueado — **inclusive quando sua
fila cifrada está de fato vazia** — mostra sempre o aviso conservador e não
inventa número nenhum; cofre ilegível avisa que o conteúdo não pôde ser
verificado; `LOADING` e `UNLOCKING` desabilitam a saída destrutiva; cancelar,
desbloquear e verificar e o primeiro passo destrutivo não chamam logout nem
remoção; só a confirmação final remove; a limpeza local acontece com logout de
servidor falho; uma remoção que falhou é relatada em vez de comemorada; desativar
o acesso offline usa a mesma proteção; os dados do servidor nunca são descritos
como apagados; e nenhum botão do diálogo compartilha nome acessível com outro.

As seis jornadas de `Ações destrutivas com o cofre bloqueado` chegam ao estado
recarregando a página, e não construindo-o: a chave só vive em memória, então uma
carga comum é o que produz um cofre bloqueado guardando trabalho que o servidor
nunca viu. Elas leem o registro criptografado direto do IndexedDB em vez de
confiar na tela, provam que a fila **não** é enviada enquanto o diálogo está
aberto, e usam `context.route` para simular o logout de servidor com falha.

Uma armadilha que custou caro e vale registrar: o Service Worker registra rotas
`NetworkOnly` para `/api` em **todos** os métodos, então um lote de replay é
emitido *pelo worker*, não pela página — e `page.route` não enxerga requisição de
service worker. Toda interceptação do endpoint de sincronização precisa ser
`context.route`. Com `page.route` a interceptação simplesmente não acontecia, e o
cenário passava ou falhava conforme o worker já tivesse assumido aquela
navegação.

Reconectar dispara um replay por si só. Os cenários que precisam controlar a
primeira tentativa desligam **"sincronizar automaticamente ao reconectar"** pelo
próprio checkbox de configurações, em vez de disputar corrida com ele.

A cópia offline é um retrato do momento em que foi criada. Uma linha criada no
servidor depois disso não existe offline até o usuário pedir a cópia de novo —
jornadas que editam offline uma linha criada online precisam de
"Atualizar dados offline" antes.

O histórico de preços acrescenta migração populada V12→V13, lifecycle e posse
via MockMvc, regressão da análise e corridas com threads/Testcontainers. Vitest
cobre tendências, alvo e UUID; Playwright cobre o fluxo real e responsividade.
`price-history-queued.test.tsx` cobre a fila sobre o histórico de um item do
servidor: criação, edição, exclusão, recusa, descarte, filtros e paginação, além
da edição recusada seguida de outra aceita, em que a linha volta ao preço do
servidor (com a fila e o replay reais).

`.github/workflows/ci.yml`: job de backend (`mvnw verify` com Testcontainers),
job de frontend (lint, typecheck, testes, build) e E2E em 3 shards paralelos do
Playwright (cada um com o seu serviço PostgreSQL e a sua API em background),
reunidos no check `E2E (Playwright)`, que só passa se os três passarem — travas
de merge naturais para `main`.
