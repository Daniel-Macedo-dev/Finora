# Relatório anual

O relatório anual mostra, para um ano, a receita e a despesa de cada mês por
categoria e por moeda, com os valores nativos e os convertidos para a moeda base.
É uma leitura: nada convertido é gravado. O desenho completo está em
`docs/design/2026-12-08-cambio-e-relatorios.md` (RF-13, RF-14, RF-17 e seção 5.5).

## API

Pacote `com.finora.api.report`. Só o dono autenticado lê; o dono vem de
`CurrentUserProvider`, nunca do pedido, e dado de outro usuário não aparece.

| Rota | Resposta |
| --- | --- |
| `GET /api/reports/annual?year=YYYY` | `AnnualReportResponse` (JSON) |
| `GET /api/reports/annual.csv?year=YYYY` | CSV UTF-8, `Content-Disposition: attachment` e `Cache-Control: no-store` |

- **Ano.** Vai de 2000 ao ano corrente pelo `Clock` injetado. Ausente, não
  numérico ou fora da faixa: 422 RFC 9457 com `code = REPORT_YEAR_INVALID`.
- **Conteúdo.** São os fluxos do painel: o `MonthlyFlowsReader` é o único lugar
  que sabe o que é receita e despesa (lançamentos mais a despesa reconhecida de
  cartão), e o `TotalsConverter` o único que converte grupos datados. O relatório
  não tem regra de dinheiro própria.
- **Datas de conversão.** Lançamento: a data do próprio lançamento. Despesa de
  cartão: `min(último dia do mês de referência da fatura, hoje)`.
- **Forma.** `months[12]`, cada um com `byCategory[]` e `totals`
  (`income`, `expense`, `monthResult`, todos `CurrencyTotals` com `converted`), e
  `yearTotals` na mesma forma.
- **Categoria.** Cada `byCategory[]` traz `nativeByCurrency[]`, em que cada item
  tem a moeda, o valor nativo exato e o seu próprio `converted` (um
  `ConvertedTotal` na moeda base). O `converted` da categoria é a soma dos
  `converted` dos itens: só tem valor quando todos estão `COMPLETE`.
- **Sem categoria.** Um ajuste de crédito de cartão pode não ter categoria (e um
  lançamento também). Eles caem no balde fixo `categoryId = null`,
  `categoryName = "Sem categoria"`, para que a soma nativa das categorias feche
  com o total. O CSV usa a mesma linha, com `category` vazio.
- **Resultado do mês.** `monthResult.converted` do mês é `income.converted −
  expense.converted`, a diferença de dois totais já arredondados; nunca a
  conversão do líquido. O do ano é a soma dos 12 resultados mensais.
- **Ano e categoria: pior status.** `yearTotals` é a soma dos 12 totais mensais
  já arredondados (nada é reconvertido), e o `converted` da categoria é a soma
  dos seus itens. Toda soma convertida do relatório (`ConvertedSums`) tem o
  **pior status** das partes (`RATE_MISSING` > `PARTIAL` > `COMPLETE`) e só tem
  valor quando todas as partes são `COMPLETE`. Um ano com um mês sem cotação e
  onze meses convertidos é `RATE_MISSING`, sem valor e com `appliedRates` vazio
  (invariante do tipo), listando os pares sem cotação; nunca esconde a falha.
  `PARTIAL` lista as cotações aplicadas das partes que converteram.
- **Cotação antiga.** As constantes de P-05 já existem em
  `exchangerate/RatePolicy` (`STALE_WARN_DAYS = 7`, `STALE_WITHHOLD_DAYS = 30`) e
  chegam à resposta em cada `AppliedRate` (`stale`, `actionableBlocked`). O
  relatório não retém nada por idade: mostra o valor e o aviso.

## Regra de deriva (arredondamento por grupo)

As somas **nativas** das categorias são **exatas**: por moeda, a soma de
`byCategory` é igual a `totals.income` e `totals.expense`.

As somas **convertidas** podem diferir. A célula de categoria converte por grupo
`(data, categoria, moeda)` e arredonda cada grupo; o total converte por grupo
`(data, moeda)`, como o painel. Os arredondamentos por grupo não coincidem.

**Regra.** `totals` (e portanto `yearTotals`) é a fonte da verdade e bate com o
painel. A soma das células de categoria pode diferir dele em no máximo
`0,5 × (número de grupos (data, categoria, moeda) do período)` unidades da menor
casa da moeda base. A API **não** força as células a somar o total. A tela mostra
uma nota fixa, sem calcular nada: "a soma das categorias pode diferir do total em
centavos por arredondamento por grupo".

**Caso numérico** (também é um caso de teste): 2 despesas de `0,50 USD` no mesmo
dia, em 2 categorias, com a cotação `5,01`.

| Onde | Conta | Resultado |
| --- | --- | --- |
| Célula da categoria A | `0,50 × 5,01 = 2,505`, arredondado `HALF_UP` | `2,51` |
| Célula da categoria B | `0,50 × 5,01 = 2,505`, arredondado `HALF_UP` | `2,51` |
| Soma das células | `2,51 + 2,51` | `5,02` |
| `totals.expense` | grupo `(dia, USD)` = `1,00`; `1,00 × 5,01` | `5,01` |

A diferença é de 1 centavo, dentro do limite de `0,5 × 2 = 1`.

## CSV

Colunas fixas: `year,month,category,type,currency,native_amount,base_currency,converted_amount,rate_dates,status`.

- Uma linha por item de `nativeByCurrency[]` do JSON, na mesma ordem (mês,
  categoria, moeda), com o mesmo `converted`: a linha é gerada a partir da
  própria resposta do JSON, então os dois não divergem.
- `native_amount` e `converted_amount` usam as casas da própria moeda (iene sem
  casas), nunca `MoneyRules.normalize(..).toPlainString()`.
- `converted_amount` fica **vazio** quando `status` não é `COMPLETE`: nunca o valor
  nativo e nunca zero.
- `rate_dates` lista as datas de cotação usadas, separadas por `;`. É proveniência
  (de onde veio o valor), **não** reprodução: a cotação é editável e removível e o
  valor dela não está no arquivo.
- A escrita passa pelo `CsvWriter` de `common/csv`, que prefixa com `'` a célula
  de texto que começa com `=`, `+`, `-`, `@`, tab ou CR.

## Tela `/reports`

`apps/web/src/features/reports`. O web não calcula regra financeira: mostra o que
a API devolveu.

- Seletor de ano (do ano corrente para trás), tabela de 12 meses por categoria,
  nativo por moeda e convertido ao lado, sempre com a moeda (`Money`,
  `CurrencyTotal`, `CurrencyStat`).
- Todo valor convertido mostra "convertido a <taxa> de <data>"; um valor sem
  `amount` mostra a lista dos pares sem cotação, com o link para "Câmbio".
- `converted` é opcional nos tipos: sem ele a tela cai para a exibição só nativa.
- A nota fixa da regra de deriva aparece sob a tabela.
- "Baixar CSV" usa `api.getBlob('/reports/annual.csv?year=…')` e entrega o arquivo
  ao navegador; tem estados de carregando, vazio, erro e baixando.
- Rota só online: não entra em `offlineRouteSupported`.

## Testes

- Vitest de `features/reports` (`reports.test.tsx`): dados, cotação ausente e
  parcial, `converted` ausente, estados (carregando, vazio, erro), ano e download
  do CSV. E o E2E `apps/web/e2e/annual-report.spec.ts`.
- `AnnualReportApiTest`: forma, 12 meses, somas nativas exatas com 1 ajuste de
  cartão sem categoria no balde "Sem categoria", o caso numérico da deriva acima
  (2,51 + 2,51 nas células contra 5,01 no total), o ano como soma dos meses
  arredondados, cotação ausente e parcial, concordância com o painel, isolamento
  entre usuários e ano inválido (RFC 9457).
- `AnnualReportCsvTest`: cabeçalhos e colunas fixas, o CSV contra o JSON linha a
  linha, `converted_amount` vazio quando o status não é `COMPLETE`, o iene sem
  casas decimais, texto à prova de fórmula e isolamento entre usuários.
  Ambos usam `AnnualReportSupport` e datas relativas ao `Clock`, no ano anterior.
