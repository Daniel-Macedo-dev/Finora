# PWA e acesso offline seguro

## Escopo

O Finora é instalável e pode abrir o shell sem rede. O acesso a dados financeiros
offline é opcional, local e criptografado. Esta etapa cobre instalação, Service
Worker e leitura offline; a escrita offline veio na etapa seguinte, descrita em
[offline-sync.md](offline-sync.md).

## Instalação e Service Worker

`vite-plugin-pwa` 1.3 usa Workbox para gerar `manifest.webmanifest`, `sw.js` e um
precache revisionado do HTML, JavaScript, CSS, fontes e ícones locais. O manifesto
declara pt-BR, escopo raiz, modo standalone, cores da marca e ícones 192, 512 e
maskable derivados do favicon do Finora.

Navegações recebem `index.html` como fallback. `/api` e `/api/**` são
`NetworkOnly`; JSON de autenticação, CSRF, perfil ou finanças nunca entra em Cache
Storage. Caches estáticos obsoletos são removidos na ativação. Um worker novo fica
aguardando, a interface anuncia a atualização e só envia `SKIP_WAITING` após a
ação “Atualizar agora”; o helper do Workbox recarrega após a troca do controller.

No aplicativo para Windows a tela nova vale já na primeira abertura depois de uma
atualização: antes de subir a API, o shell apaga só o service worker e o Cache
Storage da origem, nunca o IndexedDB, o `localStorage` ou os cookies.

Quando o arquivo de uma página não carrega, a tela de erro toma o lugar da
página e só recarrega a pedido da pessoa, nunca sozinha:

- com uma versão nova aguardando, oferece “Atualizar agora” (vale também sem
  conexão, porque o worker novo já está no dispositivo);
- sem conexão com o Finora, diz isso e não oferece recarregar, que não traria o
  arquivo; o botão aparece quando a conexão volta;
- nos demais casos, oferece “Recarregar o aplicativo”.

Se a cópia offline está desbloqueada, a tela avisa que depois de recarregar ela
pede a senha local de novo. Nenhuma tela de erro bloqueia, desbloqueia ou apaga
o cofre e a fila.

## Cofre criptografado

O opt-in “Ativar acesso offline neste dispositivo” exige uma senha local própria,
com no mínimo 12 caracteres e confirmação. Ela não é a senha da conta, não é
recuperável (o código de recuperação da conta não a recupera) e nunca é
persistida. Perder a senha exige excluir e recriar a cópia.

Há exatamente um registro em IndexedDB por perfil do navegador. O formato v1 usa:

- PBKDF2-HMAC-SHA-256, 310.000 iterações e salt aleatório de 128 bits;
- AES-256-GCM e IV aleatório novo de 96 bits em toda escrita;
- metadados versionados de cofre/dados, KDF, salt, IV, ciphertext e timestamps;
- identidade estável do proprietário somente dentro do ciphertext autenticado.

A `CryptoKey` derivada existe apenas durante a operação criptográfica; senha e
chave não são gravadas. Falha de autenticação GCM, senha errada, Base64 inválido ou
schema desconhecido produzem a mesma mensagem genérica e mantêm o cofre bloqueado.
O usuário pode tentar novamente ou excluir explicitamente a cópia; não há fallback
em texto claro nem reset silencioso.

## Dataset e identidade

O proprietário gravado no cofre tem a forma
`{id, displayName, username?, email?}`. A posse é decidida só pelo `id`; o nome
de exibição e o nome de usuário servem para a tela. Uma cópia nova, ou
atualizada, grava `{id, displayName, username}`. Uma cópia de uma conta migrada,
preparada antes do login por nome de usuário, tem `email` no lugar, e esse texto
é o nome de usuário da conta. Desbloquear ou regravar o cofre nunca reescreve o
proprietário, e o formato dos dados não mudou. Um proprietário sem `id`, sem
`displayName` ou sem nenhum dos dois campos de nome é tratado como cofre
corrompido.

A chave do cofre não depende do nome de usuário nem da senha da conta. Quem perde
a senha da conta e não tem o código de recuperação não consegue recuperar a
conta.

“Atualizar dados offline” busca um conjunto limitado: perfil dentro do payload,
dashboard e orçamentos do mês atual, contas, página 0 de transações (20), resumos de
cartões, recorrentes e próximos três meses, previsão de 90 dias, metas, resumo da
wishlist, primeira página de notificações ativas e preferências. Imports, detalhes
de fatura, histórico de preços, uploads e páginas ilimitadas são excluídos.

Somente queries bem-sucedidas da allowlist são serializadas; erros e mutation cache
nunca são persistidos. A allowlist é validada novamente na hidratação e timestamps
originais são preservados. A troca é atômica: o registro válido anterior só é
substituído depois de criptografia e verificação local bem-sucedidas.

O modo `UNLOCKED_OFFLINE` não representa uma sessão autenticada no servidor. Exibe
proprietário, timestamp e aviso de desatualização, desabilita controles de escrita
e bloqueia POST/PUT/PATCH/DELETE no cliente central antes de CSRF ou `fetch`.
Conteúdo não preparado recebe uma mensagem específica.

Na reconexão, `/auth/me` volta a ser autoridade. Mesmo proprietário retorna ao modo
online e revalida as queries; sessão expirada bloqueia e limpa dados descriptografados;
outro proprietário nunca é mesclado. Um cofre existente precisa ser excluído antes
de outro ser criado.

## Ciclo de vida e falhas

Estados: `ABSENT`, `LOCKED`, `UNLOCKING`, `UNLOCKED_ONLINE`, `UNLOCKED_OFFLINE` e
`CORRUPTED` (além do carregamento inicial). Bloquear descarta a chave e o
conteúdo descriptografado, mantendo em disco apenas ciphertext, e em regra limpa
o QueryClient. Há bloqueio por 15 minutos de inatividade e após cinco minutos em
background. Contam como atividade o clique (ou toque) e a tecla; salvar na cópia
não conta. Voltar à janela antes dos cinco minutos cancela a contagem do
background. A cópia aberta também é bloqueada quando a sessão termina ou passa a
ser de outra conta; nesse caso o aplicativo guarda a resposta sobre quem está
conectado e limpa o resto. Ver [offline-sync.md](offline-sync.md#replay).

Há uma exceção, para não desmontar a tela e o formulário de quem continua
conectado. Ela vale só quando todas estas condições se cumprem: a cópia estava
aberta nesta aba, não foi aberta offline, o navegador está online, a última
leitura de `/auth/me` teve sucesso e nomeou o dono da cópia, e a cópia guarda só
respostas dessa conta (cópias de versões antigas ficam fora). Nesse caso a
resposta sobre a conta, as telas, as mutações e o que foi lido da API depois da
cópia ficam. Do que veio da cópia, o que nenhuma tela lê sai do cache; o que uma
tela lê é pedido de novo à API sem sair da tela, que mostra o valor anterior até
a resposta chegar e continua com ele se a leitura falhar. Depois desse bloqueio
o aplicativo pergunta ao servidor quem está conectado, porque outra aba pode ter
trocado o cookie: se for outra conta ou ninguém, o que era da conta anterior sai
do cache; se a pergunta falhar, nada muda. Em qualquer dúvida, e quando o
servidor recusa a fila por ser de outra conta, o cache é limpo.

Excluir o cofre deixou de ser um efeito colateral de sair da conta. Como a chave
só vive em memória, um cofre que existe está quase sempre bloqueado, e nesse
estado o aplicativo não consegue saber se a fila guarda trabalho que o servidor
nunca recebeu — apagar por conta própria era apagar às cegas. Sair da conta,
desativar o acesso offline e descartar uma cópia ilegível passam agora pelo mesmo
diálogo, com aviso conservador e duas confirmações quando o conteúdo é
desconhecido. Confirmada a exclusão, a limpeza local acontece mesmo se o logout
no servidor falhar; se a remoção do IndexedDB falhar, isso é relatado em vez de
silenciado. Nada disso altera o servidor. Ver
[offline-sync.md](offline-sync.md).

IndexedDB indisponível, transação abortada e quota excedida são apresentados como
falha de armazenamento; atualização falha não apaga o registro anterior. O tamanho
criptografado é aproximado. O navegador ou sistema operacional pode remover dados.
Não há garantia contra dispositivo/navegador totalmente comprometido.

## Testes e navegadores

Vitest cobre criptografia, adulteração, IV/salt novos, schemas, armazenamento,
allowlist/hidratação e bloqueio central de mutações. `npm run verify:pwa` prova os
artefatos, fallback e `/api` NetworkOnly. `e2e/pwa-offline.spec.ts` executa 12
jornadas Chromium contra o preview de produção. Instalação real varia por navegador;
iOS usa “Adicionar à Tela de Início”. Não há inspeção automatizada da UI do sistema.

## Exclusões explícitas

Sem Background Sync, Web Push, importação de extrato offline ou replay no Service
Worker. O servidor continua autoritativo.

## Etapa seguinte (concluída)

O modo offline da versão web deixou de ser somente leitura para um conjunto
explícito de operações seguras; no aplicativo para Windows ele serve só para
consultar. A fila criptografada, os recibos de idempotência, as versões
otimistas e a resolução de conflitos estão descritos em
[offline-sync.md](offline-sync.md); o cofre passou a `VAULT_SCHEMA_VERSION = 2` com
migração não destrutiva a partir de V1. O formato dos dados dentro do texto
cifrado está em `DATA_SCHEMA_VERSION = 3`, com a cadeia V1 → V2 → V3 rodando em
memória no desbloqueio; os derivados em cache anteriores ao multi-moeda são
descartados em vez de reinterpretados, e podem ser recuperados preparando a
cópia offline de novo, online.
