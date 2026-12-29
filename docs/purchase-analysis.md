# Análise de compra

`GET /api/wishlist/{id}/analysis` compara as opções de compra de um item usando
apenas dados do Finora e as premissas configuráveis. Todo o cálculo é
determinístico, em `BigDecimal`, implementado em `PurchaseAnalysisService` e
coberto por testes de cenário (`PurchaseAnalysisEngineTest` e, para os
lançamentos dos próximos dias, `PurchaseAnalysisUpcomingExpensesTest`).

O [histórico manual de preços](wishlist-price-history.md) aparece somente como
contexto informativo. Snapshots, mínimo e alvo não entram nos cálculos abaixo.
Somente `updateLinkedOption=true` pode mudar a análise, porque atualiza a opção
atual na mesma transação.

## Entradas

**Contexto financeiro** (`FinancialContextService`, janela dos **3 meses
completos** anteriores à data de referência — o mês corrente parcial continua
excluído). Cada dimensão é agrupada pela moeda em que os valores realmente estão
e reporta **a própria** cobertura em moeda base, porque elas falham
independentemente: o caixa pode estar todo em reais enquanto um mês do histórico
está em dólares.

- `availableCash` — saldos das contas não arquivadas, agrupados pela moeda da
  conta. Uma conta zerada em moeda estrangeira não bloqueia a completude: zero
  converte para zero sob qualquer cotação;
- `averageIncome` / `averageExpenses` — médias **por moeda**, cada uma dividida
  pelo próprio número de meses com movimento. São a receita e a despesa do
  dashboard, lidas pelo mesmo `MonthlyFlowsReader`: a despesa soma os
  lançamentos, as parcelas de cartão ativas e o líquido dos ajustes de fatura,
  cada um no mês de referência da fatura. O pagamento da fatura nunca é despesa.
  Um mês só com cartão é um mês com movimento;
- `averageSurplus` — renda menos despesa, só onde as duas são comparáveis;
- `monthlyCommitments` — recorrentes ativos do próximo mês, pela moeda do
  compromisso, sem as datas puladas ou estornadas nem as de cartão que já são
  uma compra (as parcelas estão no cartão), e com cada data reagendada no mês
  para onde foi. Um recorrente de cartão parcelado conta, em cada data, uma
  parcela (a primeira), e fica de fora se o valor não dá para dividir;
- `cardOutstanding` — obrigações de cartão, com cobranças e pagamentos
  compensados **dentro** de cada moeda;
- `nextMonthCardInstallments` — parcelas da fatura do próximo mês, pela moeda do
  cartão;
- `missingCurrencies` — o que uma etapa futura de câmbio precisaria converter,
  em ordem de catálogo.

### Denominadores independentes

O divisor é por moeda. Três meses de reais e um mês de dólares dão divisor 3 ao
real e divisor 1 ao dólar. Compartilhar um divisor subestimaria os dólares em
dois terços e triplicaria os reais.

### O cartão é contado uma vez

A sobra média já desconta o cartão, e nenhuma regra o desconta de novo:

- `INSTALLMENT_EXCEEDS_SURPLUS` compara só a parcela **nova** com a sobra;
- `INSTALLMENT_PRESSURE_HIGH` soma a parcela nova, os recorrentes e as parcelas
  do próximo mês e divide pela **renda**, sem usar despesa nem sobra;
- o prazo de espera divide o caixa que falta pela sobra, e o caixa não é
  reduzido pela dívida de cartão;
- `cardOutstanding` é informativo.

### Sem histórico não é histórico estrangeiro

São dois estados diferentes, e confundi-los é perigoso:

| Situação | `anyHistory` | `baseComplete` | Efeito |
| --- | --- | --- | --- |
| Nenhum lançamento nem despesa de cartão | `false` | `true` | análise só de caixa, com os avisos de sempre |
| Só em moeda estrangeira | `true` | `false` | `EXCHANGE_RATE_REQUIRED` |
| Misto | `true` | `false` | `EXCHANGE_RATE_REQUIRED` |
| Só em moeda base | `true` | `true` | análise completa |

Um usuário genuinamente novo continua recebendo a análise de caixa que sempre
recebeu. Um usuário cujo histórico existe em outra moeda **não** — tratar isso
como ausência apresentaria um razão estrangeiro como uma ausência segura.

### Contexto compartilhado

`FinancialContext` e `FinancialContextService` (em `com.finora.api.financialcontext`)
são a **única** implementação: a análise de compra e os [insights](insights.md)
leem o mesmo retrato. O contexto escalar que somava denominações foi removido —
não depreciado — porque uma segunda resposta para a mesma pergunta é exatamente
como as duas divergem.

**Premissas** (`app_settings`): reserva mínima, teto de comprometimento da renda,
taxa de oportunidade mensal e limiar de orçamento (ver `domain-model.md`).

## Lançamentos já registrados para os próximos dias

**Decisão:** a análise não chama de segura uma compra quando o que a pessoa **já
lançou** para os próximos dias deixaria o caixa abaixo da reserva. O saldo conta
só até hoje; sem esta regra, uma conta com 1.000 e uma despesa de 900 lançada
para amanhã recebia "compre à vista" para uma opção de 800.

- **O que entra:** lançamentos do próprio usuário em contas não arquivadas (as
  mesmas do caixa), financeiramente ativos, e pagamentos de fatura concluídos
  dessas contas, com data depois de hoje e até 30 dias à frente, pelo `Clock`
  injetado. Contas previstas e faturas de cartão em aberto continuam só na
  previsão. Lançamento sem conta não move caixa e não entra.
- **Como se anda:** dia a dia, em ordem, a partir do caixa de hoje; no mesmo dia
  as despesas vêm antes das receitas. Vale o **ponto mais baixo**. Uma receita
  lançada antes da despesa ajuda; uma lançada depois não.
- **O que o ponto mais baixo muda:** só a segurança. `availableCash` e
  `cashAfterPurchase` continuam sendo o dinheiro de hoje. O
  `requiredAdditionalCash` de um `WAIT` é o que falta para ficar seguro, então
  também é medido a partir desse ponto.
- **Transferência entre contas próprias:** não existe entidade de transferência,
  ela é uma despesa e uma receita. O par sai da caminhada quando as duas pontas
  estão no mesmo dia, com a mesma moeda e o mesmo valor, em contas diferentes e
  com forma de pagamento PIX ou transferência. Cada receita anula uma despesa só.
  Sem essa forma de pagamento, ou entre moedas diferentes, as duas pontas contam
  como lançamentos comuns, a despesa primeiro.
- **Câmbio:** cada grupo `(dia, tipo, moeda)` converte na data de referência, com
  a cotação que o caixa usa, e nas mesmas regras: sem cotação,
  `EXCHANGE_RATE_REQUIRED` com o motivo `UPCOMING_CASH_INCOMPLETE`; cotação com
  mais de 30 dias, `RATE_STALE`.

### O que fica de fora é dito

A regra acima não muda; os textos passam a dizer o que ela não conta. É o
dinheiro que sai, segundo a [previsão](forecast.md), de hoje até 30 dias à
frente (contas atrasadas incluídas): contas previstas, faturas em aberto,
compras recorrentes no cartão e lançamentos sem conta. Ficam fora dessa soma os
pagamentos de fatura e os lançamentos com conta, que a análise já conta, e toda
receita. Também não entra a transferência entre contas próprias enquanto os dois
lados ainda são só previstos (a mesma regra de par da [previsão](forecast.md)): o
dinheiro continua com a pessoa. Se a entrada já foi lançada na outra conta, a
análise conta esse dinheiro, e a saída ainda prevista é dita.

- **Análise de compra** (`BUY_CASH`, `BUY_INSTALLMENT` e `WAIT`): último aviso de
  `recommendation.warnings`: "O caixa desta análise não conta R$ 1.470,88 em
  contas previstas e faturas com vencimento até 26/01/2027."
- **Insight "Compra viável"**: última frase da mensagem: "Não conta R$ 1.470,88
  em contas previstas e faturas com vencimento até 26/01/2027."

A data é o último dia do período. Cada moeda tem o seu total, sem conversão nem
soma entre moedas, a base primeiro e depois a ordem do catálogo ("R$ 1.470,88 e
US$ 20,00"). Sem nada de fora, os textos não mudam. Veredito e valores também
não mudam. O cálculo é um só (`UncountedOutflows`, em
`com.finora.api.forecast`).

## Cálculo por opção

```
nominalCost   = preço + frete + taxas
upfrontCost   = nominalCost                  (CASH)
              = frete + taxas                (INSTALLMENT — extras à vista)
monthlyBurden = valor da parcela             (INSTALLMENT; null para CASH)

presentValue (CASH ou taxa = 0) = nominalCost
presentValue (INSTALLMENT, taxa r > 0):
    PV = frete + taxas + Σ_{k=1..n} parcela / (1 + r)^k
```

O fator de desconto é calculado iterativamente com escala 10 e HALF_UP; o
resultado final é normalizado para 2 casas (HALF_UP). Com `r = 0` a comparação
degrada limpa para o custo nominal.

`cashAfterPurchase = availableCash − upfrontCostBase`, em moeda base
(`upfrontCostBase = upfrontCost` quando item e base têm a mesma moeda).

## Regras de segurança (bloqueantes)

| Código | Condição |
| --- | --- |
| `BUFFER_VIOLATION` | `cashAfterPurchase < minimum_cash_buffer` |
| `UPCOMING_EXPENSES` | sem `BUFFER_VIOLATION`, mas ponto mais baixo dos próximos 30 dias − `upfrontCostBase` < reserva; a mensagem cita o dia desse ponto |
| `INSTALLMENT_EXCEEDS_SURPLUS` | parcela > sobra média mensal (quando conhecida) |
| `INSTALLMENT_PRESSURE_HIGH` | (parcela + recorrentes) ÷ renda média > teto configurado |

Sem histórico, as verificações de sobra/renda **não bloqueiam**: viram avisos
não bloqueantes (`INSUFFICIENT_SURPLUS_HISTORY`, `INSUFFICIENT_INCOME_HISTORY`)
— a análise nunca finge certeza que os dados não sustentam.

## Recomendação

1. **Alguma opção segura** → vence o **menor valor presente**; empates: menor
   custo nominal, depois `CASH` antes de `INSTALLMENT`, depois menor id.
   Tipo `BUY_CASH` ou `BUY_INSTALLMENT`, com `reasonCodes` como
   `LOWEST_PRESENT_VALUE`, `NOMINAL_COMPARISON` (taxa 0),
   `CASH_DISCOUNT_WORTH_IT`, `INSTALLMENTS_BEAT_CASH_AT_RATE`,
   `PRESERVES_LIQUIDITY`.
2. **Nenhuma opção segura** → `WAIT`, com:
   - `requiredAdditionalCash` = menor `(upfront + reserva − ponto mais baixo)`
     positivo (sem lançamentos futuros, o ponto mais baixo é o caixa de hoje);
   - `estimatedMonthsToAfford` = teto de `requiredAdditionalCash ÷ sobra média`
     (apenas com sobra positiva conhecida; caso contrário null + aviso).
3. **Sem opções** → `NO_OPTIONS`.

A resposta expõe `assumptions` completos, análise por opção (custos, PV, caixa
após compra, issues) e explicação em pt-BR — a UI apenas apresenta.

## Disponibilidade da análise

A resposta carrega um estado explícito:

- `AVAILABLE` — todos os operandos têm leitura na moeda base (nativa ou
  convertida); premissas, opções e recomendação presentes;
- `EXCHANGE_RATE_REQUIRED` — a análise precisaria de cotação; **sem** premissas,
  **sem** análises de opção e **sem** recomendação;
- `RATE_STALE` — convertida, mas com cotação velha demais: figuras sim, veredito
  não (ver "Análise convertida").

`EXCHANGE_RATE_REQUIRED` é **HTTP 200**, não um erro. A requisição funcionou, o
item é perfeitamente legível e suas opções e histórico continuam acessíveis pelos
endpoints normais. O que falta é uma cotação. Devolver `WAIT` no lugar seria pior
que devolver nada: leria como conselho financeiro.

### Elegibilidade antes da aritmética

A elegibilidade é decidida **antes** da primeira subtração, razão ou comparação
de valor presente. Calcular valores mistos e escondê-los depois deixaria os
números errados a um refactor de distância de aparecerem. A projeção em moeda
base sobre a qual a aritmética opera só é construída depois que cada dimensão foi
provada homogênea.

Uma recomendação completa exige:

1. `item.currency` = moeda base, ou uma cotação aplicável item→base;
2. caixa disponível completo em moeda base (nativo ou convertido);
3. compromissos completos em moeda base (nativo ou convertido);
4. parcelas de cartão do próximo mês completas em moeda base (nativo ou convertido);
5. nenhuma opção ligada a cartão que fature em outra moeda;
6. histórico **ausente por completo**, **completo em moeda base** ou convertido
   por inteiro (renda e despesa, as duas);
7. lançamentos dos próximos 30 dias completos em moeda base (nativos ou
   convertidos).

Todos os motivos de bloqueio são reportados, não só o primeiro: quem tem item
estrangeiro *e* caixa misto merece ver os dois.

`cardOutstanding` **não** bloqueia. Ele aparece nas premissas, mas nenhuma regra
de recomendação divide ou subtrai com ele, então uma cobertura incompleta ali não
distorce conclusão nenhuma — e não deve suprimir uma análise válida.

O motivo `CARD_CONTEXT_INCOMPATIBLE` é defesa em profundidade: a escrita já recusa
vincular uma opção a um cartão de outra moeda (`WISHLIST_CURRENCY_MISMATCH`), e
tanto a moeda do item quanto a do cartão são imutáveis. Ele existe para dados que
cheguem por outro caminho, não para um fluxo alcançável pela API pública.

### Invariantes do contrato

O construtor canônico de `AnalysisResponse` recusa as combinações ilegais, não só
as fábricas: uma resposta indisponível com premissas, opções, recomendação ou
cotações, uma indisponível sem motivo, uma disponível sem premissas ou sem
recomendação, e as formas ilegais de `RATE_STALE`. A garantia é do tipo, não da
disciplina de quem chama.

### Moeda das mensagens

Toda mensagem em pt-BR da análise — explicação, avisos e issues de opção — é
formatada **na moeda do valor que cita**: a base para caixa, reserva e sobra; a
do item para o preço da opção. A moeda base é configurável, então uma análise pode
ser em dólares ou em ienes; imprimi-la com `R$` não seria um detalhe visual, seria
declarar um valor errado. Iene, sem centavos, não recebe casas decimais
inventadas.

### Sem lista de opções quando indisponível

Valor presente dentro de um item é homogêneo por construção: todas as opções, o
frete e as taxas herdam a moeda do item, e a taxa de oportunidade é adimensional.
Ainda assim a resposta indisponível **não** traz `OptionAnalysis`. Uma lista
ranqueada embaixo de um veredito indisponível lê como acessibilidade financeira.
As opções continuam visíveis onde sempre estiveram, no próprio item.

## Limitações conhecidas

- A janela de 3 meses é uma média simples; meses atípicos distorcem a projeção.
- Parcelas futuras não são reconciliadas contra orçamentos por categoria.
- A taxa de oportunidade é informada pelo usuário — o Finora não assume
  rendimento de investimento por conta própria.
- Projeção ≠ garantia: a linguagem do produto trata tudo como estimativa
  baseada nos dados atuais.
- **Só a cotação do próprio usuário converte.** Nenhuma cotação é buscada,
  inventada ou assumida como 1:1. Sem cotação aplicável a análise é recusada
  (`EXCHANGE_RATE_REQUIRED`), não estimada; com cotação velha demais, o veredito é
  retido (`RATE_STALE`). Ver a seção seguinte.
- A média de meses estrangeiros só é reconstruída por dia quando o histórico não
  está inteiro na moeda base; no caso comum (tudo em reais) não há consulta
  extra.

## Análise convertida (FX-S7)

Com cotações cadastradas ([câmbio](exchange-rates.md)), um item em USD é analisado
numa base BRL. Item e base **continuam separados**: nenhum valor em dólar é somado
a um valor em real.

### Quais valores estão em qual moeda

| Campo | Moeda |
| --- | --- |
| `OptionAnalysis.currency` | a do item |
| `nominalCost`, `presentValue`, `upfrontCost`, `monthlyBurden` | a do item (`currency`) |
| `nominalCostBase`, `upfrontCostBase` | a base (custo do item convertido) |
| `cashAfterPurchase` | a base |
| `assumptions.*`, `requiredAdditionalCash` | a base |

`nominalCostBase` e `upfrontCostBase` são iguais aos nativos quando item e base
têm a mesma moeda. O valor presente e os desempates continuam na moeda do item:
a taxa de oportunidade é adimensional, então comparar opções do mesmo item não
precisa de câmbio. As regras de segurança, que comparam com caixa, renda e
sobra, usam o valor convertido (`upfrontCostBase`; a parcela convertida).

### Como cada valor é convertido

- **Fotos do momento** (caixa, recorrentes, obrigações de cartão, parcelas do
  próximo mês) convertem na **data de referência** (`LocalDate.now(clock)`; o
  `Clock` vem injetado no controlador). Cotação posterior à data nunca é usada.
- **Histórico** converte cada grupo `(dia, moeda)` no **próprio dia** (a despesa
  de cartão no último dia do mês da fatura), soma os
  grupos já arredondados e divide por **um só divisor**: o número de meses em que
  houve movimento em qualquer moeda. É o oposto do divisor por moeda descrito acima,
  que continua valendo quando nada é convertido. A sobra média é a diferença das
  duas médias convertidas.
- **Cada valor** passa por uma conversão e um arredondamento (HALF_UP, nas casas da
  moeda de destino).
- Nada convertido é gravado em tabela financeira. Só se lê; o dono vem de
  `CurrentUserProvider`, e a cotação de outro usuário nunca participa.

### Três estados

| `availability` | Quando | O que vem |
| --- | --- | --- |
| `AVAILABLE` | todo operando tem leitura na base e nenhuma cotação passou do limite | premissas, opções, recomendação, `appliedRates` |
| `RATE_STALE` | tudo converte, mas a cotação mais antiga usada tem mais de 30 dias | premissas e opções **visíveis**, **sem** recomendação, um único motivo `RATE_STALE`, `appliedRates` |
| `EXCHANGE_RATE_REQUIRED` | falta cotação para algum operando | como antes: sem premissas, opções nem recomendação; `appliedRates` vazio |

`RATE_STALE` também é HTTP 200. Os números convertidos continuam visíveis para o
usuário decidir; só o veredito (comprar ou aguardar) é retido, porque seria
construído sobre um câmbio velho demais. O construtor canônico de
`AnalysisResponse` recusa as três formas ilegais: um `RATE_STALE` com
recomendação, sem premissas ou opções, sem ao menos uma cotação retida em
`appliedRates`, ou sem exatamente um motivo `RATE_STALE`.

Idade da cotação (`RatePolicy`): até 7 dias, sem aviso; de 8 a 30 dias, a
recomendação sai com um aviso que cita data e dias ("… é de 27/11/2026, 12 dias
antes: confira se ainda vale"); a partir de 31 dias, `RATE_STALE`.

### Transparência

`appliedRates` lista cada cotação realmente usada (par, taxa efetiva, data, idade,
`stale`/`actionableBlocked`), sem duplicar e em ordem estável. A explicação da
recomendação termina citando a conversão em pt-BR, com data `dd/MM/yyyy` e taxa
com vírgula: "Conversão feita com a cotação USD→BRL de 09/12/2026 (5,4321).".

### Cartão e mensagens

A análise do cartão compara o custo nominal com o limite **na moeda do cartão**,
que a elegibilidade já provou ser a do item; mensagens e valores dessa parte saem
formatados nela. Mensagens de pressão sobre o caixa mostram o valor do item e,
entre parênteses, o equivalente na base.

### Sem cotação, nada muda

Sem cotação aplicável o comportamento é o de antes da conversão: mesmos motivos
(`ITEM_CURRENCY_DIFFERS_FROM_BASE`, `AVAILABLE_CASH_INCOMPLETE`,
`INCOME_HISTORY_INCOMPLETE`, `EXPENSE_HISTORY_INCOMPLETE`, `COMMITMENTS_INCOMPLETE`,
`CARD_INSTALLMENTS_INCOMPLETE`, `CARD_CONTEXT_INCOMPATIBLE`), mesmas mensagens e
mesma ordem de `missingCurrencies`. A eles se soma `UPCOMING_CASH_INCOMPLETE`,
quando há lançamento futuro em moeda sem cotação. Quando só parte das moedas tem cotação, a
lista traz apenas as que ainda faltam.

### Tela

`AnalysisPanel` mostra, por opção, o valor na moeda do item e, embaixo, o
equivalente na base ("R$ 5.432,10 na moeda base"); caixa após a compra e premissas
em moeda base; a seção "Cotações aplicadas" com par, taxa, data e idade, e uma
etiqueta "Confira" (8 a 30 dias) ou "Desatualizada" (retida). Em `RATE_STALE` o
lugar da recomendação é ocupado por um bloco com o motivo (`role="status"`), sem
badge de veredito, e um único link "Atualizar o câmbio" para `/exchange-rates`.

### Divergências conhecidas com o desenho

- O desenho prevê `appliedRates` vazio quando item e base coincidem. A lista traz
  também as cotações usadas para converter caixa, histórico e recorrentes; só fica
  vazia quando nada precisou de câmbio.
- As médias convertidas ficam em `HistoricalAverage.converted` (aditivo), não em
  um componente novo.

### Casas decimais da base

Todo valor em moeda base (custos, caixa após a compra, premissas, médias)
sai arredondado às casas da própria moeda (`GroupConversion.round`, que usa
`setScale(getFractionDigits(), HALF_UP)`, como orçamento e dashboard): em base JPY
o JSON traz `2833`, nunca `2833.00`.

### Uma cotação usada em várias datas

A mesma cotação `(de, para, data)` pode servir a vários grupos (meses, renda e
despesa, saldo de hoje). `appliedRates` guarda **uma** entrada por cotação, a de
**maior idade**, como `TotalsConverter` e `BudgetService`. Assim, uma cotação de
01/09 usada em 01/11 aparece com 61 dias e retém a recomendação (`RATE_STALE`),
mesmo que outro uso dela tenha idade 0. Para cotação de histórico, `ageDays` conta
a partir do dia do lançamento, não de hoje; por isso a tela escreve "usada N dias
depois da cotação" e nunca "de hoje".

### Histórico diário

O histórico nativo e o convertido leem o `MonthlyFlowsReader` do dashboard:
grupos por data e moeda de lançamentos, parcelas e ajustes. O convertido os soma
por `TotalsConverter.ofDated`. Não há leitor próprio em `financialcontext`. A média
convertida de despesa é a soma das despesas convertidas que o dashboard mostra
nesses meses, dividida pelos meses com movimento.
