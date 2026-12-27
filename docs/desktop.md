# Aplicativo para Windows

O Finora tem um aplicativo para Windows: uma janela própria que traz a API e o banco
de dados junto, sem Docker, sem Java e sem PostgreSQL instalados na máquina. Esta
página é para quem usa o aplicativo e para quem o mantém. Os números citados vêm da
rodada de medição de 18/12/2026 (Windows 11, instalador sem assinatura de código); eles
variam com o computador. O passo a passo de construção, os testes e os registros
completos dessa rodada estão em [`apps/desktop/README.md`](../apps/desktop/README.md).

## Requisitos

- Windows 10 ou 11, 64 bits.
- Sem permissão de administrador: a instalação é por usuário.
- Espaço em disco: o instalador tem 224,9 MB e o Finora instalado ocupa cerca de
  493,8 MB, fora os seus dados.
- Memória: na medição, o Finora aberto usou cerca de 1,05 a 1,09 GB somando a janela, a
  API e o banco (a soma superestima, porque memória compartilhada é contada em cada
  processo).
- A porta local `27431` livre (ver [Limitações](#limitações)).

## Instalar

1. Baixe `Finora-Setup-<versão>.exe` somente da página oficial de versões do projeto no
   GitHub.
2. Execute o instalador. Ele instala só para o seu usuário, em
   `%LOCALAPPDATA%\Programs\Finora`, e permite escolher outra pasta. Cria um atalho no
   menu Iniciar (não cria na área de trabalho). Com as notificações do Windows ligadas, se
   você remover esse atalho, o Finora o coloca de volta no próximo alerta: o Windows
   precisa dele para mostrar o nome do aplicativo.

> **Aviso do Windows ao instalar ("Editor desconhecido")**: o instalador do Finora ainda
> não tem assinatura digital paga, por isso o Windows SmartScreen pode mostrar "O Windows
> protegeu o seu PC" e "Editor: desconhecido". Isso é esperado. Baixe o instalador
> somente da página oficial de versões do projeto no GitHub, clique em **Mais
> informações** e depois em **Executar assim mesmo**. As atualizações automáticas do
> Finora só são instaladas se tiverem uma assinatura própria válida, verificada pelo
> aplicativo antes de instalar; se a verificação falhar, a atualização é recusada e você
> continua com a versão atual.

A assinatura própria das atualizações não é um certificado de código do Windows: ela
protege a cadeia de atualização do aplicativo, mas não remove o aviso do SmartScreen na
instalação.

## Primeiro uso

Ao abrir, a janela mostra "Abrindo o Finora…" enquanto o banco e a API sobem. Essa janela
e a de erro seguem o tema claro ou escuro do Windows. Se o Finora não puder
abrir, a janela de erro diz o motivo e o que fazer; fechá-la encerra o
aplicativo.

Na rodada de medição:

| Situação | Tempo até a janela utilizável |
|---|---|
| Primeira abertura, banco novo | 21,0 s |
| Aberturas seguintes | 14,5 s (duas vezes) e 22,2 s (logo depois de reinstalar) |
| Fechar o aplicativo | 1,0 a 2,8 s |

Depois, cadastre-se e comece a usar. A sessão não sobrevive ao fechamento do
aplicativo: ao abrir de novo, entre outra vez. Contas, lançamentos e o cofre offline
continuam onde estavam.

Só uma janela do Finora abre por vez: abrir um segundo atalho apenas traz a primeira
janela para a frente.

A janela abre em 1280x800 e não fica menor que 1000x700. O menu tem **Arquivo** e
**Ajuda**, sem opções de zoom. Links para outros endereços abrem no navegador.

## Onde ficam os dados

| O quê | Onde |
|---|---|
| Banco de dados | `%LOCALAPPDATA%\Finora\pgdata` |
| Cópias de segurança antes de atualizar | `%LOCALAPPDATA%\Finora\backups\pgdata-<versão antiga>-<data UTC>` (ficam as 3 últimas) |
| Registros (para diagnóstico) | `%LOCALAPPDATA%\Finora\logs\shell.log` e `api.log` |
| Dados da janela (cofre offline, cookies) | `%APPDATA%\Finora` |
| Programa instalado | `%LOCALAPPDATA%\Programs\Finora` |

Os dados ficam só no seu computador. Para uma cópia sua, use a exportação do próprio
Finora ([`data-export.md`](data-export.md)).

## Desinstalar

- Desinstalação silenciosa e a que o instalador faz durante uma atualização: **os dados
  ficam** (`%LOCALAPPDATA%\Finora` e `%APPDATA%\Finora`).
- Desinstalação interativa fora de atualização: o desinstalador pergunta "Remover também
  os seus dados do Finora…?". O padrão é **Não**. Respondendo **Sim**, ele apaga as duas
  pastas acima.

Na rodada de medição, a desinstalação silenciosa removeu a pasta do programa e manteve
os dados. A pergunta interativa existe no desinstalador, mas **não foi exercida por
automação**.

## Atualizações

- No menu **Ajuda**, **Verificar atualizações…** consulta o canal de versões. Se houver
  versão nova, o Finora pergunta "Baixar e instalar" ou "Depois". Nada é baixado nem
  instalado sem a sua resposta.
- Na primeira abertura de uma versão nova, antes de o banco ser migrado, o Finora guarda
  uma cópia fria dele (ver a tabela de dados). Se a cópia não puder ser feita, nada é
  alterado: a janela pede para liberar espaço em disco e abrir o Finora de novo.
- O Finora recusa abrir uma versão mais antiga que a que usou os seus dados: a janela
  pede para instalar a versão mais nova, e os dados não são alterados.

**Como a atualização é verificada.** Cada instalador publicado vem com um arquivo `.sig`:
uma assinatura Ed25519 própria, que cobre a versão e o conteúdo do instalador. O
aplicativo traz embutida a chave pública e confere a assinatura antes de baixar, de novo
no arquivo baixado e uma última vez antes de instalar. Se qualquer conferência falhar
(sem assinatura, assinatura de outra chave, instalador alterado, versão diferente da
anunciada, sem chave), a regra é **recusar**:

- nada é instalado e a versão atual continua como está;
- o arquivo baixado é apagado;
- se você pediu a verificação pelo menu, aparece: "A atualização foi recusada porque não
  passou na verificação de integridade. Nada foi instalado e o Finora continua como
  está. Veja os registros para os detalhes.";
- o motivo fica em `shell.log`, em uma linha `update refused: <motivo>`.

Sem chave de assinatura no aplicativo, não há atualização automática. O modelo de
confiança e o que ele não cobre estão em [`security.md`](security.md#aplicativo-para-windows).

Se a atualização falhar por falta de conexão, aparece "Não foi possível verificar as
atualizações agora."; tente de novo mais tarde, ou instale a versão nova baixando o
instalador da página oficial.

## Como funciona (resumo)

- Uma casca Electron cuida da janela, de iniciar e parar a API e das atualizações.
- A API é a mesma do Finora, empacotada com o seu próprio ambiente Java, e traz um
  PostgreSQL 16 embutido; o frontend vai dentro dela.
- A janela abre `http://127.0.0.1:57431`: API e interface na mesma origem, então
  cookies, CSRF e o service worker da interface funcionam nessa origem local. A API
  escuta, na verdade, na porta `27431` do próprio computador, e a janela é direcionada
  para ela.
- A escrita offline é só da versão web. No aplicativo nada novo entra na fila: se a
  API não responder, o salvamento falha na hora, avisa e mantém o formulário. O que
  a 1.1.0 deixou na fila pode ser enviado, lido ou removido na central de
  sincronização (ver [`offline-sync.md`](offline-sync.md)).
- Como a API roda no próprio computador, ficar sem Wi-Fi ou internet com o Finora aberto
  não muda nada: ler e salvar continuam funcionando.
- Se o Finora for encerrado à força e o banco continuar rodando sozinho, esse banco órfão
  é encerrado na próxima abertura. Enquanto outro Finora em execução estiver com a pasta de
  dados (trava `epg-lock`), nada é encerrado.

O detalhe está em [`architecture.md`](architecture.md#aplicativo-para-windows) e, para
quem constrói e publica, em [`apps/desktop/README.md`](../apps/desktop/README.md).

## Limitações

- **Sem assinatura de código paga:** o SmartScreen avisa na instalação (ver
  [Instalar](#instalar)).
- **Sem loja:** a distribuição é pelas versões do projeto no GitHub.
- **Só Windows**, 64 bits. Não há versão para macOS, Linux ou celular.
- **Porta fixa `27431`:** o Finora nunca escolhe outra porta. Com a porta ocupada, a
  janela avisa para fechar o outro programa e abrir o Finora de novo; se o Windows
  recusar a porta, avisa para reiniciar o computador. A origem da janela continua
  `http://127.0.0.1:57431`, que guarda o cofre offline e o service worker; nada precisa
  escutar na `57431`, então o Finora abre mesmo que o Windows a tenha reservado.
- **Uma instalação por usuário do Windows**, com os dados deste usuário.
- O consumo de memória e de espaço inclui a API e o banco no seu computador (ver
  [Requisitos](#requisitos)).
