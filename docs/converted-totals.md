# Totais convertidos: dashboard e saldos de contas

Este doc descreve a fatia FX-S5 do desenho
[`docs/design/2026-12-08-cambio-e-relatorios.md`](design/2026-12-08-cambio-e-relatorios.md)
(seções 3, 4, 5.2, 5.3, 5.5 e 9). O conversor, o `RateBook` e os tipos
`ConvertedTotal`, `AppliedRate` e `MissingRate` estão em
`docs/exchange-rate-conversion.md`; aqui está o que **usa** o conversor para
preencher o campo `converted` de cada `CurrencyTotals` do dashboard e da visão
geral de contas, e como a tela mostra o resultado.

A conversão é um cálculo de leitura. **Nada convertido é gravado**: as quantias
seguem na moeda em que nasceram e o `converted` é recalculado a cada resposta.

## O que passa a vir convertido

Nove campos do dashboard e dois da visão geral de contas.

| Campo | Data da conversão |
| --- | --- |
| `accountBalances` | hoje (relógio injetado) |
| `income`, `expense`, `previousMonthExpense` | o dia de cada transação |
| `monthResult` | receitas convertidas menos despesas convertidas |
| `upcomingCommitmentsTotal` | hoje |
| `cards.outstanding`, `cards.availableLimit` | hoje |
| `cards.monthCardExpense` | último dia do mês da fatura, limitado a hoje |
| `GET /api/accounts/overview`: `totals`, `archivedTotals` | hoje |

"Hoje" é `LocalDate.now(clock)`: `DashboardController` e `AccountService` recebem o
`Clock` por injeção (o controle antigo usava o relógio do sistema). Testes usam
datas relativas ao relógio.

`savingsRate` e `expenseVariationPercent` passam a sair dos valores **convertidos**,
e só quando os dois operandos estão `COMPLETE` e o denominador é maior que zero.
Em qualquer outro caso continuam `null`, como antes.

## Regras

1. **Um agrupamento por `(data, moeda)`.** As quantias do mesmo dia e da mesma
   moeda se somam na moeda nativa e o grupo é convertido **uma vez**. Somar
   convertidos arredondados um a um acumularia erro.
2. **Moeda base não pede cotação.** O grupo na moeda base entra como está. Um grupo
   cuja soma é exatamente zero também não pede cotação (zero é zero em qualquer
   moeda), como em `CurrencyTotals.ofSnapshots`.
3. **Falta de cotação nunca vira número.** Se algum grupo não tem cotação, o
   `converted` sai `RATE_MISSING` (nenhum grupo convertido) ou `PARTIAL` (alguns),
   com `amount = null` e a lista `missing`. O que foi convertido fica em
   `appliedRates`, mas **nunca** como total.
4. **`appliedRates` sem repetição.** Uma cotação usada por vários dias aparece uma
   vez por `(from, to, rateDate)`. Quando duas leituras do mesmo par diferem em
   idade, vale a mais velha, para a marca de cotação defasada (`stale`) não sumir.
5. **Resultado do mês.** `monthResult.converted` = receitas − despesas convertidas.
   O status é o pior dos dois, e o valor só existe se ambos são `COMPLETE`.
6. **Quem só tem a moeda base** recebe `converted` `COMPLETE`, com `appliedRates`
   vazio. A tela não escreve nota de conversão nesse caso.
7. **Fluxo de cartão.** A despesa de cartão é a das parcelas ativas mais os
   ajustes líquidos da fatura do mês. Pagamentos de fatura continuam fora (contá-los
   reconheceria o mesmo gasto duas vezes).

## Peças no backend

| Peça | Onde | O que faz |
| --- | --- | --- |
| `MonthlyFlowsReader` | `dashboard/` | Lê receita, despesa e despesa de cartão de uma janela de meses, **com a data de cada lançamento**. Duas vistas: por moeda (`read`) e por categoria e moeda (`readByCategory`). É a leitura que o relatório anual vai reutilizar. |
| `TotalsConverter` | `dashboard/` | `bookAsOf` e `bookForPeriod` carregam o `RateBook` com uma consulta (e nenhuma, se só a moeda base aparece). `ofSnapshot`, `ofDated` e `difference` produzem o `ConvertedTotal`. |
| `DatedAmount` | `dashboard/` | `(date, currency, amount)`: a entrada do conversor. |

As consultas novas são agrupadas por data no banco, com `LEFT JOIN` na categoria
onde ela é opcional. Um ajuste de fatura (estorno ou crédito) pode não ter
categoria, e um `JOIN` comum o derrubaria da soma: com `LEFT JOIN`, a soma por
categoria fecha com o total do mês. Cobre isso `MonthlyFlowsReaderTest`.

- `TransactionRepository.sumGroupedByDateTypeAndCurrency` e
  `sumGroupedByDateTypeCategoryAndCurrency`.
- `CardInstallmentRepository.sumActiveGroupedByMonthCategoryAndCurrency`.
- `InvoiceAdjustmentRepository.sumActiveNetGroupedByMonthCategoryAndCurrency`.

`TotalsConverter` e `DatedAmount` ficam em `dashboard/` por causa do escopo desta
fatia; `AccountService` importa de lá. Podem ir para `exchangerate/` quando outro
domínio os usar.

## Na tela

`CurrencyStat` e `CurrencyTotal` mostram cada estado do `converted`. Todo texto é
pt-BR.

| `converted` | O que aparece |
| --- | --- |
| ausente ou `null` | A apresentação nativa de sempre, com "exige cotações, que ainda não existem no Finora". É o caso de um payload guardado no cofre offline antes do câmbio (RF-17). |
| base completa (`baseComplete`) | Um número na moeda base, sem nota. |
| `COMPLETE` | O valor convertido e, por par, "USD para BRL: convertido à taxa 5,20 de 08/12/2026". Cotação defasada acrescenta "Cotação defasada, com N dias." Sem `appliedRates`, nenhuma nota. |
| `PARTIAL` ou `RATE_MISSING` | Os valores nativos (por moeda, ou o único valor estrangeiro com "Valor em USD, não em BRL"), a nota "falta cotação de USD para BRL de 03/11/2026 a 20/11/2026" e o link "Cadastrar cotações" para `/exchange-rates`. O nome acessível do link cita o par: "Cadastrar cotações de USD para BRL". |

No dashboard:

- **Saldo (hero).** Com saldos em outras moedas e conversão completa, o número
  grande é o saldo convertido, com a nota da cotação, e cada moeda continua ao lado
  no seu valor. Sem conversão completa, o número grande segue sendo só o saldo na
  moeda base, com o link para cadastrar a cotação. Só reais: igual a antes.
- **Receitas, despesas e resultado do mês.** Cada um traz o valor convertido e a
  cotação. As notas "Taxa de poupança indisponível" e "Comparação indisponível"
  só aparecem quando falta cotação; com tudo convertido e sem receita, a nota diz
  "Sem receitas neste mês".
- **Cartões e compromissos.** `CurrencyStat` e `CurrencyTotal` já recebem o
  `converted` do API; não há código por cartão.

Em `/accounts`, os painéis "Saldo das contas ativas" e "Saldo das contas
arquivadas" usam `CurrencyStat` e cada um mostra o próprio estado.

O frontend não calcula nada financeiro: exibe `converted.amount`, as cotações e
as lacunas que o API devolveu. `lib/money.ts` guarda os tipos
(`converted?: ConvertedTotal | null`).

## Testes

- API: `DashboardConvertedApiTest` (os nove campos, `PARTIAL`, `RATE_MISSING`,
  data de cada lançamento, cotação defasada, posse, nada gravado),
  `MonthlyFlowsReaderTest` (as duas vistas fecham, o ajuste sem categoria, a data
  âncora do cartão, outro dono) e `DashboardControllerClockTest` (o "hoje" vem do
  `Clock`).
- Web (Vitest): `features/dashboard/converted-totals.test.tsx` (os estados de
  `CurrencyStat`, `CurrencyTotal`, o hero e as notas do dashboard) e
  `features/accounts/accounts-converted.test.tsx` (os dois painéis de contas).
- E2E: `apps/web/e2e/dashboard-converted.spec.ts`. Sem cotação, o saldo fica por
  moeda com o link; o link leva a Câmbio; depois de registrar a cotação pela API
  pública, contas e dashboard mostram o convertido e a taxa; um usuário só com
  reais não vê nota de conversão.

## Fora desta fatia

Orçamentos e o status `RATE_STALE` (`BudgetOverview.staleCount`, hoje fixo em 0 no
dashboard), insights convertidos e o relatório anual são cartões próprios.
