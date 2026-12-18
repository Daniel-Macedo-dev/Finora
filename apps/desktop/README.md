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

*(a preencher pelo condutor; sem números inventados)*

### Passos

### Medidas

### Capturas de tela
