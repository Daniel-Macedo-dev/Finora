# Fallbacks de BRL removidos

Registro de que os fallbacks de apresentação monetária em reais **foram
removidos** do frontend. Antes, uma tela sem a moeda à mão ainda formatava em
reais, o que rotulava como `R$` qualquer valor estrangeiro.

## O que foi removido

- `formatBRL` e o formatador `brl` de `apps/web/src/lib/format.ts`. O arquivo
  segue com datas, meses, percentuais e `parsePercentInput`; dinheiro se formata
  com `formatMoney` (`src/lib/money.ts`) ou com `<Money>`.
- O valor padrão `'BRL'` da propriedade `currency` de `<Money>`.
- `MoneyRules.formatBrl` na API, que já não tinha chamadores.

## Estado atual

- `<Money>` exige `currency` (`CurrencyCode`). Esquecê-la é erro de tipo, e
  `npm --prefix apps/web run typecheck` prova que não resta chamada sem moeda.
- Código novo de UI passa a moeda do próprio recurso; moedas diferentes não se
  somam (`CurrencyTotals`).
- Os testes de `<Money>` cobrem BRL, USD (nunca `R$`) e JPY (sem centavos).
- Criação enfileirada (meta, orçamento, item da lista de desejos) é mostrada,
  na linha e no formulário, na moeda do payload; sem ela, na base carimbada na
  entrada; sem carimbo, em BRL, como o servidor lê a entrada antiga. A base
  atual nunca entra. A regra está em
  `apps/web/src/features/offline-sync/queuedCurrency.ts`.
- Opções e preços não têm moeda própria: são mostrados na moeda do item, seja
  ele salvo no servidor ou ainda na fila (pela regra acima).
- Uma opção ou um preço criado agora sob um item enfileirado sem carimbo é
  carimbado em BRL, a moeda do item.
- Ao editar e reenviar um lançamento já salvo no servidor, o diálogo espera a
  leitura do registro (ou diz que não foi possível lê-lo) e não usa a moeda da
  conta escolhida. A moeda do snapshot do conflito e a do payload continuam
  valendo primeiro.

## Guardas contra a volta

Testes de feature varrem os arquivos de produção com `import.meta.glob` e falham
se o nome `formatBRL` reaparecer: contas, cartões, metas, conversões legadas,
notificações, importação de extratos, lista de desejos e comparação de conflito
offline. Elas ficam, mesmo sem a função existir, porque o nome voltar por
descuido é o modo mais provável de a regressão acontecer. As guardas das
notificações e da lista de desejos afirmam também quais arquivos leram, para que
um glob que deixasse de casar não passe para sempre sem olhar nada.
