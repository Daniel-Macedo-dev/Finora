# Conversão de câmbio: conversor, `converted` e `/convert`

Este doc descreve a fatia FX-S4 do desenho
[`docs/design/2026-12-08-cambio-e-relatorios.md`](design/2026-12-08-cambio-e-relatorios.md)
(seções 5.2, 5.3 e 5.4). O razão de cotações em si (tabela, entidade, CRUD,
importação) está em `docs/exchange-rates.md`; aqui está o que **lê** o razão para
converter valores.

A conversão é sempre um cálculo de leitura. **Nenhum valor convertido é gravado
em tabela financeira**: as quantias continuam na moeda em que nasceram e o
convertido é recalculado a cada resposta.

## Peças

| Peça | Onde | O que faz |
| --- | --- | --- |
| `CurrencyConverter` | `exchangerate/` | Classe pura e sem estado: `RateBook` + valor + par + data entram, `ConversionResult` sai. Não acessa banco nem relógio. |
| `RateBook` | `exchangerate/` | As cotações de um dono já carregadas, indexadas por `(from, to)` e data, mais a moeda base dele. Responde "a cotação de maior `rate_date <= D`" do par. |
| `RateBookLoader` | `exchangerate/` | Carrega o `RateBook` do dono com **uma** consulta (`findRateWindow` ou `findRateBook` do `ExchangeRateRepository`). A moeda base entra sempre no conjunto, porque a cruzada passa por ela. Nunca grava. |
| `ConversionResult` | `exchangerate/` | `sealed`: `Converted(amount, currency, rate)` ou `RateMissing(from, to, asOf)`. |
| `RatePolicy` | `exchangerate/` | As duas constantes de idade da cotação (abaixo). |
| `ConvertedTotal`, `AppliedRate`, `MissingRate` | `common/money/` | Os tipos de resposta. Ficam em `common` para `CurrencyTotals` não depender de `exchangerate`. |
| `ExchangeRateConvertController` | `exchangerate/` | `GET /api/exchange-rates/convert`. |

## Regras do conversor

1. **Data.** Para converter na data `D`, vale a cotação de **maior
   `rate_date <= D`** do par. Cotação posterior a `D` nunca é usada, mesmo sendo
   a única. Não há calendário de feriados: fim de semana e feriado caem na
   cotação anterior por esta mesma regra.
2. **Direção.** A cotação direta (`from→to`) e a inversa (`to→from`) são julgadas
   **juntas** pela regra 1: vale a de maior data; em empate, a direta.
3. **Cruzada.** Só quando **nem direta nem inversa** existem, e só pela **moeda
   base do dono** (`from→base` e `base→to`, cada perna resolvida pelas regras 1
   e 2). O par que o usuário registrou vence mesmo sendo mais antigo que uma
   cruzada. Nenhuma outra moeda serve de ponte. A data aplicada da cruzada é a da
   perna **mais antiga**. Quando `from` ou `to` já é a base e não há cotação do
   par, não existe cruzada.
4. **Um arredondamento.** Cada perna é uma fração exata (direta = `taxa/1`,
   inversa = `1/taxa`). O resultado é `valor × n₁ × n₂ / (d₁ × d₂)`, com o produto
   exato em `BigDecimal` e **uma única** `divide(denominador, casasDoDestino,
   HALF_UP)`. Nada é arredondado antes (nem taxa, nem valor intermediário). JPY
   tem 0 casas; as demais moedas, 2. `MoneyRules.normalize` **não** é reaplicado:
   ele devolveria `2833.00` para JPY. Números negativos arredondam
   simetricamente (`HALF_UP` é "para longe do zero" no meio).
5. **Mesma moeda.** `from == to` devolve o próprio valor, sem taxa
   (`Converted.rate == null`) e sem arredondar.
6. **Ausência.** Sem cotação aplicável o resultado é `RateMissing`. Esse tipo
   **não tem campo de valor**: nunca 1:1, nunca o valor original, nunca zero.
   Como `ConversionResult` é `sealed`, um `switch` sem `default` faz o
   compilador recusar um ramo esquecido.

Exemplos fixos (`CurrencyConverterTest`): `100,00 BRL × 28,3333 = 2833 JPY` e
`10,00 USD × 5,4321 = 54,32 BRL`; inversa de `BRL→USD = 7` sobre
`1.000.000.000,00 USD` dá `142.857.142,86 BRL` (multiplicar pelo inverso
arredondado daria `.90`); cruzada `1,00 USD × 1,004 × 1,004 = 1,01 EUR` (arredondar
a perna antes daria `1,00`).

### Idade da cotação: `RatePolicy`

A conversão usa sempre a cotação mais recente até `D`. A idade (`D - rate_date`,
na cruzada a da perna mais antiga) só decide o que se **diz** sobre ela:

| Constante | Valor | Efeito |
| --- | --- | --- |
| `RatePolicy.STALE_WARN_DAYS` | 7 | idade `> 7`: `AppliedRate.stale = true`; a tela avisa |
| `RatePolicy.STALE_WITHHOLD_DAYS` | 30 | idade `> 30`: `AppliedRate.actionableBlocked = true`; o valor convertido continua visível, mas o veredito acionável (análise de compra, orçamento, insight agregado) é retido |

São os padrões recomendados do mantenedor (P-05). Se a resposta for outra, muda
só o valor dessas duas constantes; `isStale` e `isActionableBlocked` são o único
lugar onde os limites são comparados. Nos limites: 7 dias não é antiga, 8 é;
30 não bloqueia, 31 bloqueia.

### Somar fluxos

Um total de fluxos (por exemplo, as despesas do mês) converte **cada grupo
`(data, moeda)`**, arredonda o grupo e soma os grupos arredondados. Não se
converte lançamento a lançamento (custo) nem a soma do mês numa taxa única
(erro). A diferença para a soma lançamento a lançamento é de no máximo
`0,5 × (nº de grupos)` unidades da menor casa da moeda base. Quem soma é o
consumidor (painel, orçamentos, relatório: fatias FX-S5 em diante); esta fatia
entrega o conversor, o `ConvertedTotal` e o `RateBookLoader`.

Duas regras desse somatório têm um único lugar, no pacote `exchangerate`:
`AppliedRates.keepOldest` e `AppliedRates.merge` listam uma `AppliedRate` por
`(from, to, rateDate)`, ficando com a de maior `ageDays()` quando a mesma
cotação serviu a vários dias (no empate, a já guardada; taxa nula é ignorada), e
`ConvertedAmounts.round` alinha o valor às casas da moeda base com
`setScale(fractionDigits, MoneyRules.ROUNDING)`, sem `MoneyRules.normalize`, que
alargaria um iene para "2833.00". Fatias novas (insights, relatório anual) usam
esses métodos em vez de cópias privadas.

## Formato de `converted`

Existe **um só** formato, `ConvertedTotal`, e ele mora no `CurrencyTotals` do
campo que converte (decisão D-23 do desenho). Não há campo irmão
(`incomeConverted`).

```jsonc
// CurrencyTotals: campos atuais inalterados, mais:
"converted": {
  "currency": "BRL",               // sempre a moeda base
  "amount": 54.32,                 // número JSON; NULO sempre que status != COMPLETE
  "status": "COMPLETE",            // COMPLETE | PARTIAL | RATE_MISSING
  "appliedRates": [ {              // ordenadas por (from, rateDate)
    "from": "USD", "to": "BRL",
    "direction": "DIRECT",         // DIRECT | INVERSE | CROSS
    "rate": "5.4321000000",        // STRING decimal, 10 casas, só exibição
    "rateDate": "2026-12-08",      // a mais antiga, se cruzada
    "ageDays": 0,
    "stale": false,
    "actionableBlocked": false,
    "source": "MANUAL"             // MANUAL | CSV_IMPORT | MIXED
  } ],
  "missing": [ { "from": "EUR", "to": "BRL", "fromDate": "...", "toDate": "..." } ]
}
```

- **Status disjuntos e determinísticos.** `COMPLETE`: todo grupo foi resolvido
  (convertido ou já na moeda base). `PARTIAL`: pelo menos um grupo estrangeiro
  convertido e pelo menos um sem cotação. `RATE_MISSING`: nenhum grupo
  estrangeiro convertido e pelo menos um sem cotação (um grupo já em moeda base
  não conta como convertido). `ConvertedTotal.of(...)` deriva o status em um só
  lugar, e o construtor recusa `amount` presente fora de `COMPLETE` ou `missing`
  não vazio em `COMPLETE`: um subconjunto convertido nunca se apresenta como total.
- **Compatibilidade.** Nenhum campo existente de `CurrencyTotals` muda de
  significado. `baseComplete` continua dizendo "tudo já estava em moeda base" e
  `baseTotal` continua nulo para um conjunto estrangeiro; quem precisa do valor
  convertido lê `converted.status` e `converted.amount`. A única diferença no JSON
  é a chave nova `converted` (`null` onde não há conversão).
- **Como preencher.** As fábricas (`of`, `ofSnapshots`, `single`, `empty`) devolvem
  `converted = null`; o construtor de 8 argumentos continua existindo e também
  deixa `null`. Consumidores usam `withConverted(ConvertedTotal)`, que devolve a
  cópia preenchida sem tocar nos outros campos; ninguém monta o record à mão.
- **JSON.** Valores monetários continuam número JSON; só `rate` é string, para um
  `number` de JavaScript não perder as 10 casas. Datas ISO-8601.

## `GET /api/exchange-rates/convert`

`?from=USD&to=BRL&amount=10.00[&date=2026-12-08]`, autenticado, sem CSRF (é
`GET`). O dono vem sempre de `CurrentUserProvider`; as cotações de outro usuário
nunca respondem. A cruzada usa a moeda base **do dono que pergunta**. `date`
ausente vale hoje pelo `Clock` injetado. Códigos de moeda são aceitos sem
diferenciar maiúsculas.

Resposta 200:

```jsonc
{
  "availability": "AVAILABLE",       // AVAILABLE | RATE_MISSING
  "from": "USD", "to": "BRL",
  "amount": 10.00,
  "date": "2026-12-08",              // a data pedida (asOf)
  "convertedAmount": 54.32,          // nas casas da moeda de destino; nulo se RATE_MISSING
  "appliedRate": { /* AppliedRate, com rateDate */ },
  "missing": null                    // MissingRate quando RATE_MISSING
}
```

Sem cotação aplicável a resposta continua 200 (é dado de produto, não erro):
`availability = RATE_MISSING`, `convertedAmount = null`, `appliedRate = null` e
`missing = {from, to, fromDate, toDate}`. Nunca devolve o valor original, 1:1 ou
zero.

Erros (RFC 9457, 422, campo `code`; parâmetro ausente ou mal formado é 400):

| `code` | Quando |
| --- | --- |
| `CURRENCY_UNSUPPORTED` | `from` ou `to` fora do catálogo de 8 códigos |
| `EXCHANGE_RATE_SAME_CURRENCY` | `from == to` |
| `EXCHANGE_RATE_FUTURE_DATE` | `date` posterior a hoje pelo `Clock` (hoje é aceito) |
| `EXCHANGE_RATE_AMOUNT_INVALID` | `amount <= 0` ou maior que `999999999999.99` |
| `CURRENCY_FRACTION_INVALID` | mais casas que a moeda de **origem** aceita (`100.50` em JPY) |

## Limites desta fatia

- O endpoint carrega, por pedido, só as cotações vigentes na data pedida
  (`loadAsOf`: no máximo 56 linhas, um por par ordenado). Os totais em lote
  (`loadWindow`, cartão em `min(fim do mês, hoje)`, relatório anual) são dos
  consumidores das fatias seguintes.
- Nenhum consumidor existente (painel, contas, orçamentos, insights, análise de
  compra) passa a converter aqui: continuam devolvendo `converted = null`.
- Cotação não entra na lista de dados que bloqueiam a troca da moeda base.

## Testes

- `CurrencyConverterTest`: RF-04 a RF-07 (data, arredondamento, direta, inversa,
  as 4 cruzadas, empate, ausência) e os limites de 7/8/30/31 dias.
- `RateBookTest` e `RateBookLoaderTest`: índice por par e data; carga por dono,
  janela e moeda base.
- `ExchangeRateConvertApiTest`: sucesso, validação, isolamento entre donos e
  `RATE_MISSING`, com datas relativas ao `Clock`.
- `CurrencyTotalsTest` e `ConvertedTotalTest`: fábricas com `null`, construtor
  de 8 argumentos, `withConverted`, invariantes de `ConvertedTotal` e JSON.
