# Fila de mutações offline, idempotência e resolução de conflitos

## Escopo

O modo offline deixou de ser somente leitura. Um conjunto explícito de operações
seguras pode ser registrado sem conexão, fica criptografado no dispositivo e é
enviado ao servidor quando o aplicativo volta a ter rede.

O servidor continua sendo a autoridade. Nenhuma mutação é duplicada, sobrescrita,
mesclada ou descartada silenciosamente.

### Aplicativo para Windows: sem escrita offline

Tudo o que este documento diz sobre registrar sem conexão vale para a versão web.
No aplicativo para Windows a API roda no mesmo computador e **nada novo entra na
fila**, nem como mudança nova nem como revisão. O aplicativo se reconhece pelo
`Electron/` no user agent (`lib/desktop.ts`); `queue` e `reviseAndRetry` recusam
ali. Salvar sem resposta da API falha na hora e o formulário fica como foi
digitado. Criar, atualizar, desbloquear e ler a cópia offline não mudam.

O que a versão 1.1.0 deixou na fila não se perde. A central de sincronização
continua enviando (manual e automaticamente), com "Tentar novamente", "Manter o
do servidor" e "Descartar", e mostra em cada criação ou edição o que foi
digitado, em texto que pode ser selecionado. Valores aparecem com a moeda quando
ela é conhecida, e como número simples quando não é. Não há "Editar e tentar de
novo": uma linha recusada ou em conflito é lida, removida e digitada outra vez,
com conexão. "Aplicar minha alteração" fica de fora enquanto houver na fila uma
mudança posterior do mesmo registro. Depois que ela é enviada, a opção volta; a
comparação mostra o que o servidor tinha quando recusou, e aplicar sobre uma
versão antiga gera um novo conflito com o valor atual.

Uma mudança da 1.1.0 que ainda espera envio conta como possivelmente enviada:
ela é enviada primeiro e só então pode ser removida.

### Domínios suportados

| Recurso | Criar | Editar | Excluir |
| --- | --- | --- | --- |
| Transações comuns | sim | sim | sim |
| Orçamentos | sim | sim | sim |
| Metas | sim | sim | sim |
| Itens da lista de desejos | sim | sim | sim |
| Opções de compra | sim | sim | sim |
| Observações manuais de preço | sim (somente histórico) | sim | sim |

### Fluxos deliberadamente não suportados offline

Login, logout, cadastro, perfil, senha, contas, categorias, cartões de crédito,
compras de cartão, pagamentos e ajustes de fatura (e seus estornos), importação
de extratos (upload, mapeamento, confirmação, desfazer), regras de categorização,
ciclo de vida de recorrentes (executar, retry, pular, reagendar, estornar),
aporte em metas, execução de compra da lista de desejos, conversão de crédito
legado, ações de notificação, preferências, captura de preço da opção atual e
atualização da opção vinculada.

Não é omissão. Cada um desses fluxos depende do estado do servidor no instante em
que roda, ou mantém sua própria trilha de auditoria e sua própria âncora de
idempotência. Reproduzi-los horas depois, a partir de uma fila, produziria um
resultado que ninguém pediu.

Transações **geradas** por esses fluxos — importadas, de recorrente, de compra da
lista de desejos, de crédito legado e registros convertidos — também não podem ser
alteradas pelo endpoint de sincronização. Elas são editadas ou desfeitas na área
que as criou.

## Endpoint

`POST /api/offline-sync/mutations` reenvia um lote de mutações registradas offline.
Exige sessão e CSRF como qualquer outra escrita. O proprietário vem da sessão: o
corpo não tem onde nomear um usuário para gravar em nome dele (`ownerUserId`,
abaixo, só serve para recusar).

O corpo é o [envelope de mutação](#envelope-de-mutação). Um `Content-Length`
declarado acima de 2 MiB é recusado antes de o corpo ser lido.

A resposta é `{ results: [...] }`, com um resultado por mutação, na ordem de envio:

```jsonc
{ "clientMutationId", "resourceType", "operation", "status",
  "clientResourceId", "resourceId", "version", "result", "conflict", "error" }
```

`status` é um dos valores de [Resultados](#resultados). `ALREADY_APPLIED` reconhece o
recibo sem reaplicar o efeito, `CONFLICT` traz o valor do servidor e as resoluções
possíveis e `REJECTED` traz `code` e `detail`.

| HTTP | Quando |
| --- | --- |
| `200` | lote processado, mesmo com mutações recusadas: o status é por operação |
| `401` | sem sessão |
| `403` | sem CSRF |
| `409` | `SYNC_ACCOUNT_MISMATCH`: a fila é de outra conta |
| `422` | o lote inteiro é inválido (`SYNC_BATCH_TOO_LARGE`, `SYNC_BATCH_PAYLOAD_TOO_LARGE`) |

## Envelope de mutação

```jsonc
{
  "ownerUserId": 7,                   // opcional: a conta dona da fila
  "mutations": [
    {
      "clientMutationId": "uuid",     // chave de idempotência estável
      "resourceType": "TRANSACTION",  // lista fechada
      "operation": "CREATE",          // CREATE | UPDATE | DELETE
      "target": { "clientResourceId": "uuid" }, // ou { "serverId": 12 }
      "baseVersion": 3,               // obrigatório em UPDATE/DELETE
      "baseCurrency": "BRL",          // opcional: a moeda base que o cliente viu ao enfileirar
      "payload": { }                  // validado por um record tipado
    }
  ]
}
```

`baseCurrency` é opcional e **não é autoridade**: é a moeda base que o aparelho
enxergava quando a mutação foi enfileirada, e serve só para o servidor recusar
uma repetição feita depois que a base mudou (ver
[Moeda base e mutações dependentes dela](#moeda-base-e-mutações-dependentes-dela)).
Um código que não seja uma moeda suportada é `REJECTED` na validação de forma,
antes de qualquer transação. Entra no resumo canônico da requisição **apenas
quando presente**, como `currency`: um cliente que não a envia continua gerando
o mesmo hash dos recibos já gravados.

O cliente nunca envia método HTTP, rota, nome de classe, repositório ou SQL. O
dono vem sempre da sessão autenticada. O despacho é um registro explícito
indexado pelo enum — não há reflexão em lugar nenhum.

`ownerUserId` vale para o lote inteiro e **só serve para recusar**. O cookie do
navegador pode ser de outra conta quando a fila é enviada; se o id não é o da
sessão, a API responde `409` com o código `SYNC_ACCOUNT_MISMATCH` antes de
aplicar qualquer coisa e sem gravar recibo. A resposta é a mesma quer a conta
informada exista ou não. O campo fica fora da impressão digital de cada mutação.
Um cliente que não envia o campo tem o comportamento de antes: o lote vale para a
conta da sessão.

`CREATE` exige `clientResourceId` e não aceita `baseVersion`. `UPDATE` e `DELETE`
exigem `baseVersion` e exatamente uma identidade. As duas identidades ao mesmo
tempo são recusadas: um alvo ambíguo poderia ser resolvido de duas formas.

### Limites

- lote padrão: 20 operações; máximo absoluto: 25;
- payload individual: 64 KiB;
- lote inteiro: 512 KiB;
- arquivos e conteúdo binário não são aceitos.

Os limites são verificados antes de qualquer processamento, então um lote grande
demais custa uma recusa e não vinte e cinco transações.

## Identidades estáveis

`clientMutationId` identifica **a requisição**; `clientResourceId` identifica **o
recurso**. Ambos são UUID gerados com `crypto.randomUUID()`. `Math.random`,
timestamps e contadores locais são inutilizáveis aqui: uma chave previsível ou
repetida duplicaria uma escrita financeira ou suprimiria uma real.

V14 adiciona `client_resource_id UUID` nulo em `transactions`, `budgets`, `goals`,
`wishlist_items` e `purchase_options`, com índice único parcial por dono:

```sql
unique (user_id, client_resource_id) where client_resource_id is not null
```

Dois usuários podem gerar o mesmo UUID sem colidir, e um UUID de outro dono
resolve para nada. `wishlist_price_snapshots` já tinha `client_request_id`
owner-scoped desde V13; ele é reutilizado como identidade de cliente em vez de
criar uma segunda coluna redundante. No cliente, o mesmo `clientRequestId` que o
formulário de observação de preço já gerava vira o `clientResourceId` da entrada
na fila — um segundo UUID teria de ser mantido em sincronia com ele para nada.

`purchase_options` ganhou `user_id` desnormalizado, preenchido a partir do item e
preso a ele por chave estrangeira composta. V8 tinha omitido a coluna porque todo
acesso era owner-scoped através do item; resolver uma opção pelo UUID gerado no
cliente é um caminho novo, e ele precisa ser único **por dono**, o que uma coluna
por item não expressa.

## Recibos de mutação

`offline_mutation_receipts` guarda, por dono:

```
user_id, client_mutation_id, resource_type, operation, request_hash,
client_resource_id, resource_id, resource_version, result_code, response_payload
```

com `unique (user_id, client_mutation_id)`.

O recibo é gravado **na mesma transação** da mutação de domínio. Não existe janela
em que o efeito colateral exista sem a sua prova — é exatamente isso que torna
seguro repetir uma requisição cuja resposta se perdeu.

Recibos são gravados **apenas para mutações aplicadas** (um `UPDATE` que não muda
nada também ganha um). Um conflito, uma recusa ou uma dependência ausente não
deixaram nada para ser idempotente, e devem poder ter sucesso mais tarde se a
condição que os bloqueava desaparecer.

### Impressão digital canônica

`request_hash` é um SHA-256 sobre tipo de recurso, operação, alvo, versão base e o
**payload canônico** — a forma tipada, validada e normalizada que o handler
produz, não o corpo bruto. Chaves de objeto são ordenadas e números têm uma única
representação. Assim, aparar um espaço ou mandar `42.000` em vez de `42.00` não
transforma uma retentativa em outra requisição. Nenhum `hashCode` de Java
participa disso.

### As três respostas para a mesma chave

| Situação | Resposta |
| --- | --- |
| Sem recibo | aplica |
| Recibo com a mesma impressão | devolve o resultado guardado, não repete nada |
| Recibo com impressão diferente | `IDEMPOTENCY_KEY_REUSED`; o recibo não é sobrescrito e o novo payload não é aplicado |

### Resposta perdida

1. o servidor confirma a mutação e o recibo;
2. o cliente perde a resposta HTTP;
3. o cliente repete **a mesma** `clientMutationId`;
4. o servidor devolve o resultado original;
5. o efeito financeiro aconteceu exatamente uma vez.

Isso não depende de deduplicação no cliente. O cliente não tem como distinguir
"nunca aplicou" de "aplicou e a resposta sumiu" — por isso quem sabe é o servidor.

## Versões otimistas

V14 adiciona `version BIGINT NOT NULL DEFAULT 0` aos cinco recursos suportados,
mapeado com `@Version`. `wishlist_price_snapshots` já tinha a sua e foi preservada
intacta. `updated_at` **não** é usado como token de conflito: duas escritas no
mesmo tique de relógio comparariam iguais.

`UPDATE` e `DELETE` offline enviam a versão que o usuário realmente viu. O
servidor compara antes de mutar; se diferir, devolve um conflito tipado sem
escrever nada. O bloqueio otimista do JPA continua sendo a segunda linha, cobrindo
a janela entre a comparação e o commit — as três formas em que o Hibernate reporta
essa falha viram o mesmo conflito, porque para o usuário significam a mesma coisa.

As respostas expõem `version` de forma **aditiva**; nenhum campo existente mudou
de nome ou desapareceu, e clientes online atuais continuam funcionando.

## Resultados

| Status | Significado |
| --- | --- |
| `APPLIED` | mutação e recibo confirmados juntos |
| `ALREADY_APPLIED` | já tinha sido aplicada; resultado guardado devolvido |
| `CONFLICT` | o estado do servidor mudou; precisa de decisão humana |
| `REJECTED` | inválida de forma permanente; nunca é repetida automaticamente |
| `DEPENDENCY_MISSING` | um pai criado offline ainda não chegou |

Falhas de transporte não aparecem aqui: uma conexão perdida ou um 5xx nunca vira
um desses estados, e o motor de retentativa do cliente repete a mesma
`clientMutationId`.

Cada mutação roda na **sua própria transação**, então uma operação recusada não
desfaz as independentes enviadas junto. A ordem de entrada é preservada e cada
entrada produz exatamente um resultado.

## Conflitos

Tipos: `VERSION_MISMATCH`, `REMOTE_DELETED`, `RESOURCE_ALREADY_EXISTS`,
`IDEMPOTENCY_KEY_REUSED`, `DEPENDENCY_CHANGED`, `BASE_CURRENCY_CHANGED`.

`BASE_CURRENCY_CHANGED` não carrega versão do servidor nem retrato do recurso
(nada é escrito): traz uma mensagem em português que nomeia a moeda base com que
a mutação foi criada e a atual (nas filhas da lista de desejos, a moeda do item),
e só duas ações, `EDIT_AND_RETRY` e `DISCARD_LOCAL`. Não há "Aplicar minha
alteração": aplicar o mesmo número sob outra moeda é exatamente a reinterpretação
silenciosa que este conflito impede. `MutationExecutor.java:284-310`.

A resposta traz o tipo, a versão local, a versão do servidor, um retrato público
do recurso (a mesma forma que o endpoint dele devolve) e as ações válidas. Nunca
traz id de dono, chave estrangeira interna, dado de sessão, stack trace ou
serialização crua de entidade.

**Não existe mesclagem automática e não existe last-write-wins.** O relógio do
cliente não é autoridade: uma alteração offline não vence por ser "mais nova".

### Ações

- **Manter o do servidor** — remove a operação local, mantém o valor do servidor e
  guarda um registro no log local limitado.
- **Aplicar minha alteração** — exige confirmação explícita, gera uma **nova**
  `clientMutationId` e adota a versão que o servidor acabou de informar. Reutilizar
  a chave em conflito pareceria, para o servidor, a mesma requisição chegando com
  conteúdo diferente — que ele corretamente recusa.
- **Editar e tentar de novo** — abre o formulário do domínio com os dois lados
  visíveis; ao salvar, também gera nova chave e nova versão base.
- **Descartar** — remove a operação local; o estado do servidor permanece. Uma
  entrada que pode estar no servidor segue outra regra: ver
  [Descartar](#descartar).

Uma operação recusada sem conflito (`FAILED_PERMANENT`) também oferece "Editar e
tentar de novo" na própria linha, quando tem algum campo editável.

Exclusão remota nunca recria o recurso automaticamente. Conflito de unicidade
nunca transforma um `CREATE` em `UPDATE` silenciosamente — o caso concreto é dois
aparelhos criando o orçamento da mesma categoria e mês.

`REMOTE_DELETED` vale também quando a exclusão chega **durante** a repetição. Num
`UPDATE` ou `DELETE`, uma falha dentro da transação da mutação, antes do recibo
(inclusive a moeda base trocada e a recusa do banco), faz o servidor procurar o
alvo. Se ele não existe mais, a resposta é `REMOTE_DELETED`, nunca `REJECTED`,
`DEPENDENCY_MISSING`, `VERSION_MISMATCH` nem `BASE_CURRENCY_CHANGED`. Se existe,
vale a resposta da própria falha. Todo `UPDATE` também confere o alvo antes do
recibo, o que cobre o que não muda nada. Uma exclusão confirmada depois dessa
conferência vale como "alterar, depois excluir": a resposta continua `APPLIED`.

O mesmo vale para o que a mutação **referencia**, inclusive num `CREATE`: a
resposta é a que uma nova repetição daria. Categoria, conta ou cartão que sumiu
é `SYNC_REFERENCE_NOT_FOUND`; item da lista de desejos ou opção de compra que
sumiu é `SYNC_DEPENDENCY_NOT_FOUND` (por id do servidor) ou `DEPENDENCY_MISSING`
(por id do cliente).

### Recusa do banco

Uma regra de integridade do banco recusa só a mutação que a violou; as outras do
mesmo lote seguem. Depois de procurar o alvo e as referências, como acima, a
resposta depende da regra violada:

- o mesmo registro enviado duas vezes (a identidade de cliente, o
  `clientRequestId` da observação de preço, ou o mês e a categoria do
  orçamento): `RESOURCE_ALREADY_EXISTS`;
- qualquer outra, como excluir um item da lista de desejos que a compra já
  registrada ainda referencia: `REJECTED` com `SYNC_CONFLICTING_WRITE`.

A transação recusada fica abortada no PostgreSQL, então essas consultas rodam em
uma transação nova. A resposta nunca leva nome de constraint, SQL ou nome de
classe. Uma falha de banco que não é de integridade (bloqueio, serialização),
com o alvo ainda lá, continua sendo erro de servidor, que o cliente repete.

Duas respostas são dadas antes de o alvo ser procurado, de propósito. A mutação
malformada (formato do envelope, payload ou moeda base inválidos) é `REJECTED`
sem abrir transação. Um `resourceType` desconhecido nem chega a isso: a
requisição não é lida e o lote inteiro responde HTTP 400. A chave repetida é
respondida pelo recibo (`ALREADY_APPLIED` ou `IDEMPOTENCY_KEY_REUSED`); da mesma
forma, um conflito ou uma recusa cede a `ALREADY_APPLIED` se outra requisição com
a mesma chave e o mesmo conteúdo gravou o recibo nesse meio-tempo.

### Moeda base e mutações dependentes dela

Algumas mutações não dizem em que moeda estão e o servidor as denomina na moeda
base do dono: orçamento (criar e editar), lançamento sem conta e sem moeda, meta
e item da lista de desejos sem moeda (só na criação). Uma dessas, enfileirada
com a base em BRL e repetida depois que a base virou USD, gravaria o mesmo
número em outra moeda. Por isso `MutationHandler.baseSensitive` (padrão `false`,
sobrescrito pelos quatro handlers) marca essas mutações, e o executor, dentro da
transação da própria mutação e antes de `handler.apply`, compara:

- `observada = envelope.baseCurrency`, ou BRL quando ausente (um cliente que
  não envia o campo só poderia ter tido BRL);
- `atual = SettingsService.baseCurrencyForWrite`, que toma a trava
  compartilhada (`FOR SHARE`) da linha de configurações até o fim da transação;
- se diferem, `CONFLICT` `BASE_CURRENCY_CHANGED`: nada é gravado e **nenhum
  recibo é criado**, então a nova tentativa, com outra chave, é uma mutação
  nova. Num `UPDATE` cujo alvo já não existe, a resposta é `REMOTE_DELETED` (ver
  [Conflitos](#conflitos)). Uma resposta perdida de mutação já aplicada continua
  `ALREADY_APPLIED`, porque o recibo é consultado antes.

Mutações com moeda explícita ou com conta (que carrega a própria moeda) nunca
são sensíveis à base, nem exclusão. `MutationExecutor.java:103-105`;
`BudgetMutationHandler.java:64`, `TransactionMutationHandler.java:86`,
`GoalMutationHandler.java:65`, `WishlistItemMutationHandler.java:69`.
O protocolo de trava inteiro, incluindo a troca de base, está em
[multi-currency-core.md](multi-currency-core.md#moeda-nativa-e-moeda-base).

No cliente, o aparelho carimba `baseCurrency` em **toda** mutação enfileirada,
lida da consulta `['settings']` em cache no `enqueue` (`useOutbox.ts:55-70`). Se
não há cache, o campo é omitido — de propósito sem fallback para BRL, para que o
servidor (que lê ausente como BRL) falhe fechado. A compactação mantém a base da
entrada **mais antiga**, pelo mesmo motivo de `baseVersion`: ela registrou a
moeda de onde o usuário partiu (`foldInto`, em `queue.ts`). O resultado
`BASE_CURRENCY_CHANGED` vira `CONFLICT` com as opções e a mensagem do servidor
(`replay.ts`, `types.ts:46`). O tipo é novo, mas o PWA já instalado o guarda sem
fazer `switch` nele e mostra `detail` e `resolutionOptions`, então um aparelho
atrasado não quebra.

A comparação do conflito (`ConflictComparison.tsx`) formata as duas colunas numa
só moeda, resolvida na ordem: retrato do servidor, payload enfileirado e o dono
dos valores (o item pai, para opção de compra e histórico de preço; a conta,
para o lançamento que nomeia uma; o próprio registro, para a edição de uma meta,
de um item ou de um lançamento sem conta; a moeda base, para criações, orçamentos
e recusas por troca de base). O formulário de "Editar e tentar de novo" usa a
mesma ordem, com uma exceção: na edição de um lançamento já salvo vale a moeda do
registro, não a da conta escolhida. O app não enfileira a mudança para uma conta
de outra moeda; se uma fila antiga já a tem, o formulário avisa e reenvia o
lançamento com a conta que ele tinha. Na lista, uma criação sem moeda e sem conta
continua na base carimbada nela (ou BRL, sem carimbo), mesmo que a base mude.
Enquanto a moeda da conta ou do registro não é conhecida, nenhuma
outra entra no lugar: os valores aparecem sem moeda e o formulário não salva. O
mesmo vale para a base de uma criação ou de um orçamento carimbado. BRL só resta,
na leitura, para dado antigo sem moeda em lugar nenhum: a edição de lançamento ou
de orçamento enfileirada sem carimbo, por exemplo (`useEntryCurrencyState`). Essa
é a única constante BRL que sobrou ali, a mesma regra de leitura da migração
V2 → V3.

## Fila local

Entradas guardam `clientMutationId`, tipo, operação, alvo, `clientResourceId`,
`baseVersion`, payload, dependências, status, timestamps, tentativas, próxima
tentativa, último erro e conflito. Tudo criptografado. Duas marcas são opcionais
e não mudam a versão do formato: `notOnServer` (o servidor com certeza não tem
nada desta entrada) e `undoesCreation` (exclusão de um registro apagado antes de
a criação ser respondida).

Status: `PENDING`, `BLOCKED`, `SYNCING`, `CONFLICT`, `FAILED_RETRYABLE`,
`FAILED_PERMANENT`, `APPLIED`, `DISCARDED`.

Limites: 200 entradas ativas, 100 registros de histórico, 64 KiB por payload,
2 MiB de fila serializada. Ao encher, novas mutações offline são **bloqueadas com
uma mensagem acionável** — a fila nunca descarta a mais antiga por conta própria.

### Compactação

| Sequência local | Resultado |
| --- | --- |
| `CREATE` + `UPDATE` | um `CREATE` com o payload mais recente |
| `CREATE` + `DELETE` | cadeia removida; o servidor nunca soube que existiu |
| `UPDATE` + `UPDATE` | um `UPDATE`, payload mais recente, **versão base original** |
| `UPDATE` + `DELETE` | um `DELETE` com a versão base original |
| `DELETE` + `UPDATE` | recusado até a exclusão ser descartada |

A versão base vem da edição mais antiga superseded, não da mais nova: uma segunda
edição local nunca observou uma versão nova do servidor, e fingir que observou
seria afirmar silenciosamente concordância com uma mudança que ninguém viu.

Compactação nunca cruza recursos diferentes e nunca toca uma entrada que o
servidor já pode ter visto. Uma entrada compactada recebe **nova**
`clientMutationId`, porque é uma requisição diferente das que substituiu.

Excluir um pai criado offline cancela os filhos enfileirados sob ele que nunca
foram enviados. A exceção é a edição de uma observação de preço que não existe
por causa da opção cancelada (já está no servidor, ou foi criada sem ela) e só
estava ligada a ela: a edição continua na fila sem o vínculo,
com um aviso na entrada. Uma edição mais nova dessa observação, já sem essa opção,
também continua na fila. Uma observação **nova** é cancelada junto, a já enviada
e sem resposta por um `DELETE` atrás dela (o diálogo de "Excluir opção" avisa nos
dois casos).

Numa observação já salva, editar sem vínculo o apaga no servidor. Por isso, se a
cópia em cache do histórico, na mesma versão que foi editada, mostra que o
registro está ligado a outra opção (e ela não tem exclusão na fila), a edição
segue com o vínculo a essa opção. Sem isso, segue sem opção e o aviso diz que o
registro ficará sem ela. Quem removeu o vínculo de propósito continua sem ele.

Uma exclusão respondida com `REMOTE_DELETED` sai da fila como aplicada: o que se
pedia já está feito. Com `VERSION_MISMATCH` (o registro mudou no servidor) ela
segue em conflito. Numa fila danificada, em que a marca de envio nunca se
estabiliza, `claimBatch` marca tudo o que chegou a marcar e retorna. Um pai recusado de forma permanente deixa os filhos bloqueados e
visíveis, não órfãos invisíveis.

### Enviada e sem resposta

Antes de um lote sair, o replay grava no cofre que as entradas dele podem estar
no servidor (retira `notOnServer`). A marca já está lá se o aplicativo fechar
antes da resposta ou se outra aba ler a fila. Uma entrada sem o campo, como todas
as gravadas pela v0.0.1, é tratada como possivelmente enviada.

Um lote que com certeza não passou não fica marcado por causa da conta. O replay
pergunta quem está conectado antes de marcar cada lote. Se a sessão mudar
durante a gravação da marca, ou se a API recusar o lote com
`SYNC_ACCOUNT_MISMATCH` ou `401` (nos dois casos nada foi aplicado), ele retira
só as marcas que aquela gravação pôs: o que
um envio anterior sem resposta já tinha marcado continua marcado. O que foi
enfileirado atrás nesse intervalo é compactado como se a marca nunca tivesse
existido. Na recusa, a cópia é bloqueada primeiro e as marcas são retiradas
depois, mesmo que a gravação precise esperar a vez. Se a pessoa ou o
temporizador bloqueou a cópia, ou se ela já foi reaberta, nada é gravado e a
marca fica, o que só faz o aplicativo perguntar ao servidor depois.

Uma entrada assim, `PENDING`, `SYNCING` ou `FAILED_RETRYABLE`, nunca é
compactada, removida nem reescrita: é repetida com a mesma `clientMutationId` e
exatamente o mesmo conteúdo, e o servidor responde pelo recibo. A mudança
posterior no mesmo registro entra na fila atrás dela e só é enviada depois da
resposta:

- **aplicada**: a seguinte parte do id e da versão do servidor (uma edição
  depois de um `CREATE` vira `UPDATE`);
- **não aplicada** (conflito, recusa ou dependência ausente): a seguinte ocupa o
  lugar dela, como se as duas tivessem sido compactadas antes do envio; criação
  seguida de exclusão some sem erro. Exceção: `RESOURCE_ALREADY_EXISTS` sem
  retrato do servidor pode ser a própria criação, então a mudança seguinte é
  enviada ao registro pelo `clientResourceId`, na versão 0.

Uma entrada recusada ou em conflito fica na fila até a pessoa decidir, mas deixa
de cobrir a linha quando uma mudança posterior do mesmo registro é aceita (o
mapeamento é mais novo que a recusa, ou a linha do servidor já tem uma versão
maior). Ela continua explicada em "Sincronização offline" e pode ser removida.
Sem mudança aceita depois, a linha segue mostrando o que foi recusado, para ser
corrigido.

Uma criação enfileirada sem `baseCurrency`, sem moeda e sem conta conta como
digitada em BRL, como no servidor, e não pode ser movida para uma conta de outra
moeda.

Enquanto não há resposta, a linha e o formulário de um registro criado na fila
mostram a edição que espera atrás da criação (`asEdited` em `projection.ts`); a
entrada de criação continua com o que foi enviado.

Excluir um registro cuja criação pode estar no servidor enfileira um `DELETE`
atrás dela, filhos antes do pai. O `DELETE` de um pai nunca é enviado antes do
que ainda está na fila sob ele. Com um `DELETE` que pode ter sido enviado, uma
nova edição é recusada e uma nova exclusão não acrescenta nada.

O que espera atrás dela não dispara a sincronização automática por conta própria:
só vale o agendamento da entrada da frente. Esgotadas as tentativas, ela deixa de
se agendar e o que está atrás continua esperando, na ordem; o próximo
"Sincronizar agora" a repete primeiro, e só então a pessoa pode retirá-la do
aparelho (ver [Descartar](#descartar)).

### Descartar

A tela nunca diz que uma mudança foi descartada se o servidor puder ficar com
ela. Vale para "Descartar", "Descartar minha alteração" e "Manter o do servidor",
e o diálogo do "Descartar" diz antes qual dos casos se aplica:

- **nunca enviada, ou já respondida sem ser aplicada**: sai da fila e fica no
  histórico como descartada. Se for a criação de uma opção de compra, os preços
  digitados ligados a ela continuam na fila sem o vínculo, com o aviso na
  entrada: a edição de uma observação e também a observação nova ainda não
  enviada, que sai sem `updateLinkedOption` (também quando o servidor recusa uma
  criação já cancelada, seja na resposta da entrada ou recusando o lote inteiro
  com `401` ou `SYNC_ACCOUNT_MISMATCH`). O diálogo diz que o preço fica. O resto
  do que estava enfileirado sob a criação continua na fila;
- **criação que pode estar no servidor**: não sai da fila; um `DELETE` entra
  atrás dela e a linha explica isso. Numa opção de compra, a observação nova
  nunca enviada continua na fila, sem o vínculo. A enviada e sem resposta também
  fica, sem `DELETE` e sem mudança (mesma `clientMutationId`, mesmo conteúdo): o
  `DELETE` da opção espera a resposta dela, e a exclusão no servidor a deixa sem
  opção. A edição que esperava atrás dela perde o vínculo. Se o reenvio da opção
  for recusado, o servidor não pode ter a observação, que segue como nunca
  enviada, sem o vínculo e já com a edição (exceto em `IDEMPOTENCY_KEY_REUSED` ou
  `RESOURCE_ALREADY_EXISTS` sem retrato, que não provam a recusa). Aplicado o
  `DELETE` da opção, a observação respondida sem ser aplicada (recusa própria,
  conflito ou bloqueio) também perde o vínculo, com o aviso, para poder ser
  corrigida e reenviada;
- **edição ou exclusão que pode estar no servidor**: não pode ser desfeita; o
  diálogo só informa ("Alteração já enviada", com um único botão, "Entendi"), ela
  fica na fila até a resposta. O botão só fecha o diálogo, sem tocar na fila,
  porque a resposta pode ter chegado enquanto ele estava aberto;
- **que pode estar no servidor e esgotou as tentativas** (`FAILED_RETRYABLE` com
  `maxAttempts` ou mais): sai deste aparelho junto com o que espera por ela, ou
  seja, as mudanças posteriores do mesmo registro e, numa criação, o que depende
  dela. A exceção, na criação de uma opção de compra, é o preço nunca enviado
  (observação nova, ou edição de uma que existe sem a opção): fica na fila sem o
  vínculo, com o aviso. O que pode estar no servidor é removido, inclusive a
  observação nova enviada e sem resposta, que o diálogo nomeia. Nenhum `DELETE`
  é enfileirado. O histórico marca `REMOVED_UNCONFIRMED`
  (removida sem confirmação) no que pode ter sido enviado e descartada no que
  nunca saiu. O diálogo avisa que a mudança pode já estar salva no servidor e
  pede para conferir a lista depois de sincronizar.

A remoção só acontece se a entrada guardada ainda estiver esgotada: se nesse meio
tempo alguém pediu para tentar de novo, ou ela foi respondida, nada muda. Uma
resposta que chegue depois da remoção corrige o histórico para aplicada.

"Aplicar minha alteração" e "Editar e tentar de novo" também não reescrevem uma
entrada que pode estar no servidor.

## Ordenação e dependências

O motor envia pais antes de filhos, aproveitando que o servidor confirma cada
mutação do lote separadamente: um filho consegue resolver um pai aplicado momentos
antes na mesma requisição.

```
item da lista de desejos (offline)
  └─ opção de compra referenciando o clientResourceId do item
       └─ observação de preço referenciando o clientResourceId da opção
```

Um ciclo não se resolve esperando, então vira uma falha permanente explicada em
vez de um lote que se reenvia para sempre.

Não é ciclo o pai que o servidor pode ter sem mapeamento. Se "já existe" sem
retrato tomou o lugar da criação (restam só a alteração ou a exclusão), os filhos
seguem antes dela. Uma observação já enviada também é repetida quando a opção que
ela cita está em `IDEMPOTENCY_KEY_REUSED` ou nesse "já existe", ou saiu da fila
sem resposta sobre ela: só o servidor sabe se a tem. Se ele responder que falta
a dependência e nada mais na fila criar a opção, a observação perde o vínculo.

## Mapeamentos de recurso

Depois de `APPLIED` ou `ALREADY_APPLIED`, o cliente guarda
`clientResourceId → serverId` criptografado. Mapeamentos são owner-bound e
idempotentes. Ficam os que a fila referencia e, além deles, os 200 mais recentes,
porque outra aba pode ainda mostrar como pendente o que já foi enviado. A versão
guardada acompanha as alterações aplicadas depois, e uma exclusão aplicada fica
marcada no próprio mapeamento (versão `-1`). Mapeamentos de outro dono nunca são
aceitos nem mesclados.

Editar ou excluir é decidido sobre a fila armazenada, não sobre o que a tela
mostrava (`queue.ts`). Se a criação já foi registrada, o pedido vira `UPDATE` ou
`DELETE` com o id e a versão do servidor. É recusado na hora, sem mudar a fila,
quando o registro foi excluído pela fila, quando não há id do servidor,
mapeamento nem criação pendente, ou quando a criação está em conflito ou foi
recusada. A tela mostra a mensagem dessa recusa onde a ação foi feita.

De volta à conexão, uma linha que ainda espera envio continua listada com o id
local negativo. Esse id **nunca vai para a API**, na URL ou no corpo: editar,
excluir ou criar algo sob ela é recusado com o pedido de enviá-la pela central
de sincronização, e nada entra na fila (`assertServerIds`, em `useOutbox.ts`).
Vale também para as leituras: sob um id local a consulta falha sem chamar o
servidor nem repetir (`serverRead`). Abrir o endereço de um item local que não
está mais na fila mostra "Item não encontrado".

Um formulário aberto enquanto a fila é enviada continua na tela com o que foi
digitado. Ao salvar (metas, orçamentos, transações e lista de desejos), aportar
em uma meta ou confirmar a exclusão de meta, orçamento, transação ou opção, o
pedido vai para o id do servidor que o mapeamento registrou (`useSentId`, em
`useOutbox.ts`). Enquanto o registro ainda
está na fila, é recusado como acima. Na lista de desejos a página não troca com o
formulário aberto.

Na fila, um pai é nomeado pelo id do servidor ou, se foi criado offline, pelo
`clientResourceId`, do qual a operação passa a depender (`parentRef`). Um número
local que não corresponde a nada é recusado, e o vínculo de uma observação com a
opção só some quando a pessoa o remove. Uma exclusão não depende de nada, mesmo
quando substitui uma edição que dependia. "Editar e tentar de novo" não
acrescenta dependências: se o pai gravado como número local não for encontrado ou
não estiver entre elas, o salvamento é recusado.

Como a nova edição substitui a que está na fila, o formulário de um item ou de
uma observação de preço já salvos no servidor abre com a edição pendente aplicada
sobre o registro. A página do item mostra esses mesmos valores e nomeia o estado
da edição no "Resumo" (`Pendente`, `Conflito`, `Falha`...), para que uma recusa
não pareça salva. Uma opção criada quando o item ainda era local continua na
página depois que só o item foi enviado: o mapeamento diz a que item do servidor
ela pertence.

Na fila e nos mapeamentos, um recurso é identificado pelo **tipo junto com o
`clientResourceId`**. Um registro que veio do servidor usa o próprio id ali, e
uma meta 5 e uma transação 5 são recursos diferentes: não são compactadas entre
si nem compartilham mapeamento.

## Replay

Só acontece com **todas** estas condições verdadeiras: aplicativo aberto, cofre
desbloqueado, API respondendo, sessão do servidor válida e do mesmo dono, e
nenhum outro replay em andamento.

A cópia não abre nem envia sob outra conta. No desbloqueio, se a sessão
conhecida pelo aplicativo é de outra conta, o cofre continua bloqueado: nada vai
para o cache, é gravado ou enviado, a chave não fica em memória e o cache da conta
conectada não é tocado.

Uma cópia já aberta é bloqueada no momento em que o aplicativo fica sabendo que a
sessão terminou ou passou a ser de outra conta, sem esperar a próxima gravação. O
registro cifrado e a fila ficam inteiros, e a resposta sobre quem está conectado
permanece no cache, sem novo login. Uma leitura da sessão que falha (rede, erro
do servidor) não muda nada.

Um login feito em outra aba não altera o que esta aba tem em memória. Por isso o
aplicativo pergunta ao servidor quem está conectado antes de cada lote da fila e
depois de baixar os dados de uma cópia nova ou recriada. Se a resposta é outra
conta, ou nenhuma, a cópia é bloqueada e nada é enviado nem gravado.

Se não há resposta (falha de rede, erro do servidor), o envio e a preparação
seguem regras diferentes. O envio segue e quem decide é a API: o lote leva
`ownerUserId`, e com a recusa `SYNC_ACCOUNT_MISMATCH` as entradas continuam
pendentes, sem tentativa registrada, o cofre é bloqueado e a tela diz por quê. O
envio manual e o automático passam pelo mesmo caminho. Já a preparação ou
atualização da cópia **não grava nada**, porque o servidor não confere depois de
quem são os dados lidos: o registro anterior e a cópia aberta ficam como estavam,
sem bloqueio (não é troca de conta), e a tela pede para tentar novamente.

Além da conta, a aba conta **sessões**: cada vez que a conta conhecida muda
(sai, entra ou troca) começa outra, ainda que a mesma conta volte. A primeira
resposta, uma leitura que falhou e um cache esvaziado não contam. O que começou
numa sessão anterior não publica nada:

- o cliente da API troca a resposta ou o erro de um pedido por
  `StaleSessionError`, que não é um erro de API: um 401 atrasado não encerra a
  sessão nova, e um logout atrasado não desfaz o login feito depois;
- preparar, atualizar ou desbloquear a cópia não instala a chave;
- quando a conta muda para outra, o cache da anterior é descartado.

Ficam de fora o envio da fila, porque o que o servidor aceitou precisa ser
registrado, e login, cadastro e recuperação de senha. Uma troca de conta feita em
outra aba só conta depois que esta aba fica sabendo dela.

Um replay pertence à cópia como estava aberta quando ele foi pedido. Depois de
cada espera (a vez entre replays, o envio, a gravação) ele confere se ela ainda é
a mesma e se não há outra conta conectada. Se a pessoa ou o temporizador
bloqueou a cópia, ou se ela foi reaberta, ele para sem gravar; o que o servidor
aceitou e não foi registrado continua na fila, e o servidor reconhece os mesmos
identificadores. Se foi a sessão que terminou ou mudou de dono, o que já foi
enviado fica registrado, o cofre continua bloqueado, mesmo que a gravação falhe,
e o resto da fila permanece.

A fila pode mudar enquanto um lote está em trânsito. Por isso o replay grava
antes de cada lote a marca de envio e depois dele, sobre a cópia armazenada
naquele momento, somente o resultado do que enviou; o lote seguinte parte dessa
cópia. O que foi enfileirado, descartado, resolvido ou ajustado nesse meio-tempo
permanece, e o que foi enfileirado atrás de uma entrada enviada segue a resposta
dela (ver [Enviada e sem resposta](#enviada-e-sem-resposta)). Se a entrada
enviada saiu da fila e o servidor a aplicou, isso fica registrado. Se o envio
falha, a fila fica como a pessoa a deixou. "Tentar novamente" só vale para uma
entrada que ainda está com falha temporária ou bloqueada quando a gravação
acontece: um conflito ou uma recusa registrados nesse meio-tempo permanecem.

As outras operações também não devolvem à tela uma cópia bloqueada durante a
espera. Com outra conta conectada, nada novo entra na fila e a releitura pedida
por outra aba bloqueia o cofre.

Fora do envio e da preparação, outra conta é a que a última resposta de
`/auth/me` em memória nomeou; o servidor não é consultado. No desbloqueio, sem
usuário conectado ou sem resposta ainda, não há outra conta. Se a última leitura
falhou, a resposta anterior continua valendo com conexão e deixa de valer sem
ela.

Gatilhos: "Sincronizar agora", retorno de conectividade, revalidação de sessão do
mesmo dono e retomada de foco. Nada dispara por render.

O que decide se há conexão é a API responder, não o computador ter rede. O evento
`offline` do navegador é só um motivo para perguntar à API (qualquer resposta
HTTP conta), e `navigator.onLine` não decide nada sozinho. Enquanto a API não
responde, o cliente pergunta a cada 3 s, uma pergunta por vez, e volta sozinho
quando ela responde; com a conexão em ordem, não há essa pergunta. Com a API
inalcançável, uma escrita fora da fila offline falha na hora, mantém o que foi
digitado e não é reenviada depois; os dados já carregados continuam na tela.

Não há replay no Service Worker e não há Background Sync: a chave de criptografia
existe apenas na memória do aplicativo, então nenhum dos dois conseguiria decifrar
a fila.

### Retentativas

Automáticas apenas para falha de rede, 5xx e indisponibilidade temporária, com
backoff exponencial e jitter: mínimo ~2 s, máximo ~5 min, até 8 tentativas antes
de exigir ação do usuário.

**Nunca** automáticas para recusa de validação, recusa por posse, operação não
suportada, conflito de chave de idempotência, conflito de versão ou exclusão
remota. Repetir qualquer uma delas falharia de forma idêntica para sempre.

Um 401 ou sessão expirada, inclusive na resposta ao próprio envio do lote,
bloqueia a cópia e leva ao fluxo de segurança existente. A fila **não** é
descartada e nenhuma tentativa é registrada. Vale para consultas, para
gravações e para a exportação de dados, o CSV anual e a prévia de conversão de
crédito antigo; o 401 de login, cadastro e recuperação de senha fala das
credenciais digitadas e não encerra nada. A resposta que chega atrasada não
encerra a sessão de quem entrou nesta aba depois do pedido.

Quando a rede falha depois do envio, as entradas voltam para "retentável", não
para "falhou": assumir falha seria um palpite, e assumir sucesso esconderia
trabalho real.

## Multi-aba

Um único replay por perfil de navegador, via `navigator.locks` quando disponível,
mais uma guarda em processo. Sem Web Locks, os recibos do servidor absorvem o que
duas abas conseguirem enviar. `BroadcastChannel` transporta apenas contagens e
transições de estado — nunca payload financeiro, nunca id de dono.

As gravações da cópia são aplicadas uma por vez, cada uma sobre o que está
armazenado naquele momento, com uma trava própria de `navigator.locks` (que
espera a vez) e uma fila dentro da aba. Se a cópia foi apagada ou recriada por
outra aba, nada é gravado.

Ao receber esse aviso, a segunda aba **relê** o cofre em vez de iniciar o próprio
replay: a fila é compartilhada, então a resposta certa é atualizar a visão, nunca
reenviar as mesmas mutações. A releitura usa a chave que aquela aba já tem em
memória — sem pedir a senha offline de novo — e falha fechada em silêncio: um
registro que a chave não abre deixa a visão como está, em vez de derrubar a
sessão desbloqueada.

## Preparação de dados offline

Além do conjunto já persistido na etapa anterior, a lista de consultas inclui as
categorias do dono nas três chaves que os formulários usam (`all`, `EXPENSE` e
`INCOME`). `useCategories(type)` guarda em cache por tipo, e os formulários que
enfileiram pedem por tipo — cachear só a lista sem tipo deixava os selects vazios
offline e, como categoria é obrigatória, nada podia ser enfileirado.

O cache das telas nunca é gravado direto, porque pode guardar respostas dadas ao
cookie de outra conta. A cópia grava o que foi lido durante a própria
preparação, antes de a conta ser confirmada. As visões que a lista não pede
(detalhe e histórico dos últimos itens vistos, outros meses) são lidas de novo
por quem as leu antes. Ao atualizar uma cópia do mesmo dono, a visão que não foi
lida agora (nenhuma tela a abriu desde o desbloqueio, ou a nova leitura falhou)
continua como está no registro anterior. Sem registro anterior, ela fica fora.
Uma cópia sem a marca `ownViews` (gravada antes dessa regra de leitura) pode
guardar respostas de outra conta: a atualização dela, com conexão, descarta toda
visão que não ler de novo, avisa a pessoa e, mesmo com alterações pendentes,
leva a fila inteira para o registro novo, sob a mesma chave. O
limite de 10 itens da lista de desejos vale para o conjunto, com prioridade para
o que é mais recente.

Continuam fora: conteúdo de arquivos de extrato, coleções de itens de importação,
páginas ilimitadas de transações, histórico ilimitado de faturas e notificações,
cache de mutação, erros de API, valores de CSRF e cookies de sessão.

## Cofre V2, dados V3

`VAULT_SCHEMA_VERSION = 2`, `DATA_SCHEMA_VERSION = 3`.

As duas versões são deliberadamente independentes. O **envelope** descreve como
o registro é cifrado — PBKDF2, contagem de iterações, AES-GCM, formato de salt e
IV, formato do registro no IndexedDB — e nada disso mudou, então ele continua em
V2. Os **dados** descrevem o formato do payload dentro do texto cifrado, e esse
sim mudou: todo recurso em cache agora nomeia a moeda em que seus valores estão.

Por isso a detecção de migração passou a olhar as duas. Ela olhava só o
envelope, e um registro V2 contendo payload V2 era declarado atualizado — os
dados anteriores ao multi-moeda nunca seriam rotulados.

### Migração V1 → V2 → V3

A cadeia é determinística e roda em memória no desbloqueio; um cofre muito
antigo chega ao formato atual sem casos especiais por par de versões.

**V1 → V2.** Um cofre V1 é dado válido — apenas anterior à fila. Dono, timestamp
e queries são preservados, com fila vazia ao lado.

**V2 → V3.** Um cofre anterior ao multi-moeda guarda valores sem moeda. Eles são
BRL: todo valor que o razão continha era, e a `V15` rotulou o lado servidor
exatamente assim sem alterar um único número. O rótulo é a constante `BRL`, e
**não** a moeda base atual do usuário — uma cópia preparada quando a base era BRL
não vira dólar porque a base mudou depois.

A migração é **por formato de query conhecido**, nunca uma varredura recursiva
que carimba `currency` em qualquer objeto com `amount`. Uma varredura rotularia
objetos aninhados que não entende e continuaria fazendo isso, erradamente, à
medida que novos formatos aparecessem.

| Query | Tratamento |
| --- | --- |
| `settings` | recebe `baseCurrency = BRL` quando ausente |
| `accounts`, `transactions`, `credit-cards`, `goals`, `commitments` (lista) | cada linha recebe `currency = BRL` quando ausente |
| `wishlist` (lista, detalhe, histórico) | o item recebe `BRL`; opções e observações **herdam** a moeda do item |
| `notifications` | rotuladas só quando a linha realmente tem `amount` |
| `categories`, `notification-preferences` | intocadas — não há dinheiro nelas |
| `dashboard`, `budgets`, `forecast`, `insights`, `commitments/upcoming` | **descartadas** |

Os derivados são descartados porque não podem ser consertados. Um painel em
cache guarda escalares produzidos somando o que houvesse; um resumo de
orçamento guarda um consumo sem qualquer noção de completude. Nenhum dos dois
vira o formato novo sem inventar as partes que nunca foram registradas. Perder
uma visão em cache custa **preparar a cópia offline de novo, online**;
fabricá-la custaria uma decisão tomada sobre um número errado.

### A fila não é tocada

O `outbox` atravessa a migração byte a byte. O payload de uma mutação
enfileirada é a requisição canônica que o servidor já resumiu num recibo:
acrescentar um campo mudaria esse hash, e um reenvio cuja resposta se perdeu
voltaria como `IDEMPOTENCY_KEY_REUSED`. A moeda de uma mutação antiga é
interpretada como BRL **na leitura** — projeção local e exibição de conflito —
sem nunca ser escrita na requisição.

Isso vale para **a leitura local** (projeção e comparação de conflito), que usa a
constante BRL e nunca a moeda base atual. **Não** vale para o servidor: na hora
de repetir, uma mutação antiga sem `baseCurrency` é lida como BRL e, se a base
do dono já não é BRL, a mutação dependente da base vira `BASE_CURRENCY_CHANGED`
em vez de ser gravada na moeda nova (ou `REMOTE_DELETED`, se o alvo de um
`UPDATE` já não existe; ver
[Moeda base e mutações dependentes dela](#moeda-base-e-mutações-dependentes-dela)).
A migração do cofre continua sem tocar a fila: `baseCurrency` é um campo
opcional, ausente nas entradas antigas, e o esquema de dados do cofre segue V3.

Preservados sem alteração: `clientMutationId`, `clientResourceId`, `target`,
`baseVersion`, `operation`, `dependencies`, `status`, `attemptCount`,
`nextAttemptAt`, `lastError`, `conflict`, `createdAt`, `updatedAt`, mapeamentos
de recurso e histórico de sincronização.

### Reescrita atômica e falha fechada

A reescrita só acontece depois de decifrar corretamente, com a mesma chave, IV
novo, `createdAt` preservado e `updatedAt` atualizado. Se a escrita falhar, o
registro anterior continua legível e a migração é tentada de novo no próximo
desbloqueio — nada é apagado e nenhuma mutação pendente é perdida.

Um `dataSchemaVersion` **futuro** desconhecido falha fechado: adivinhar um
formato mais novo poderia descartar silenciosamente trabalho que não existe em
nenhum outro lugar. Nenhum metadado de migração aparece em texto claro.

### Fronteira de criptografia

PBKDF2-HMAC-SHA-256 com 310 000 iterações e AES-256-GCM, sem mudanças nos
parâmetros. O desbloqueio agora devolve uma sessão com a chave derivada, porque
enfileirar uma mutação reescreve o cofre e pedir a senha offline a cada registro
não é um produto usável.

- a chave é **não extraível** e vive só em memória (um ref, nunca estado, nunca
  storage);
- a senha continua descartada logo após a derivação;
- o salt é autenticado e versionado; **cada reescrita usa um IV novo**;
- bloquear, sair e o timer de inatividade limpam a chave;
- uma escrita malsucedida preserva o cofre anterior.

## Projeção local

O último retrato do servidor e as operações pendentes ficam separados. A lista que
o usuário vê é a projeção de uma sobre a outra:

```
retrato do servidor + operações locais ordenadas = visão local
```

Como o retrato não é reescrito, descartar uma alteração restaura a visão anterior
exatamente, sem nada para desfazer. Recursos criados localmente aparecem
rotulados; editados mostram os valores pendentes; excluídos continuam visíveis e
marcados — uma linha que some antes de sincronizar é indistinguível de perda de
dados. A exceção é o registro excluído antes de a criação ser respondida: a
pessoa o criou e apagou, então ele não volta às listas enquanto o servidor é
consultado; a fila continua mostrando a criação e a exclusão.

Rótulos: `Pendente`, `Sincronizando`, `Conflito`, `Falha`, `Exclusão pendente`,
`Criado offline`. Estado **nunca** é comunicado só por cor.

### Onde a projeção aparece

| Tela | O que é projetado | O que **não** é recalculado |
| --- | --- | --- |
| Transações | linhas criadas, editadas e excluídas | totais do período |
| Orçamentos | limite e existência do orçamento | consumo, percentual e status |
| Metas | nome, alvo, valor atual, data, arquivamento, restante e percentual | sugestão de aporte mensal |
| Lista de desejos | itens criados e editados, contagem de opções na fila | melhor custo, preço observado, mínimo histórico |
| Item da lista de desejos | o item editado; opções criadas, editadas e excluídas | análise de compra, veredito e resumo de preços |
| Histórico de preços | observações criadas, editadas e excluídas | série, KPIs e gráfico |

No histórico de um item que já está no servidor, as observações novas vêm no
topo da primeira página, mesmo com o histórico vazio ou sem leitura, obedecem
aos filtros da lista e não têm menu de ações. Havendo algo pendente, a seção
avisa que o resumo e o gráfico só mudam depois do envio.

Orçamento e lista de desejos não recalculam suas figuras derivadas de propósito:
elas dependem de registros que podem estar na própria fila, e uma barra saudável
sobre uma categoria já estourada seria pior do que dizer que o número ainda não
chegou. Metas são a exceção — restante e percentual saem dos dois valores que a
pessoa acabou de digitar, e não de nenhum outro registro financeiro.

Um item criado offline recebe um id local negativo e **tem página de detalhe**:
é ali que opções de compra e observações de preço são cadastradas, e as duas
precisam poder nomear um pai que ainda não tem id no servidor. Nessa página, a
análise de compra, a captura de preço da opção e a execução da compra ficam
desabilitadas com o motivo explicado, porque todas dependem de estado que só o
servidor tem.

### Limitação deliberada dos totais derivados

Dashboard, saldos, previsão, insights e totais entre domínios continuam baseados
no último retrato do servidor. Enquanto houver pendências, as telas mostram:

> Alguns totais ainda não incluem alterações offline pendentes.

Recalcular isso no navegador significaria manter um segundo motor financeiro, e um
motor sutilmente diferente do real é pior do que um número honestamente
desatualizado.

## Central de sincronização

`/offline-sync` mostra contagens (pendentes, bloqueadas, conflitos, falhas),
estado de conexão e do cofre, última sincronização, ação manual e a lista de
operações com recurso, tipo, horário, tentativas, próxima tentativa, último erro
seguro e estado de dependência, além de tentar de novo, editar, resolver e
descartar. Nunca exibe payload cru, JSON interno ou id de dono.

Um indicador compacto aparece no shell **apenas quando há algo a dizer**, com
contagem limitada a `99+` e o motivo no nome acessível.

### Quais telas aceitam ação offline

O shell decide por rota. Em `/transactions`, `/budgets`, `/goals`, `/offline-sync`
e `/wishlist` (inclusive a página de um item) tudo fica habilitado **exceto** os
controles marcados como online-only, que ficam desabilitados com o motivo no
`title`. Nas demais rotas preparadas, a página inteira continua somente leitura,
para que um fluxo que nunca foi desenhado para replay não comece por acidente.

Essa decisão existe em um lugar só. A recusa do cliente de API a qualquer
requisição insegura continua sendo a fronteira real; o shell apenas explica antes
que a pessoa tente.

## Saída, bloqueio e remoção do cofre

Bloquear preserva fila, mapeamentos e conflitos criptografados, para o replay
imediatamente e limpa a chave e os dados decifrados da memória.

Sair da conta apaga a cópia local — inclusive trabalho que o servidor nunca viu.
Toda ação capaz de apagar o registro criptografado passa pelo mesmo diálogo:
sair da conta, desativar o acesso offline e descartar uma cópia ilegível pela
tela de desbloqueio.

### O que o aplicativo sabe antes de apagar

A chave de decifragem só existe em memória, então o estado normal depois de
qualquer recarregamento é um cofre que existe, guarda texto cifrado e não pode
ser aberto. Nesse estado a fila decifrada está vazia porque não há com o que
decifrá-la — não porque ela esteja vazia. Tratar as duas coisas como iguais é o
que permitia apagar semanas de trabalho offline atrás de um "Sair" genérico.

O risco é derivado do estado que o provedor já tem, sem ler o armazenamento e sem
decifrar nada:

| Estado do cofre | Risco | Comportamento |
| --- | --- | --- |
| ausente | `NO_LOCAL_COPY` | sai normalmente; não há cópia local |
| desbloqueado, fila vazia | `KNOWN_SAFE` | sai normalmente; desativar o acesso offline pede a confirmação comum, sem afirmar pendências |
| desbloqueado, com pendências | `KNOWN_PENDING` | aviso preciso, com as contagens reais |
| bloqueado | `UNKNOWN_LOCKED` | aviso conservador de incerteza |
| ilegível | `UNKNOWN_CORRUPTED` | aviso conservador, explicando que o conteúdo não pôde ser verificado |
| carregando ou desbloqueando | `BUSY` | ação destrutiva desabilitada, com aviso acessível de progresso |

**Não existe marcador em texto claro.** Nenhuma contagem, nenhum booleano,
nenhum identificador de mutação, tipo de recurso, dono, carimbo de tempo ou
status sai de dentro do texto cifrado autenticado — fechar essa lacuna com um
marcador legível teria movido a existência de trabalho pendente para fora da
fronteira de criptografia. O formato do cofre continua o V2; não houve V3.

**Um cofre bloqueado e vazio avisa à toa, e isso é a política.** O falso positivo
custa um diálogo; o contrário custa alterações que não existem em nenhum outro
lugar.

### Os dois passos

O primeiro aviso nunca apaga nada. Ele oferece cancelar, `Desbloquear e
verificar` — que leva à central de sincronização e ao formulário de desbloqueio
que já existe lá, sem criar um terceiro formulário de senha — e a ação
destrutiva, que apenas abre a segunda confirmação. Só a segunda, que diz
`Essa ação não pode ser desfeita.`, está ligada à exclusão.

Cancelar, desbloquear e verificar, e o primeiro passo destrutivo preservam o
registro criptografado intacto.

Se o usuário confirmar, a limpeza local acontece mesmo que o logout no servidor
falhe: uma saída que a pessoa pediu não pode deixar dados decifrados no
dispositivo porque a rede caiu. Se a remoção do IndexedDB falhar, o diálogo diz
isso e permanece aberto — o aplicativo nunca navega para o login relatando uma
exclusão que não aconteceu.

Em todos os casos a interface deixa explícito que **os dados já enviados ao
servidor não são apagados**.

### Cofre ilegível

Um cofre que não decifra recebe o mesmo fluxo, com a diferença de que o texto
explica que o conteúdo não pôde ser verificado — sem afirmar que há pendências.
Desbloquear com sucesso não é exigido para apagar: quem perdeu a senha ainda
precisa de um caminho de recuperação. Ele só é explícito e confirmado duas vezes.
A central de sincronização também aceita nova tentativa de senha nesse estado,
porque a causa mais comum de um cofre ilegível é uma senha digitada errada.

Perder a senha offline ou corromper o cofre significa perder as alterações
pendentes. A interface diz isso, e não sugere que elas existem no servidor.

## Garantias de segurança

- sessão do servidor é a autoridade; o dono vem sempre dela;
- nenhum `userId` vem do cliente; CSRF continua obrigatório;
- `/api` e `/api/**` continuam `NetworkOnly`;
- o Service Worker nunca recebe a fila decifrada; Cache Storage e localStorage não
  contêm dado de mutação;
- o IndexedDB guarda apenas texto cifrado;
- consultas de recibo são owner-scoped por construção — não existe busca só por
  `clientMutationId`;
- recibos são imutáveis; a mesma chave por dois donos é segura;
- id de servidor ou de cliente de outro dono se comporta como ausente, de forma
  indistinguível de inexistente — a diferença transformaria o endpoint em um
  oráculo de existência sobre as finanças alheias;
- rotas, tipos de recurso e operações arbitrárias não podem ser enfileirados;
- registros financeiros gerados não podem ser mutados pelo endpoint;
- não há despacho por reflexão nem desserialização Java insegura;
- payloads completos não são logados em produção; apenas identificadores seguros e
  códigos de resultado.

## Limites de desempenho

Lotes limitados, ordenação estável, compactação local, invalidação seletiva de
query, linhas colapsadas, formulários de conflito renderizados sob demanda,
índices owner-scoped, uma transação por mutação, retentativa limitada e mensagens
de broadcast mínimas.

Custo real da etapa no bundle de produção, medido com `vite build` antes
(`e3488a4`) e depois:

| Artefato | Antes | Depois | Diferença |
| --- | --- | --- | --- |
| `index.js` | 267,56 kB (gzip 85,72 kB) | 285,80 kB (gzip 91,14 kB) | +18,24 kB (+5,42 kB gzip) |
| `index.css` | 16,26 kB (gzip 4,46 kB) | 16,83 kB (gzip 4,55 kB) | +0,57 kB (+0,09 kB gzip) |
| Precache | 80 entradas · 1010,02 KiB | 80 entradas · 1057,82 KiB | +47,80 KiB |

A central de sincronização é carregada sob demanda como rota; o que entrou no
chunk principal é a fila, o motor de replay e a projeção, que qualquer tela com
pendências precisa.

## Limitações conhecidas

- a sincronização acontece somente com o aplicativo aberto e o cofre desbloqueado;
- não há replay em Service Worker nem Background Sync;
- totais derivados não incluem pendências (avisado na interface);
- observações de preço offline são somente histórico;
- não há mesclagem automática de conflitos, por decisão;
- a cópia local pode ser removida pelo navegador ou pelo sistema operacional;
- com o cofre bloqueado o aplicativo não sabe se há pendências e avisa como se
  houvesse; um cofre bloqueado e vazio mostra o aviso à toa, por decisão;
- se a exclusão local falhar depois de um logout confirmado, a sessão do servidor
  já terminou e o registro criptografado permanece no dispositivo até que a
  exclusão seja repetida. Outro dono não consegue lê-lo, mas também não consegue
  criar a própria cópia offline nesse perfil de navegador antes de removê-lo.
