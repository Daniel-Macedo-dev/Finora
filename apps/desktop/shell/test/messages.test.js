'use strict'

// The texts of the backup copy and of the restore, letter by letter.

const test = require('node:test')
const assert = require('node:assert/strict')

const messages = require('../src/messages')

const LOGS = 'C:\\Finora\\logs'
const SEE_LOGS = 'Veja os registros em C:\\Finora\\logs.'
const lines = (...paragraphs) => paragraphs.join('\n\n')

test('the menu entries and the filter of the Windows windows', () => {
  assert.equal(messages.menu.backup, 'Fazer cópia de segurança…')
  assert.equal(messages.menu.restore, 'Restaurar cópia de segurança…')
  assert.equal(messages.menu.restoreBefore, 'Restaurar os dados de antes…')
  assert.equal(messages.backup.filterName, 'Cópia de segurança do Finora (*.finora)')
})

test('one operation at a time, and the way in from a start that failed', () => {
  assert.equal(
    messages.operationBusy,
    'Já há uma cópia, uma restauração ou uma atualização em andamento. Espere terminar.',
  )
  assert.equal(messages.restoreHint, 'Se você tem uma cópia de segurança, pode restaurá-la pelo menu Arquivo.')
})

test('the question before a copy, and what a copy ends with', () => {
  const { backup } = messages

  assert.equal(backup.title, 'Fazer cópia de segurança')
  assert.equal(
    backup.question,
    lines(
      'O Finora vai parar por um momento, copiar para um arquivo os dados de todas as contas de usuário e abrir de ' +
        'novo na tela de entrada. O que não foi salvo nas telas se perde.',
      'Guarde o arquivo fora deste computador, em um pen drive, por exemplo. Ele não tem senha: quem tiver o ' +
        'arquivo consegue ver esses dados.',
      'Para entrar depois de restaurar, valem o usuário e a senha de hoje.',
      'Se houver alterações ainda não enviadas na central de sincronização, elas não entram na cópia.',
    ),
  )
  assert.deepEqual(backup.buttons, ['Cancelar', 'Escolher onde salvar'])
  assert.equal(
    backup.ownFolder,
    'Essa pasta é usada pelo próprio Finora. Escolha outra, como Documentos ou um pen drive.',
  )
  assert.equal(
    backup.done('E:\\a.finora', '12 MB'),
    lines('Cópia de segurança pronta.', 'E:\\a.finora (12 MB)'),
  )
})

test('a copy that failed says why when the destination is the reason, else where the logs are', () => {
  const first = 'Não foi possível fazer a cópia de segurança. Seus dados não foram alterados.'

  for (const [code, second] of [
    ['NO_SPACE', 'Faltou espaço no local escolhido.'],
    ['NO_PERMISSION', 'O Windows não deixou gravar nessa pasta.'],
    ['TARGET_GONE', 'O local escolhido não está mais disponível.'],
    ['OTHER', SEE_LOGS],
    [undefined, SEE_LOGS],
    ['toString', SEE_LOGS],
  ]) {
    assert.equal(messages.backup.failed(code, LOGS), lines(first, second), String(code))
  }
})

test('a file that cannot be restored', () => {
  const { restore } = messages

  assert.equal(restore.unreadable, 'Não foi possível ler este arquivo.')
  assert.equal(restore.notACopy, 'Este arquivo não é uma cópia de segurança do Finora.')
  assert.equal(restore.damaged, 'Esta cópia está incompleta ou danificada e não pode ser restaurada.')
  assert.equal(
    restore.newer,
    'Esta cópia foi feita por uma versão mais nova do Finora. Atualize o Finora e tente de novo.',
  )
  assert.equal(
    restore.otherPostgres,
    'Esta cópia é de uma versão do Finora que a versão instalada neste computador não consegue restaurar.',
  )
  assert.equal(
    restore.notPrepared(LOGS),
    lines('Não foi possível preparar a restauração. Nada foi alterado.', SEE_LOGS),
  )
  assert.equal(
    restore.noSpace('C:\\', '3 GB', '900 MB'),
    'Falta espaço em C:\\: são necessários 3 GB e há 900 MB livres. Nada foi alterado.',
  )
})

test('the question before a restore', () => {
  const { restore } = messages

  assert.equal(restore.title, 'Restaurar cópia de segurança')
  assert.equal(
    restore.question('27/12/2026 às 14h05', '1.2.0'),
    lines(
      'Cópia de 27/12/2026 às 14h05, feita no Finora 1.2.0.',
      'Tudo o que está no Finora agora, de todas as contas de usuário, será trocado pelo que está nesta cópia. As ' +
        'senhas e os códigos de recuperação voltam a ser os daquele dia. O que não foi salvo nas telas se perde.',
      'O acesso offline deste computador será desativado: a cópia offline será apagada, com as alterações que ' +
        'ainda não foram enviadas.',
      'Antes de trocar, o Finora guarda os dados de agora, caso você precise voltar.',
      'Use só uma cópia feita por você ou por alguém de confiança.',
    ),
  )
  assert.deepEqual(restore.buttons, ['Cancelar', 'Restaurar'])
})

test('a restore that did not happen', () => {
  const { restore } = messages
  const notSaved = 'Não foi possível guardar os dados de agora, então nada foi restaurado. Seus dados não foram alterados.'

  assert.equal(restore.notSaved({ reason: 'noSpace', drive: 'C:\\' }, LOGS), lines(notSaved, 'Faltou espaço em C:\\.'))
  assert.equal(restore.notSaved({ reason: 'log' }, LOGS), lines(notSaved, SEE_LOGS))
  assert.equal(
    restore.undone({ interrupted: false }, LOGS),
    lines('A cópia não pôde ser restaurada. Seus dados estão como antes.', SEE_LOGS),
  )
  assert.equal(
    restore.undone({ interrupted: true }, LOGS),
    'A restauração não terminou. Seus dados estão como antes.',
  )
  assert.equal(
    restore.stillNoData(LOGS),
    lines('A cópia não pôde ser restaurada. Este computador continua sem dados do Finora.', SEE_LOGS),
  )
})

test('a restore that worked', () => {
  const { restore } = messages
  const first = 'Os dados de 27/12/2026 às 14h05 foram restaurados. Entre com o usuário e a senha daquele dia.'
  const date = '27/12/2026 às 14h05'

  assert.equal(
    restore.done(date, 'C:\\s\\a.finora'),
    lines(
      first,
      'A cópia dos dados de antes está em C:\\s\\a.finora. Ela é apagada se você desinstalar o Finora e escolher ' +
        'remover os dados.',
    ),
  )
  assert.equal(restore.done(date, null), first)
  assert.equal(
    restore.doneFolderKept(date, 'C:\\s\\pgdata-1'),
    lines(
      first,
      'Não foi possível fazer a cópia dos dados de antes. A pasta com eles foi guardada em C:\\s\\pgdata-1. O Finora ' +
        'não consegue restaurar essa pasta, mas não a apague.',
    ),
  )
})

test('a restore that left the app unable to open', () => {
  const { restore } = messages
  const first =
    'A cópia não pôde ser restaurada, e o Finora não conseguiu abrir os dados de antes. Nada foi apagado.'

  assert.equal(
    restore.cannotOpen('C:\\s\\a.finora', LOGS),
    lines(`${first} Eles também estão em uma cópia em C:\\s\\a.finora.`, SEE_LOGS),
  )
  assert.equal(restore.cannotOpen(null, LOGS), lines(first, SEE_LOGS))
  assert.equal(
    restore.offlineNotErased('C:\\Users\\x\\AppData\\Roaming\\Finora', LOGS),
    lines(
      'Os dados foram restaurados, mas o Finora não conseguiu apagar os dados offline antigos deste computador. ' +
        'Feche esta janela e abra o Finora de novo. Se este aviso voltar, feche o Finora, apague a pasta ' +
        'C:\\Users\\x\\AppData\\Roaming\\Finora (seus lançamentos não estão nela) e abra o Finora.',
      SEE_LOGS,
    ),
  )
})
