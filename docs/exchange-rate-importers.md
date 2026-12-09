# Importadores de arquivos de referência (câmbio)

Fatia FX-S12. Dois adaptadores sobre o SPI de FX-S2 (`ReferenceFileImporter`),
mais o seletor de formato no diálogo "Importar cotações". Os arquivos são
lidos **offline**: o usuário baixa o arquivo na fonte e o envia; o Finora não
busca nada na rede (ver `docs/exchange-rates.md` e `docs/roadmap.md`, fora de
escopo).

## Como o formato é escolhido

`POST /api/exchange-rates/import/preview` e `POST /api/exchange-rates/import`
aceitam o parâmetro opcional `format` (query), padrão `internal`. O valor é o
`id()` de um bean `ReferenceFileImporter`; um id desconhecido é
`EXCHANGE_RATE_IMPORT_INVALID`, com a lista dos ids aceitos e sem ecoar o valor
pedido.

| `format` | Arquivo | Classe |
| --- | --- | --- |
| `internal` | CSV do Finora `date,from,to,rate` (ver `docs/exchange-rates.md`, "Contrato do CSV de importação") | `ExchangeRateCsvImporter` |
| `ptax` | fechamento diário do Banco Central do Brasil | `importer/PtaxReferenceFileImporter` |
| `ecb` | histórico das taxas de referência do Banco Central Europeu | `importer/EcbReferenceFileImporter` |

Um adaptador **só lê**: devolve linhas do contrato interno
(`SourceRow(line, date, from, to, rate)`, ainda texto). Catálogo de moedas,
datas futuras, duplicatas (no arquivo e no razão), limites e gravação são os de
sempre, em `ExchangeRateCsvImporter.read` e no serviço, iguais para os três
formatos. A pré-visualização e a gravação releem o mesmo arquivo com o mesmo
`format`. O dono do dado continua vindo de `CurrentUserProvider`: os
adaptadores nunca veem usuário.

## `ptax`: fechamento diário do BCB

- Fonte: histórico de cotações em
  <https://www.bcb.gov.br/estabilidadefinanceira/historicocotacoes>; o arquivo
  de um dia é publicado em
  `https://www4.bcb.gov.br/Download/fechamento/AAAAMMDD.csv`.
- Layout: **sem cabeçalho**, separador `;`, vírgula decimal, data `DD/MM/AAAA`,
  oito colunas:
  `Data;Código da moeda;Tipo;Moeda (ISO);Taxa compra;Taxa venda;Paridade compra;Paridade venda`.
  Exemplo sintético: `02/01/2024;220;A;USD;4,8506;4,8512;1,0000;1,0000`.
- Mapeamento: cada linha vira `(data, <ISO>, BRL, taxa)`, isto é, quantos reais
  vale 1 unidade da moeda. A taxa é a **média exata** de compra e venda
  (`BigDecimal`, sem `double`): `(4,8506 + 4,8512) / 2 = 4.8509`. As colunas de
  paridade e o código/tipo da moeda não são lidos. Se a média precisar de mais
  de 10 casas (entradas com 10 casas e médias que não fecham), a linha é
  inválida (`EXCHANGE_RATE_INVALID`), nunca arredondada.
- Pulado, e **não é erro**: moedas fora do catálogo (`BRL USD EUR GBP CAD AUD
  CHF JPY`); o arquivo lista cerca de 35. Linhas puladas não entram em
  "Linhas lidas".
- Linha com número de colunas diferente de oito: `ROW_FIELD_COUNT_INVALID`.
  Data que não é `DD/MM/AAAA` ou não existe no calendário: `DATE_INVALID`.
  Compra ou venda que não é decimal **acima de zero** com vírgula (`x7q9`,
  `1.234,50`, vazio, `0,0000`, negativo): `EXCHANGE_RATE_INVALID`. A conferência
  é feita **antes** da média, nas duas pernas: `0,0000;5,0000` não vira `2.5`. A mensagem de cada linha nunca contém o conteúdo da
  célula.

## `ecb`: histórico em euros do BCE

- Fonte: taxas de referência do euro,
  <https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html>;
  o histórico é o zip
  `https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist.zip`, que contém
  `eurofxref-hist.csv`. O usuário **descompacta** e envia o CSV.
- Layout: separador `,`, cabeçalho `Date,USD,JPY,BGN,...,ZAR,` (com vírgula
  final), uma linha por data `AAAA-MM-DD`, cada célula em unidades da moeda por
  **1 EUR**, ou `N/A` quando não publicada.
- Mapeamento: cada célula publicada de uma moeda do catálogo vira
  `(data, EUR, <moeda da coluna>, taxa)`, com a base no euro:
  `1,0900` em `USD` é "1 EUR = 1,0900 USD". A taxa vai como está na célula
  (ponto decimal); a regra de casas é a do contrato interno.
- Pulado, e **não é erro**: colunas fora do catálogo e células `N/A`. Uma coluna
  `EUR` não existe no arquivo e, se existisse, também seria pulada.
- O cabeçalho precisa ser `Date` (sem distinguir maiúsculas) seguido **só** de
  códigos de 3 letras, com ao menos um; a vírgula final publicada (uma célula
  vazia no fim) é aceita. Senão, `EXCHANGE_RATE_IMPORT_INVALID`.
- Linha de dados: tem as mesmas células do cabeçalho, e só a **única** célula
  vazia da vírgula final é descartada. Qualquer outra contagem é
  `ROW_FIELD_COUNT_INVALID` (duas vírgulas finais contam como erro, não como a
  vírgula final). Uma célula de moeda **vazia** é tratada como `N/A`: pulada.
- Data inválida: **uma** linha `DATE_INVALID` por data, não uma por moeda.
  Célula de moeda que não é decimal acima de zero (`0`, `0.0`, negativo, texto):
  `EXCHANGE_RATE_INVALID` só para aquele par.

## Limites e erros de arquivo

- **2 MB** por arquivo, conferido pelo serviço antes de ler
  (`EXCHANGE_RATE_FILE_TOO_LARGE`); o limite do servlet continua 5 MB.
- **20.000 linhas** de dados por arquivo, **depois da expansão**. No `ecb` uma
  data rende uma linha por moeda do catálogo publicada: o histórico completo
  passa do limite, então recorte o período antes de enviar (uma linha de data
  com as 7 moedas do catálogo que o BCE publica, `USD JPY GBP CHF AUD BRL CAD`,
  rende 7; cerca de 2.800 datas cabem). O leitor para ao passar de 20.000
  linhas, sem acumular o resto. No `ecb` o arquivo também não pode ter mais de
  20.000 linhas de data.
- `EXCHANGE_RATE_IMPORT_INVALID` (422), mensagem sem conteúdo do arquivo: texto
  que não é UTF-8 ("O arquivo precisa estar em UTF-8."; um arquivo Latin-1 com
  acento falha assim; BOM é aceito), arquivo vazio (`ptax`), cabeçalho
  inválido (`ecb`), mais de 20.000 linhas, CSV malformado (`ecb`).
- Linhas em branco são ignoradas mas contam na numeração, e a numeração é a
  linha física do arquivo (CRLF, LF e CR sozinho).
- Datas futuras (pelo `Clock` injetado) são `EXCHANGE_RATE_FUTURE_DATE`; esta
  regra é do leitor compartilhado, não dos adaptadores.

## Entradas recusadas

O que derruba o **arquivo** (422 `EXCHANGE_RATE_IMPORT_INVALID`, mensagem sem
conteúdo do arquivo) e o que vira só **linha** inválida:

| Formato | Arquivo inteiro recusado | Só a linha é inválida |
| --- | --- | --- |
| `ptax` | vazio; não UTF-8; a primeira linha não vazia não começa com uma data `DD/MM/AAAA` (cabeçalho copiado, CSV do Finora enviado como PTAX); mais de 20.000 linhas | linha que começa com data mas não tem 8 colunas (`ROW_FIELD_COUNT_INVALID`); data, compra ou venda ilegíveis, zero ou negativas |
| `ecb` | vazio; não UTF-8; CSV malformado; cabeçalho que não seja `Date` + códigos de 3 letras (`date,from,to,rate`, `Date,Description,Amount`); mais de 20.000 linhas de data ou de cotações depois da expansão | linha com contagem de células diferente do cabeçalho; data inexistente; célula que não é decimal acima de zero |

O PTAX não tem cabeçalho: só a **primeira** linha não vazia é conferida como
data; as outras linhas são julgadas uma a uma.

## A tela

No diálogo "Importar cotações" o seletor "Formato do arquivo" vem antes do
campo do arquivo. Padrão: "CSV do Finora (date,from,to,rate)"; as outras
opções são "PTAX do Banco Central (fechamento diário)" e "Banco Central Europeu
(histórico em EUR)", cada uma com um texto curto do que o arquivo precisa ser.
O `format` vai na query da pré-visualização **e** da gravação (o mesmo valor, o
mesmo arquivo). Trocar o formato descarta a recusa da leitura anterior e mantém
o arquivo escolhido; depois da pré-visualização o seletor não aparece (o
formato lido é mostrado na linha "Arquivo: …. Formato: …."), e "Escolher outro
arquivo" volta ao seletor com o formato mantido. Reabrir o diálogo volta ao
formato do Finora. O front não calcula nada: mostra o que a API devolve; só as
frases sobre o layout esperado e o motivo de cada linha inválida mudam com o
formato (`features/exchange-rates/messages.ts`).

## Como foi conferido

Os layouts acima seguem a descrição publicada nas páginas citadas, e os testes
usam amostras **sintéticas** (`PtaxReferenceFileImporterTest` e
`EcbReferenceFileImporterTest`, datas relativas ao relógio). Nenhum arquivo real
foi baixado nem lido ao escrever os adaptadores (a tarefa proíbe rede), e os
repositórios não guardam dado real. Antes de confiar num formato com um arquivo
novo da fonte, rode a pré-visualização: ela não grava nada, e uma mudança de
layout aparece como linhas inválidas ou erro de cabeçalho.

## Como acrescentar um adaptador

1. Crie uma classe `@Component` em `exchangerate/importer/` que implemente
   `ReferenceFileImporter`: `id()` estável (é o valor de `format`) e
   `parse(InputStream)`.
2. `parse` só lê. Devolva `SourceRow` com data `AAAA-MM-DD`, moedas e taxa com
   ponto decimal; uma linha ilegível vira `SourceRow.malformed(line)`, ou
   células em branco para que o leitor compartilhado dê o código certo. Um
   problema do arquivo todo é `BusinessRuleException` com
   `EXCHANGE_RATE_IMPORT_INVALID`, sem conteúdo do arquivo na mensagem.
3. Sem estado: o bean é compartilhado entre requisições. Limite as linhas
   (20.000) antes de acumular.
4. Não edite `ExchangeRateCsvImporter`, o registro nem o serviço: o registro
   pega todos os beans e recusa dois com o mesmo id na subida.
5. Acrescente o teste `*ReferenceFileImporterTest`, rodando o adaptador por
   `new ExchangeRateCsvImporter(Clock.fixed(...)).read(adaptador, bytes)`, com
   amostra sintética, e uma opção em `IMPORT_FORMATS`
   (`features/exchange-rates/messages.ts`) com o seu `ImportFormat`.
