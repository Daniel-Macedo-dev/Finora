# Finora desktop (spike)

Casca Electron, instalador NSIS por usuário (sem assinatura de código) e teste de
atualização local, com assinatura própria da atualização (Ed25519). Spike: nada aqui é release.

## Arquitetura

1. **Electron** (`apps/desktop/shell`) é só janela, supervisor e atualizador.
2. A **API Spring Boot** roda como app-image do `jpackage` (`apps/desktop/sidecar`),
   iniciada pelo shell com `FinoraApi.exe`, sem Java na máquina.
3. O **PostgreSQL 16** vai embutido na API (zonky), com dados em `%LOCALAPPDATA%\Finora\pgdata`.
4. A **web** (`apps/web/dist`) está *dentro do jar da API* (perfil Maven `desktop-web`);
   não é empacotada uma segunda vez no instalador.
5. A janela abre `http://127.0.0.1:57431`: API e web na **mesma origem**, então `/api`
   relativo, cookies e CSRF funcionam sem nenhum ajuste na web.
6. A **origem é fixa** (`http://127.0.0.1:57431`): é a chave do cofre offline (IndexedDB) e
   do service worker. A API, porém, **escuta na porta fixa 27431**: o Windows pode reservar a
   57431 (está na faixa dinâmica), e a 27431 fica abaixo dela. Antes do `ready`, o shell passa
   ao Chromium `host-resolver-rules` = `MAP 127.0.0.1:57431 127.0.0.1:27431`. Ninguém
   precisa escutar na 57431, e ela não é sondada. A regra só vale para o Chromium: as
   requisições Node do processo principal (saúde e parada) vão direto à 27431. O shell não
   reescreve `Host` nem `Origin`; a API aceita `Host: 127.0.0.1:57431` porque recebe
   `FINORA_DESKTOP_ORIGIN_PORT=57431`. Se a 27431 não puder ser usada, o shell mostra uma
   janela de erro (em uso por outro programa: fechar o programa; recusada pelo Windows:
   reiniciar o computador) e nunca escolhe outra porta.
7. Parada: `POST /desktop/shutdown` com token aleatório por execução (variável
   `FINORA_DESKTOP_SHUTDOWN_TOKEN`); 20 s depois, `taskkill /T /F`. O PostgreSQL
   sobrado de uma parada forçada é encerrado pelo pid de `postmaster.pid`.
8. Uma instância só (`requestSingleInstanceLock`); a segunda foca a primeira e sai. Se um processo anterior do Finora
   ainda segura o `pgdata`, a API sai na partida e a janela de erro diz que outro processo usa os dados e pede para reiniciar o computador.
9. Antes de atualizar, cópia fria do `pgdata`; versão mais antiga que a dos dados é recusada.
10. Atualização: `electron-updater` (`latest.yml` + blockmap), `autoDownload=false`,
    `autoInstallOnAppQuit=false`, `allowDowngrade=false`; nada instala sem a assinatura Ed25519
    do instalador (ver "Update integrity").
11. Na primeira abertura depois de uma atualização (ou sem registro de versão, mas com `pgdata`), o shell apaga o
    service worker e o Cache Storage antes de subir a API, para a tela antiga não falar com a API nova; IndexedDB,
    `localStorage` e cookies ficam. Se a limpeza falhar, a API não sobe e a próxima abertura tenta de novo.
    Conferência com Electron e dois builds da web: `test/manual/web-cache-check.js`.

Versões fixas (conferidas no npm em 2026-12-18): electron 45.8.2, electron-builder 26.18.0,
electron-updater 6.8.11, playwright-core 1.66.1 (só dev, anexa por CDP; sem download de navegador).

## Conta e acesso

O login é por **nome de usuário** e senha. No cadastro o app mostra um **código de recuperação** uma única vez; é com
ele que se cria uma senha nova ("Esqueci minha senha"). **Sem o código de recuperação ninguém consegue recuperar a
conta**, e quem esquece a senha sem tê-lo guardado perde o acesso aos dados dessa conta. Uma conta criada quando o
login era por e-mail continua funcionando: o nome de usuário dela é o próprio texto do e-mail, com a mesma senha, e o
código pode ser gerado no perfil. A cópia fria do `pgdata` feita antes de atualizar não mudou. Contrato em
[`docs/identity.md`](../../docs/identity.md).

## Onde ficam as coisas

| O quê | Onde |
|---|---|
| Banco | `%LOCALAPPDATA%\Finora\pgdata` |
| Registros | `%LOCALAPPDATA%\Finora\logs\shell.log` e `api.log` (zerados na partida se > 5 MB) |
| Cópias frias | `%LOCALAPPDATA%\Finora\backups\pgdata-<versão antiga>-<aaaammddThhmmssZ>` (UTC; as 3 últimas) |
| Estado do shell | `%LOCALAPPDATA%\Finora\shell-state.json` (`lastRunVersion`, gravado após a API ficar saudável) |
| Perfil do Chromium (IndexedDB, service worker, cookies) | `%APPDATA%\Finora` |
| App instalado | `%LOCALAPPDATA%\Programs\Finora` |

`FINORA_DESKTOP_DATA_DIR` troca a pasta do banco **só para execuções de dev e teste**.
Detalhe da cópia: se já existe cópia da mesma versão antiga, não se copia de novo (uma
segunda tentativa de iniciar não pode expulsar a cópia de antes da atualização). Se a
cópia falhar, o shell não sobe a API. Antes de copiar, um `postgres.exe` sobrado de uma parada forçada
(o `postmaster.pid` ainda aponta para um processo vivo) é encerrado; se ele não puder ser encerrado, a cópia é
abortada (nada é copiado, a janela de erro de cópia aparece): nunca se copia um banco em execução.

## Como construir

```powershell
npm --prefix apps/web ci
npm --prefix apps/web run build
# app-image 0.0.1 (FinoraApi) e, para o teste de atualização, FinoraApiV2 com a migração V999:
powershell -NoProfile -ExecutionPolicy Bypass -File apps/desktop/sidecar/build-app-image.ps1 -WithWeb -ExtraMigrationDir apps/api/src/test/resources/desktop-extra-migration/db/migration
npm --prefix apps/desktop/shell ci
npm --prefix apps/desktop/shell run dist
```

`dist` gera `apps/desktop/shell/dist/v0.0.1/Finora-Setup-0.0.1.exe` (+ `.blockmap`, `latest.yml`) e
`dist/v0.0.2/...` (0.0.2 usa `FinoraApiV2`). Em `CI` só a 0.0.1, salvo `FINORA_BOTH=1`. Uma versão:
`npm --prefix apps/desktop/shell run pack:version -- 0.0.2`. Falta de app-image = erro claro antes de qualquer build.
O nome e o ícone do alerta do Windows e do botão da barra de tarefas vêm do próprio `Finora.exe`: o electron-builder
grava no recurso de versão e no ícone dele o `productName` e o `build/icon.ico`. Nada é assinado (`signExecutable: false`).
O feed gravado no `app-update.yml` é o das releases do repositório no GitHub (`FINORA_FEED_URL` não é mais usado); o teste de atualização local o substitui por `FINORA_DEV_UPDATE_FEED` (`http://127.0.0.1:57801/`).
Rodar em desenvolvimento: `npm --prefix apps/desktop/shell run setup:electron` (uma vez; o Electron 45 não baixa o
binário no `npm install`) e `npm --prefix apps/desktop/shell start` (usa `FINORA_API_IMAGE_DIR` ou a app-image do sidecar).

## Como rodar os testes

Unitários (semver, rotação e cópia fria de backup, navegação da janela, assinatura e portão da atualização,
script de assinatura): `npm --prefix apps/desktop/shell test`. As chaves de teste são geradas na memória; nenhuma
chave privada vai a disco nem é impressa.

Contra o app **instalado** (`<exe>` = `%LOCALAPPDATA%\Programs\Finora\Finora.exe`; anexa por CDP em
`FINORA_CDP_PORT`, padrão 9333; registros em `build/test-logs`, capturas em `build/screenshots`):

```powershell
node apps/desktop/shell/scripts/flow-pwa.mjs <exe>          # 1ª execução: cadastro, conta, transação, PWA
node apps/desktop/shell/scripts/flow-relaunch.mjs <exe>     # 2ª execução: dados, cofre e service worker
node apps/desktop/shell/scripts/second-instance.mjs <exe>   # segunda instância recusada
node apps/desktop/shell/scripts/measure.mjs <exe> first     # tempo até a janela e memória (JSON)
npm --prefix apps/desktop/shell run update-test             # usa dist/v0.0.1/Finora-Setup-0.0.1.exe e dist/v0.0.2
node apps/desktop/shell/scripts/update-test.mjs --v1 apps/desktop/shell/dist/v0.0.1/Finora-Setup-0.0.1.exe --v2dir apps/desktop/shell/dist/v0.0.2
```

`update-test.mjs` recusa rodar sobre instalação ou dados existentes (use `--force` por sua conta).
Passos: servidor de feed em 57801 (serve também os `.sig`), instalação silenciosa 0.0.1, `flow-pwa`, cinco
atualizações ruins que precisam ser **recusadas** com a 0.0.1 e os dados intactos (sem `.sig`; instalador adulterado
com o sha512 do `latest.yml` recalculado; assinada por outra chave K2; instalador 0.0.1 antigo, assinado, oferecido como
0.0.3; assinada por K1 sem injetar a chave, isto é, contra a lista de chaves do app instalado), `flow-relaunch`,
atualização automática para 0.0.2 assinada com a chave de teste K1 (cópia fria, migração 999; a página marcada no
cache da 0.0.1 não pode voltar), `flow-relaunch`,
recusa de downgrade e reinstalação, desinstalação silenciosa com dados mantidos. K1 e K2 nascem na memória do
teste e K1 chega ao app só por `FINORA_DEV_UPDATE_PUBLIC_KEYS`. Cada passo imprime `STEP <n> OK ...`; o fim é
`UPDATE TEST OK`. O app que o instalador reabre
depois da atualização não tem porta de depuração: é fechado por `taskkill` sem `/F` (WM_CLOSE).
A sessão não sobrevive ao reinício, então `flow-relaunch` entra de novo; `RELAUNCH OK <ms>` conta até o
primeiro título (o da tela inicial, que muda com os dados, ou "Entrar no Finora"), e o tempo até a tela inicial após o
login sai numa linha à parte. Os textos que os scripts procuram na tela ficam em `scripts/ui-texts.mjs`;
`test/uiTexts.test.js` falha quando um deles some do código.

## Desinstalação

Silenciosa (`Uninstall Finora.exe /S`) e durante atualização: **os dados ficam**. Interativa fora de atualização:
pergunta "Remover também os seus dados do Finora…?" (padrão **Não**); Sim apaga `%LOCALAPPDATA%\Finora` e `%APPDATA%\Finora`.

## Version scheme

The whole product follows one `MAJOR.MINOR.PATCH` sequence:

- **PATCH:** fixes.
- **MINOR:** new features.
- **MAJOR:** an old version can no longer be updated in place.

Web `v1.0.0` and desktop `v0.0.1`, `v1.1.0`, `v1.2.0`, `v1.3.0`, `v1.3.1` and `v1.3.2` are already published; the next version is `1.3.3`.

## Release (draft)

The workflow `.github/workflows/desktop-release.yml` builds the Windows installer and, for a tag, creates a **draft**
GitHub release. It never publishes anything.

**What triggers what**

- A pull request that touches `apps/desktop/**`, `apps/api/**` or the workflow is a **dry run**: it builds the web app,
  the API app-image and the unsigned installer, and uploads the workflow artifact `finora-desktop-unsigned`. It uses no
  secret and creates no release.
- A pushed tag `v<version>` is a **release run**: the same build, then a separate job signs the update and creates the
  draft release. There is no manual trigger.

**Release notes.** They live in `docs/releases/<version>.md` (plain pt-BR) and become the body of the GitHub release.
Add the file in the same pull request as the version bump: the release job fails without it. The notes must include the
Windows SmartScreen warning (the installer is not code-signed).

**Who and how.** The maintainer (or the coordinator) pushes the tag, never CI or a worker:

1. Bump `version` in `apps/desktop/shell/package.json` and add `docs/releases/<version>.md` through a normal pull request
   and merge it.
2. Tag the merge commit of that pull request on `main` and push the tag:

   ```powershell
   git fetch origin
   git tag v<version> <merge commit sha of that pull request on main>
   git push origin v<version>
   ```

   The tag name must equal `v` + the `version` in `package.json`; the run fails otherwise.
3. The release job waits for approval of the Environment `release`. It needs the repository or environment secret
   `FINORA_UPDATE_SIGNING_KEY` (the PKCS8 PEM of the Ed25519 update key). If the secret is empty, the job fails before it
   signs or creates anything.
4. The result is a **draft** release `Finora <version>` with `Finora-Setup-<version>.exe`, `Finora-Setup-<version>.exe.sig`,
   `Finora-Setup-<version>.exe.blockmap` and `latest.yml`. It is never marked as the latest release, and nothing is
   published.

The build fails if the built app does not embed the production update public key (fingerprint
`lIKJ7WLfdPgDSrjV4mfK5BPdVNouYxYAcucOhZtgKtg=`).

**How to test the draft.** Only logged-in maintainers can see a draft release. Test it by hand on a clean Windows
profile:

1. Download the `.exe` from the draft and install it (Windows SmartScreen warns because the installer has no
   Authenticode certificate: choose "More info", then "Run anyway").
2. Use the app and create some data. It lives in `%LOCALAPPDATA%\Finora` and `%APPDATA%\Finora`.
3. Choose **Ajuda > Verificar atualizações…**. With no newer signed release published, nothing must be offered or
   installed: the app says either that it is already on the latest version or that it could not check for updates. The
   second message is expected while GitHub has no published latest release with update files.
4. Close and reopen the app: the data must still be there.
5. Uninstall and answer **No** (the default) when asked to remove your data: the data must be kept.

`scripts/update-test.mjs` does not check a release draft. It validates the update mechanism on the local `dist` spike
builds (fixtures 0.0.1 -> 0.0.2, with the test-only migration V999), on a clean Windows profile, with a local feed and
throwaway keys. It refuses to run over an existing install, existing data or a download left in the updater cache.

**Publishing the draft.** Making the release non-draft turns on the update feed for every installed app. That is the
maintainer's decision only, and it must never happen before the installer was tested.

Publish it with **Set as the latest release** checked. The GitHub provider of `electron-updater` reads
`/releases/latest`, so installed apps cannot see a release that is not the latest. For the same reason, a later
non-desktop release marked as latest would hide desktop updates: keep one version line for all releases of the
repository.

**Key rotation or loss:** see "Update integrity" below.

## Update integrity

Sem certificado de assinatura de código, o `electron-updater` só confere o **sha512 em `latest.yml`**, que vem do
mesmo canal do instalador: quem consegue trocar o instalador troca o `latest.yml` junto, então o sha512 só pega
corrupção, não adulteração. Por isso cada atualização carrega uma **assinatura destacada Ed25519**, verificada no
processo principal com `node:crypto` (sem dependência nova). Produção: provedor `github` (releases do
repositório); o feed `http://127.0.0.1` do teste só vale para o teste, e o shell só aceita
`FINORA_DEV_UPDATE_FEED` em loopback.

**Mensagem assinada** (UTF-8): `finora-update-v1\n<versão>\n<sha512 do instalador em base64>`. A versão entra na
mensagem porque o `latest.yml` não é assinado: sem isso, um instalador antigo e válido poderia ser oferecido com um
número de versão novo (replay). A assinatura (64 bytes, em base64) fica em `Finora-Setup-<versão>.exe.sig`, ao lado
do instalador e do `latest.yml`. Código: `src/updateSignature.js` (formato e verificação), `src/updateGate.js`
(decisão, sem Electron, testável) e `src/updater.js` (ligação ao `electron-updater`).

**Fluxo no app instalado** (`autoDownload=false`, `autoInstallOnAppQuit=false`, `allowDowngrade=false`):

1. `update-available`: baixa o `.sig` (HTTPS no app instalado; `http` só em loopback e só com o feed de teste; teto de
   1 KB; 15 s; cada redirecionamento é conferido, e um salto para `http` é recusado). Sem chave, sem `.sig`, `.sig` malformado ou versão que não é
   mais nova que a instalada: recusa **antes de qualquer download**.
2. Download. `verifyUpdateCodeSignature` roda a mesma conferência no instalador recém-baixado (segundo portão).
3. `update-downloaded`: recalcula o sha512 de `info.downloadedFile`, exige `info.version` (texto) igual à versão cuja
   assinatura foi capturada (versão ausente no evento também é recusa) e verifica a assinatura com as chaves em
   uso. Só então chama `quitAndInstall()`. `disableWebInstaller` fica ligado.
   Este é o portão completo: o `electron-updater` **não** chama o `verifyUpdateCodeSignature` para um arquivo que
   já estava no cache e aceita esse arquivo pelo sha512 do `latest.yml`; a conferência no `update-downloaded` cobre
   esse caso (arquivo adulterado e plantado no cache).

**Falha fecha.** Qualquer falha (sem chaves, `.sig` ausente, 404, grande demais ou lixo, chave errada, arquivo
adulterado, versão diferente, offline, arquivo ilegível) apaga o arquivo baixado e a pasta `pending` do cache do
atualizador, registra `update refused: <motivo>` em `shell.log`, não instala, não derruba o app e não repete: o
indicador de ocupado é zerado e só a próxima verificação agendada tenta de novo. Fica fora do alcance: um atacante
local que troque o arquivo entre a verificação e o instalador.

**Chave de produção.** O app embute uma só chave pública (`PUBLIC_KEYS` em `src/updateSignature.js`). Impressão
digital (sha256 do DER, em base64): `lIKJ7WLfdPgDSrjV4mfK5BPdVNouYxYAcucOhZtgKtg=`. A chave privada fica com o
mantenedor, fora do repositório (segredo do CI); nunca é commitada, lida de arquivo do repositório nem impressa.
Rotação: publicar uma versão com duas chaves, assinar com a nova e tirar a antiga numa versão posterior (qualquer uma
que confira basta).

**Assinar um instalador** (o segredo vem só da variável de ambiente, nunca de arquivo do repositório; sem ela o
comando sai com erro e nada é escrito; nem em erro a chave é impressa):

```powershell
$env:FINORA_UPDATE_SIGNING_KEY = '<PEM PKCS8 da chave privada>'
node apps/desktop/shell/scripts/sign-update.mjs apps/desktop/shell/dist/v0.0.2/Finora-Setup-0.0.2.exe   # [--version 0.0.2]
```

Gera `Finora-Setup-0.0.2.exe.sig`. A versão sai do nome do arquivo, se não vier em `--version`. Publique o `.exe`, o
`.sig` e o `latest.yml` juntos.

**Chaves de teste (só no teste local).** `FINORA_DEV_UPDATE_PUBLIC_KEYS` (PEMs de chaves públicas SPKI; `\n` literal
vale como quebra de linha) soma chaves à lista, **mas só vale com `FINORA_DEV_UPDATE_FEED` aceito** (loopback). Sem o
feed de teste a variável é ignorada: o app instalado confia só na chave de produção, e uma atualização assinada por
uma chave de teste é recusada. O `update-test` gera K1 e K2 na memória e passa só as públicas.

**`publisherName` (segundo portão).** O `electron-updater` só chama `verifyUpdateCodeSignature` se o
`app-update.yml` tiver `publisherName`. No electron-builder 26.18 não existe `win.publisherName` (o campo vive em
`win.signtoolOptions.publisherName` e em cada entrada de `publish`); o nome fictício `FinoraUpdateSignature` foi posto
em `publish[0].publisherName` no `electron-builder.yml`, que o electron-builder copia para o `app-update.yml`. **Verificado:** o nome
chega ao `app-update.yml` do app instalado (`publisherName: - FinoraUpdateSignature`); o `update-test` registra
`APP-UPDATE.YML publisherName PRESENT` logo após instalar a 0.0.1. Se um dia ficar `ABSENT`, só vale o portão do
`update-downloaded`, que já é completo.

**Trecho do registro das recusas** (rodada real do `update-test`, com instaladores 0.0.1 e 0.0.2 construídos aqui):

```text
update refused: signature download failed: HTTP 404                  (sem .sig, antes de baixar)
update refused: signature does not match the downloaded file         (instalador adulterado, sha512 do latest.yml recalculado)
update refused: signature does not match the downloaded file         (assinado por outra chave, K2)
update refused: signature does not match the downloaded file         (instalador 0.0.1 assinado, oferecido como 0.0.3)
update refused: signature does not match the downloaded file         (K1 sem injeção de chave: só a chave de produção vale)
UPDATE TEST OK                                                       (0.0.1 -> 0.0.2 assinado com K1 instala e mantém os dados)
```

**SmartScreen.** A assinatura Ed25519 da atualização não é um certificado Authenticode: o Windows não a conhece e o
instalador continua disparando o SmartScreen ("O Windows protegeu o computador"; "Mais informações" e depois
"Executar assim mesmo"). Ela protege a cadeia de atualização do app, não tira esse aviso.

## Spike results

Rodado em 18/12/2026 neste host (Windows 11, sem administrador, só Node + JDK 21), com o instalador real
`Finora-Setup-0.0.1.exe`/`0.0.2.exe`, sem assinatura. Horários dos logs em UTC (BRT = UTC-3). Logs completos
copiados para uma pasta mantida fora do repositório.

### Passos

Do `scripts/update-test.mjs` (`UPDATE TEST OK`), do `shell.log` e dos scripts avulsos:

- **Build** (sem admin): `npm --prefix apps/desktop/shell run dist` -> `DIST OK 0.0.1 224.9 MB` e `DIST OK 0.0.2 224.9 MB`
  em 1 min 55 s (com o Electron e o NSIS baixados pelo electron-builder no próprio usuário).
- **Instalar** (per-user, `/S /currentuser`): `2026-12-18T20:32:55Z STEP 2 OK silent install 0.0.1 16.1` (s);
  pasta `%LOCALAPPDATA%\Programs\Finora`.
- **Abrir**: `2026-12-18T20:33:16Z MAIN WINDOW after 20979 ms at http://127.0.0.1:57431/`.
- **PWA no shell**: `PWA OK origin http://127.0.0.1:57431`, `PWA OK service worker active, scope http://127.0.0.1:57431/`,
  `PWA OK indexedDB ["finora-offline-vault"]`, `PWA OK cache storage 103 entries, none under /api`
  (`/api` fica NetworkOnly). Conta e lançamento criados pela interface:
  `DATA account "Conta Desktop ..." created`, `DATA transaction "Compra Desktop ..." created`.
- **Fechar**: `CLOSED gracefully in 2509 ms` (`POST /desktop/shutdown`, o PostgreSQL para por `pg_ctl stop`).
- **Reabrir**: `2026-12-18T20:34:43Z DATA still there` (após a atualização, ver abaixo): conta, lançamento, cofre
  `finora-offline-vault` e service worker continuam; login pela interface (a sessão não sobrevive ao fechar).
- **Segunda instância recusada**: `second instance exited with 0` e `SECOND INSTANCE REFUSED` (só uma árvore de
  `Finora.exe` e uma da API).
- **Atualização 0.0.1 -> 0.0.2 por dentro do app** (feed local `http://127.0.0.1:57801`, só para teste):
  `UPDATE available 0.0.2` -> `UPDATER File has 3664 changed blocks` / `To download: 75,908.13 KB (33%)` ->
  `UPDATE downloaded 0.0.2` -> `UPDATE installing 0.0.2` (silencioso, `--updated /S --force-run`) ->
  `BACKUP OK ...\Finora\backups\pgdata-0.0.1-20261218T203406` -> `flyway version 999 applied` ->
  `STEP 4 OK update 0.0.1 -> 0.0.2 through electron-updater 65.4` (s).
- **Dados mantidos após a atualização**: `STEP 5 OK flow-relaunch on 0.0.2 (data, vault, service worker) 17.5`.
- **Downgrade recusado**: instalador 0.0.1 por cima do 0.0.2, `STARTUP verdict=downgrade lastRunVersion=0.0.2`,
  `DOWNGRADE REFUSED running=0.0.1 lastRunVersion=0.0.2` (janela de erro pt-BR, a API nem sobe; porta 57431
  livre); `STEP 6 OK downgrade refused (0.0.1 installer over 0.0.2) 72.3` e reinstalar o 0.0.2 devolveu os dados.
- **Desinstalar** (silencioso): `STEP 7 OK silent uninstall keeps the data 12.7`; pasta de instalação removida,
  `%LOCALAPPDATA%\Finora\pgdata` e `%APPDATA%\Finora` ficaram. (O teste apagou essas pastas no fim, depois
  de copiar os logs; a pergunta interativa Sim/Não do desinstalador **não foi exercida** por automação.)

### Medidas

| Medida | Valor |
|---|---|
| Instalador 0.0.1 / 0.0.2 | 235.812.786 B (224,9 MB) cada |
| Instalado (`%LOCALAPPDATA%\Programs\Finora`) | 493,8 MB (Electron + app-image da API de 134 MB) |
| Instalação silenciosa | 16,1 s (update-test) e 20 s (instalação avulsa) |
| Primeira abertura até janela usável (dados novos, initdb) | 21,0 s (primeira, no teste) e 33,8 s (após reinstalar, arquivos recém-gravados) |
| Aberturas seguintes | 14,5 s, 14,5 s, 22,2 s (a última logo depois de reinstalar o 0.0.2) |
| Memória (working set, 15 s após abrir) | Electron 378-396 MB (4 processos) + API 416-418 MB + PostgreSQL 255-279 MB (16 processos) = 1050-1091 MB (a memória compartilhada é contada em cada processo: soma superestima) |
| Atualização 0.0.1 -> 0.0.2 | 62,8 s no total (download diferencial 24,3 s; instalador + cópia fria do pgdata + migração 38,5 s) |
| Fechar | 1,0-2,8 s |
| Cópia fria do pgdata antes da migração | pgdata de 51 MB |

### Capturas de tela

Copiadas para uma pasta mantida fora do repositório:

- `pwa-loading.png`: janela "Abrindo o Finora…".
- `pwa-dashboard.png`: a tela inicial (pt-BR) na janela instalada, depois de criados a conta e o lançamento.
- `relaunch-loading.png`, `relaunch-transactions.png`: segunda abertura e lançamentos mantidos.
- `downgrade-refused.png`: janela de erro de downgrade.
