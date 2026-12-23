# Identidade: login por usuário e recuperação de senha

Este documento é o contrato único de identidade do Finora: rotas, campos,
formas de resposta, statuses, códigos de erro, títulos, tipos e mensagens em
português. A API e a web são escritas contra ele, sem adaptação. Ele não
descreve implementação.

O Finora funciona no computador da pessoa e **não envia e-mail**. A conta
entra com **usuário e senha**. A recuperação é feita com um **código de
recuperação** local, mostrado uma única vez. Nomes de campo JSON em camelCase;
identificadores em inglês; textos de interface e mensagens em pt-BR.

## Perda de acesso

Sem o código de recuperação não é possível criar uma nova senha. O Finora
funciona só neste computador e ninguém consegue recuperar a conta por você:
nem o aplicativo, nem quem o desenvolve. Quem esquece a senha e não guardou o
código perde o acesso aos dados dessa conta. Trocar a senha no perfil não
altera o código; para trocar o código, a pessoa gera um novo no perfil com a
senha atual.

## Endpoints

| Endpoint | Acesso | Corpo da requisição | Sucesso |
|---|---|---|---|
| `POST /api/auth/register` | público | `displayName`, `username`, `password` | 201, campos de `UserResponse` + `recoveryCode`; abre a sessão |
| `POST /api/auth/login` | público | `username`, `password` | 200 `UserResponse`; troca o id da sessão |
| `GET /api/auth/me` | autenticado | nenhum | 200 `UserResponse` |
| `PUT /api/profile` | autenticado | como hoje (`displayName`) | 200 `UserResponse` |
| `POST /api/profile/password` | autenticado | como hoje (`currentPassword`, `newPassword`) | 200 `UserResponse` |
| `POST /api/auth/claim-legacy` | público, protegido por token, só API | `token`, `displayName`, `username`, `password` | 200, campos de `UserResponse` + `recoveryCode` |
| `POST /api/auth/recover` | público, protegido por CSRF | `username`, `recoveryCode`, `newPassword` | 200 `{ "recoveryCode": "..." }` |
| `POST /api/profile/recovery-code` | autenticado | `currentPassword` | 200 `{ "recoveryCode": "..." }` |
| `GET /api/auth/csrf` | público | nenhum | 204 |

Rota web da recuperação: `/forgot-password` (tela "Esqueci minha senha",
acessível pelo link da tela de login). O reivindicar-legado
(`claim-legacy`) não tem tela: é só API.

### `UserResponse`

```json
{
  "id": 1,
  "displayName": "Ana Silva",
  "username": "ana.silva",
  "hasRecoveryCode": true,
  "createdAt": "2026-12-18T12:00:00Z"
}
```

- `hasRecoveryCode` é booleano. A coluna histórica de e-mail das contas migradas não aparece em nenhuma resposta da API.
- `recoveryCode` aparece no **nível superior** do corpo apenas em
  `POST /api/auth/register` (201) e `POST /api/auth/claim-legacy` (200), ao
  lado dos campos de `UserResponse`, no formato agrupado
  `XXXXX-XXXXX-XXXXX-XXXXX`.
- `login`, `me`, `PUT /api/profile` e `POST /api/profile/password` devolvem só
  `UserResponse`, nunca `recoveryCode`.
- `POST /api/auth/recover` e `POST /api/profile/recovery-code` respondem 200
  com `{ "recoveryCode": "..." }` e mais nada.
- O código nunca é devolvido de novo por nenhum endpoint.
- Um corpo de requisição de cliente antigo, de antes da migração das contas
  de e-mail, que ainda traga a propriedade `email` é aceito e a propriedade é
  ignorada. Corpo sem `username` responde 400.

## Nome de usuário

Dois níveis de regra:

- **Regra de cadastro** (`register` e `claim-legacy`): depois da
  normalização, de 3 a 32 caracteres, cada um entre `a-z`, `0-9`, `.`, `_` e
  `-`. Único entre todas as contas, sem diferenciar maiúsculas de minúsculas,
  e guardado já normalizado.
- **Regra só de consulta** (`login` e `recover`): de 1 a 255 caracteres depois
  de remover espaços das pontas. Nenhuma outra restrição.

**Usuário normalizado**: o texto sem espaços nas pontas e em minúsculas, com
regra independente de idioma (`Locale.ROOT`).

Contas migradas: o usuário de toda conta anterior à mudança é o texto do
antigo e-mail dela, já normalizado. Esses usuários estão isentos da regra de
cadastro (podem ter `@`, `+` ou mais de 32 caracteres), continuam sendo logins
válidos, sem pedido de renomeação, e são exibidos como estão. A regra de
cadastro vale só na criação de conta. A coluna antiga de e-mail é mantida no
banco, sem leitura nem escrita pela aplicação; contas novas não têm e-mail.

## Código de recuperação

- 20 caracteres do alfabeto Crockford de 32 símbolos (`0-9` e `A-Z` sem `I`,
  `L`, `O` e `U`): exatamente 100 bits, sorteados com fonte aleatória
  criptograficamente segura.
- Exibido em 4 grupos de 5 separados por `-`: `XXXXX-XXXXX-XXXXX-XXXXX`.
- Forma canônica: os 20 caracteres, sem agrupamento, em maiúsculas ASCII
  (20 bytes, abaixo do limite de 72 bytes do bcrypt).
- Só o hash bcrypt da forma canônica é guardado; o código é devolvido uma
  única vez.

**Código normalizado** (a mesma regra onde quer que um código seja digitado):

1. Um texto com mais de 64 caracteres antes da normalização não é
   normalizado: é inválido.
2. Removem-se espaço, tab, CR, LF e todo hífen ASCII (nada além disso; tab
   vertical, quebra de página e outros brancos permanecem e invalidam).
3. Letras ASCII viram maiúsculas, sem depender de idioma.
4. `I` e `L` valem `1`; `O` vale `0`.
5. Só é válido se restarem exatamente 20 caracteres do alfabeto. `U` e
   qualquer outro caractere (inclusive não ASCII) são inválidos.

## Erros

Todos os erros são `application/problem+json` (RFC 9457). Colunas: código
(`code`), status, título (`title`), tipo (`type`) e `detail`.

| `code` | Status | `title` | `type` | `detail` |
|---|---|---|---|---|
| `AUTH_INVALID_CREDENTIALS` | 401 | Falha de autenticação | `https://finora.app/errors/invalid-credentials` | Usuário ou senha inválidos. |
| `AUTH_RECOVERY_INVALID` | 401 | Falha de recuperação | `https://finora.app/errors/invalid-recovery` | Usuário ou código de recuperação inválidos. |
| `AUTH_TOO_MANY_ATTEMPTS` | 429 | Muitas tentativas | `https://finora.app/errors/too-many-attempts` | Muitas tentativas de acesso. Tente novamente mais tarde. (com `Retry-After`) |
| `USERNAME_ALREADY_TAKEN` | 422 | Regra de negócio violada | `https://finora.app/errors/business-rule` | Este usuário já existe. |
| `CURRENT_PASSWORD_INVALID` | 422 | Regra de negócio violada | `https://finora.app/errors/business-rule` | Senha atual incorreta. |
| `RECOVERY_CODE_CHANGED` | 422 | Regra de negócio violada | `https://finora.app/errors/business-rule` | O código de recuperação mudou. Atualize a página e tente de novo. |
| `LEGACY_CLAIM_INVALID` | 422 | Regra de negócio violada | `https://finora.app/errors/business-rule` | Código de migração inválido. |
| `LEGACY_CLAIM_UNAVAILABLE` | 422 | Regra de negócio violada | `https://finora.app/errors/business-rule` | "A migração de dados anteriores não está habilitada." (reivindicação desabilitada) ou "Não há dados anteriores aguardando migração." (nenhuma conta pendente; é a resposta de quem perde a corrida de versão, pois a conta pendente já foi reivindicada) |
| `CREDENTIALS_CHANGED` | 409 | Conflito de versão | `https://finora.app/errors/version-conflict` | Seus dados de acesso mudaram em outra sessão. Tente de novo. |
| `AUTH_UNAUTHENTICATED` | 401 | Não autenticado | `https://finora.app/errors/unauthenticated` | Faça login para continuar. |
| `CSRF_INVALID` | 403 | Requisição rejeitada | `https://finora.app/errors/csrf` | Token de proteção CSRF ausente ou inválido. |
| (sem `code`) | 409 | Conflito de dados | `https://finora.app/errors/conflict` | A operação conflita com dados existentes. |

Notas:

- `CREDENTIALS_CHANGED` só é respondido por `POST /api/profile/password`.
- Um token CSRF ausente ou forjado em qualquer `POST` protegido, inclusive
  `POST /api/auth/recover` e `POST /api/profile/recovery-code`, responde 403.
- O 409 genérico, sem `code`, é o de duas contas disputando o mesmo usuário ao
  mesmo tempo: o banco recusa a segunda, uma só conta é criada, e o registro
  de log leva só o nome da restrição e o SQLState, nunca o usuário.
- Títulos e tipos dos problemas já existentes (regra de negócio, conflito de
  versão e "Dados inválidos") não mudam.

### Erros 400 de campo

Problema "Dados inválidos" (`https://finora.app/errors/validation`), com o
erro no campo indicado:

| Campo | Quando | Mensagem |
|---|---|---|
| `username` | cadastro ou reivindicação fora da regra de cadastro, inclusive em branco | O usuário deve ter de 3 a 32 caracteres: letras sem acento, números, ponto, hífen ou sublinhado. |
| `username` | login ou recuperação em branco | Informe seu usuário. |
| `username` | login ou recuperação com mais de 255 caracteres depois de aparar | O usuário pode ter no máximo 255 caracteres. |
| `recoveryCode` | recuperação sem o campo `recoveryCode` (texto vazio ou só separadores não é 400: é o 401 genérico `AUTH_RECOVERY_INVALID`, contado pelo limitador) | Informe o código de recuperação. |
| `currentPassword` | geração do código em branco ou ausente | Informe a senha atual. |

Uma senha que está sendo definida (cadastro, reivindicação, troca de senha e
recuperação) tem de 8 a 72 caracteres e no máximo 72 bytes em UTF-8, o limite do
bcrypt: letras com acento e emojis ocupam mais de um byte. Acima dos bytes, o
400 vem no campo (`password` ou `newPassword`) com "A senha é longa demais:
letras com acento, emojis e alguns símbolos ocupam mais espaço. Use uma senha
mais curta."; acima de 72 caracteres, só com a mensagem do tamanho. O login e a
senha atual não têm esse limite. Um corpo sem `username` responde 400.

## Cadastro

`POST /api/auth/register` cria a conta, abre a sessão e responde 201. Um
usuário igual a um existente depois da normalização (por exemplo
`" Ana.Silva "` e `ana.silva`) responde 422 `USERNAME_ALREADY_TAKEN` e não
cria nada.

## Login

- O usuário é normalizado antes da busca. Em branco ou acima de 255
  caracteres é 400 e **não** toca o limitador de tentativas.
- Sucesso responde 200 `UserResponse` e troca o id da sessão.
- Senha errada, usuário desconhecido, conta desativada e conta pendente do
  legado respondem o **mesmo 401, byte a byte** (`AUTH_INVALID_CREDENTIALS`).
  Cada caso faz exatamente uma comparação bcrypt: contra o hash real quando a
  senha está errada e contra um hash fictício pré-calculado quando não há o
  que verificar.
- Limitador: 10 falhas por usuário normalizado e 50 por endereço, em janela de
  15 minutos. A tentativa seguinte responde 429 `AUTH_TOO_MANY_ATTEMPTS` com
  `Retry-After`, mesmo com a senha certa. Usuário desconhecido é limitado como
  um conhecido. Erro interno do servidor não conta como falha.
- `GET /api/auth/csrf` responde 204.

## Recuperação (`POST /api/auth/recover`)

Ordem de validação:

1. Erros 400 de campo (usuário ausente, em branco ou acima de 255; código
   ausente; `newPassword` fora de 8 a 72 caracteres ou acima de 72 bytes)
   respondem **antes de qualquer
   busca e sem tocar o limitador**.
2. O limitador é consultado (10 falhas por usuário e 50 por endereço, com
   contadores e mapa próprios, separados dos do login; a 11ª e a 51ª falha
   respondem 429 com `Retry-After`, mesmo com o código certo).
3. O código é normalizado e a forma é conferida. Forma inválida responde o 401
   genérico, sem busca e sem comparação bcrypt, e conta como falha.
4. Com a forma válida há **exatamente uma comparação bcrypt** em todos os
   casos: contra o hash do código quando a conta está ativa e tem código;
   contra o hash fictício quando o usuário é desconhecido, a conta está
   desativada ou pendente, ou não tem código.

Sucesso: troca o hash da senha, gasta o código usado, devolve um código novo
(200 `{ "recoveryCode": "..." }`), encerra todas as sessões desse usuário e
**não** abre sessão. Libera o bloqueio de login **só desse usuário**, nunca o
de um endereço: se o endereço da pessoa estiver bloqueado, o login ainda
responde 429 e ela espera.

Toda falha (usuário desconhecido, código errado, forma inválida, conta sem
código, conta desativada ou pendente, corrida de credenciais perdida) responde
o **mesmo 401 byte a byte**, `AUTH_RECOVERY_INVALID`, e não muda nada. A
recuperação é tudo ou nada: se qualquer parte falhar, senha, código e sessões
ficam como estavam.

## Versão de credenciais e compare-and-set

Cada conta tem uma versão de credenciais. Toda escrita do hash da senha ou do
hash do código (recuperação, troca de senha, primeira geração e nova geração
do código, reivindicação do legado) só vale se a versão que a requisição leu
ainda for a atual, e a avança. Quem perde a corrida não grava nada e responde,
sem devolver código:

| Operação que perdeu | Resposta |
|---|---|
| `POST /api/auth/recover` | 401 `AUTH_RECOVERY_INVALID` (conta como falha do limitador de recuperação) |
| `POST /api/profile/recovery-code` | 422 `RECOVERY_CODE_CHANGED` |
| `POST /api/profile/password` | 409 `CREDENTIALS_CHANGED` |
| `POST /api/auth/claim-legacy` | 422 `LEGACY_CLAIM_UNAVAILABLE` |

Quem vence grava exatamente o que o seu endpoint define: a troca de senha grava
a senha nova e **mantém o código**; a geração grava um código novo e mantém a
senha; a recuperação grava a senha nova e um código novo. Atualizar o nome de
exibição (`PUT /api/profile`) nunca grava hash, nunca avança a versão e nunca
conflita. Uma requisição que começa depois de outra escrita terminar é julgada
contra o novo estado (trocar a senha digitando a senha antiga como atual
responde 422 `CURRENT_PASSWORD_INVALID`). Respostas perdidas não têm reenvio
no servidor: se o 200 de uma recuperação não chega, a nova senha já está
valendo e a pessoa entra com ela e gera um código novo no perfil; se o 200 de
uma geração não chega, o código antigo já não vale e ela gera de novo com a
senha atual.

## Troca de senha (`POST /api/profile/password`)

A troca encerra as outras sessões da conta na mesma transação e mantém a que a
fez. Se encerrá-las falhar, a senha não muda.

## Código no perfil (`POST /api/profile/recovery-code`)

Autenticado. Corpo `{ "currentPassword": "..." }`. Responde 200
`{ "recoveryCode": "..." }`. O código anterior deixa de valer e as outras
sessões continuam abertas. Senha atual em branco ou ausente é 400 "Informe a
senha atual."; senha errada é 422 `CURRENT_PASSWORD_INVALID` ("Senha atual
incorreta."), igual à troca de senha; sem sessão é 401
`AUTH_UNAUTHENTICATED`. A primeira geração (conta sem código) e a nova geração
seguem a regra de versão acima.

## Reivindicação do legado (`POST /api/auth/claim-legacy`)

Só API, protegida por token. Aceita `token`, `displayName`, `username` (regra
de cadastro) e `password`, mantém o status 200 e o limitador por token, e
devolve os campos de `UserResponse` mais `recoveryCode`, mostrado uma vez como
no cadastro. Usuário fora da regra é 400; usuário repetido é 422
`USERNAME_ALREADY_TAKEN`. A escrita das credenciais segue a regra de versão.
A coluna antiga de e-mail não é alterada pela reivindicação.
