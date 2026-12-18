# Finora desktop (spike F-DESK D3)

Casca Electron, instalador NSIS por usuário (sem assinatura) e teste de
atualização local. Spike: nada aqui é release.

## Arquitetura

1. **Electron** (`apps/desktop/shell`) é só janela, supervisor e atualizador.
2. A **API Spring Boot** roda como app-image do `jpackage` (`apps/desktop/sidecar`),
   iniciada pelo shell com `FinoraApi.exe`, sem Java na máquina.
3. O **PostgreSQL 16** vai embutido na API (zonky), com dados em `%LOCALAPPDATA%\Finora\pgdata`.
4. A **web** (`apps/web/dist`) está *dentro do jar da API* (perfil Maven `desktop-web`);
   não é empacotada uma segunda vez no instalador.
5. A janela abre `http://127.0.0.1:57431`: API e web na **mesma origem**, então `/api`
   relativo, cookies e CSRF funcionam como no navegador, sem mudar a web.
6. A **porta é fixa (57431)**: a origem é a chave do cofre offline (IndexedDB) e do
   service worker. Porta ocupada vira janela de erro; o shell nunca escolhe outra.
7. Parada: `POST /desktop/shutdown` com token aleatório por execução (variável
   `FINORA_DESKTOP_SHUTDOWN_TOKEN`); 20 s depois, `taskkill /T /F`. O PostgreSQL
   sobrado de uma parada forçada é encerrado pelo pid de `postmaster.pid`.
8. Uma instância só (`requestSingleInstanceLock`); a segunda foca a primeira e sai.
9. Antes de atualizar, cópia fria do `pgdata`; versão mais antiga que a dos dados é recusada.
10. Atualização: `electron-updater` (`latest.yml` + blockmap), `autoDownload=false`.

Versões fixas (conferidas no npm em 2026-12-18): electron 45.8.2, electron-builder 26.18.0,
electron-updater 6.8.11, playwright-core 1.66.1 (só dev, anexa por CDP; sem download de navegador).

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
cópia falhar, o shell não sobe a API.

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
`FINORA_FEED_URL` define o feed gravado no `app-update.yml` (padrão `http://127.0.0.1:57801/`).
Rodar em desenvolvimento: `npm --prefix apps/desktop/shell run setup:electron` (uma vez; o Electron 45 não baixa o
binário no `npm install`) e `npm --prefix apps/desktop/shell start` (usa `FINORA_API_IMAGE_DIR` ou a app-image do sidecar).

## Como rodar os testes

Unitários (semver, rotação de cópias, cópia fria): `node --test apps/desktop/shell/test`.

Contra o app **instalado** (`<exe>` = `%LOCALAPPDATA%\Programs\Finora\Finora.exe`; anexa por CDP em
`FINORA_CDP_PORT`, padrão 9333; registros em `build/test-logs`, capturas em `build/screenshots`):

```powershell
node apps/desktop/shell/scripts/flow-pwa.mjs <exe>          # 1ª execução: cadastro, conta, transação, PWA
node apps/desktop/shell/scripts/flow-relaunch.mjs <exe>     # 2ª execução: dados, cofre e service worker
node apps/desktop/shell/scripts/second-instance.mjs <exe>   # segunda instância recusada
node apps/desktop/shell/scripts/measure.mjs <exe> first     # tempo até a janela e memória (JSON)
node apps/desktop/shell/scripts/update-test.mjs --v1 apps/desktop/shell/dist/v0.0.1/Finora-Setup-0.0.1.exe --v2dir apps/desktop/shell/dist/v0.0.2
```

`update-test.mjs` recusa rodar sobre instalação ou dados existentes (use `--force` por sua conta).
Passos: servidor de feed em 57801, instalação silenciosa 0.0.1, `flow-pwa`, atualização automática para 0.0.2
(cópia fria, migração 999), `flow-relaunch`, recusa de downgrade e reinstalação, desinstalação silenciosa
com dados mantidos. Cada passo imprime `STEP <n> OK ...`; o fim é `UPDATE TEST OK`. O app que o instalador reabre
depois da atualização não tem porta de depuração: é fechado por `taskkill` sem `/F` (WM_CLOSE).
A sessão não sobrevive ao reinício, então `flow-relaunch` entra de novo; `RELAUNCH OK <ms>` conta até o
primeiro título (Visão geral ou Entrar), e o tempo até o painel após o login sai numa linha à parte.

## Desinstalação

Silenciosa (`Uninstall Finora.exe /S`) e durante atualização: **os dados ficam**. Interativa fora de atualização:
pergunta "Remover também os seus dados do Finora…?" (padrão **Não**); Sim apaga `%LOCALAPPDATA%\Finora` e `%APPDATA%\Finora`.

## Confiança na atualização (sem assinatura)

Sem certificado, o `electron-updater` confere o **sha512 do instalador em `latest.yml`** e os hashes do
blockmap, ambos obtidos do mesmo canal HTTPS de onde vem o feed. Não há assinatura de editor: quem escreve no
feed controla a atualização. O instalador sem assinatura dispara o SmartScreen. Produção: provedor `github`
(`publish: [{provider: github}]`, releases do repositório); o feed `http://127.0.0.1` do teste só vale para o
teste, e o shell só aceita `FINORA_DEV_UPDATE_FEED` em loopback.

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
- `pwa-dashboard.png`: "Visão geral" (pt-BR) na janela instalada, com a conta e o lançamento criados.
- `relaunch-loading.png`, `relaunch-transactions.png`: segunda abertura e lançamentos mantidos.
- `downgrade-refused.png`: janela de erro de downgrade.
