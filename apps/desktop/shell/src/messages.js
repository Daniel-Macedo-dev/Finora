'use strict'

// Every sentence the user can read in the shell (the web app has its own).

const paragraphs = (...texts) => texts.filter(Boolean).join('\n\n')
const seeLogs = (logsDir) => `Veja os registros em ${logsDir}.`

/** Why a copy failed, by the code of backupMake.js, when the destination is the reason. */
const COPY_FAILURES = {
  NO_SPACE: 'Faltou espaço no local escolhido.',
  NO_PERMISSION: 'O Windows não deixou gravar nessa pasta.',
  TARGET_GONE: 'O local escolhido não está mais disponível.',
}

const restored = (date) => `Os dados de ${date} foram restaurados. Entre com o usuário e a senha daquele dia.`

module.exports = {
  loading: 'Abrindo o Finora…',

  portBusy: (port) =>
    `A porta ${port} já está em uso. Feche o outro programa que a usa e abra o Finora de novo. ` +
    'O Finora precisa dessa porta fixa para guardar seus dados offline.',

  portRefused: (port) =>
    `O Windows não liberou a porta ${port}, que o Finora precisa usar. ` +
    'Reinicie o computador e abra o Finora de novo.',

  portUnavailable: (port) =>
    `O Finora não conseguiu usar a porta ${port}. Reinicie o computador e abra o Finora de novo.`,

  startFailed: (logsDir) => `O Finora não conseguiu iniciar. Veja os registros em ${logsDir}.`,

  dataInUse:
    'Outro processo do Finora ainda está usando os seus dados. Reinicie o computador e abra o Finora de novo. ' +
    'Seus dados não foram alterados.',

  crashed: (logsDir) =>
    'O Finora parou inesperadamente. Feche esta janela e abra o Finora de novo. ' +
    `Se acontecer outra vez, veja os registros em ${logsDir}.`,

  downgrade: (current, last) =>
    `Esta versão do Finora (${current}) é mais antiga que a versão que usou seus dados (${last}). ` +
    `Instale a versão ${last} ou mais nova. Seus dados não foram alterados.`,

  loadFailed: (logsDir) =>
    'O Finora não conseguiu abrir a própria janela. Feche esta janela e abra o Finora de novo. ' +
    `Se acontecer outra vez, veja os registros em ${logsDir}.`,

  backupFailed: (logsDir) =>
    'Não foi possível guardar a cópia de segurança dos seus dados antes de atualizar. ' +
    `Nada foi alterado. Libere espaço em disco e abra o Finora de novo. Veja os registros em ${logsDir}.`,

  webCacheFailed: (logsDir) =>
    'Não foi possível preparar a tela da nova versão do Finora. Feche esta janela e abra o Finora de novo. ' +
    `Se acontecer outra vez, veja os registros em ${logsDir}.`,

  closeToExit: 'Feche esta janela para sair.',

  // The progress window of the copy of the data; each line is a paragraph.
  progress: {
    backup: 'Fazendo a cópia de segurança…\nNão desligue o computador.',
    check: 'Conferindo o arquivo…',
    restore: 'Restaurando a cópia de segurança…\nNão desligue o computador.',
  },
  waitToClose: 'Espere terminar. O Finora não pode ser fechado agora.',

  update: {
    available: (version) => `Há uma nova versão (${version}). Baixar e instalar agora?`,
    install: 'Baixar e instalar',
    later: 'Depois',
    upToDate: (version) => `Você já está na versão mais recente do Finora (${version}).`,
    failed: 'Não foi possível verificar as atualizações agora. Veja os registros para os detalhes.',
    busy: 'Já existe uma verificação ou um download de atualização em andamento.',
    notInstalled: 'As atualizações só funcionam no Finora instalado.',
    refused:
      'A atualização foi recusada porque não passou na verificação de integridade. ' +
      'Nada foi instalado e o Finora continua como está. Veja os registros para os detalhes.',
  },

  operationBusy: 'Já há uma cópia, uma restauração ou uma atualização em andamento. Espere terminar.',

  restoreHint: 'Se você tem uma cópia de segurança, pode restaurá-la pelo menu Arquivo.',

  backup: {
    filterName: 'Cópia de segurança do Finora (*.finora)',
    title: 'Fazer cópia de segurança',
    question: paragraphs(
      'O Finora vai parar por um momento, copiar para um arquivo os dados de todas as contas de usuário e abrir de ' +
        'novo na tela de entrada. O que não foi salvo nas telas se perde.',
      'Guarde o arquivo fora deste computador, em um pen drive, por exemplo. Ele não tem senha: quem tiver o ' +
        'arquivo consegue ver esses dados.',
      'Para entrar depois de restaurar, valem o usuário e a senha de hoje.',
      'Se houver alterações ainda não enviadas na central de sincronização, elas não entram na cópia.',
    ),
    buttons: ['Cancelar', 'Escolher onde salvar'],
    ownFolder: 'Essa pasta é usada pelo próprio Finora. Escolha outra, como Documentos ou um pen drive.',
    done: (file, size) => paragraphs('Cópia de segurança pronta.', `${file} (${size})`),
    failed: (code, logsDir) =>
      paragraphs(
        'Não foi possível fazer a cópia de segurança. Seus dados não foram alterados.',
        Object.hasOwn(COPY_FAILURES, code) ? COPY_FAILURES[code] : seeLogs(logsDir),
      ),
  },

  restore: {
    title: 'Restaurar cópia de segurança',
    question: (date, version) =>
      paragraphs(
        `Cópia de ${date}, feita no Finora ${version}.`,
        'Tudo o que está no Finora agora, de todas as contas de usuário, será trocado pelo que está nesta cópia. As ' +
          'senhas e os códigos de recuperação voltam a ser os daquele dia. O que não foi salvo nas telas se perde.',
        'O acesso offline deste computador será desativado: a cópia offline será apagada, com as alterações que ' +
          'ainda não foram enviadas.',
        'Antes de trocar, o Finora guarda os dados de agora, caso você precise voltar.',
        'Use só uma cópia feita por você ou por alguém de confiança.',
      ),
    buttons: ['Cancelar', 'Restaurar'],

    // The chosen file cannot be restored.
    unreadable: 'Não foi possível ler este arquivo.',
    notACopy: 'Este arquivo não é uma cópia de segurança do Finora.',
    damaged: 'Esta cópia está incompleta ou danificada e não pode ser restaurada.',
    newer: 'Esta cópia foi feita por uma versão mais nova do Finora. Atualize o Finora e tente de novo.',
    otherPostgres:
      'Esta cópia é de uma versão do Finora que a versão instalada neste computador não consegue restaurar.',
    notPrepared: (logsDir) =>
      paragraphs('Não foi possível preparar a restauração. Nada foi alterado.', seeLogs(logsDir)),
    noSpace: (drive, needed, free) =>
      `Falta espaço em ${drive}: são necessários ${needed} e há ${free} livres. Nada foi alterado.`,

    // What a restore ends with (restoreSwap.js).
    notSaved: ({ reason, drive }, logsDir) =>
      paragraphs(
        'Não foi possível guardar os dados de agora, então nada foi restaurado. Seus dados não foram alterados.',
        reason === 'noSpace' ? `Faltou espaço em ${drive}.` : seeLogs(logsDir),
      ),
    undone: ({ interrupted }, logsDir) =>
      interrupted
        ? 'A restauração não terminou. Seus dados estão como antes.'
        : paragraphs('A cópia não pôde ser restaurada. Seus dados estão como antes.', seeLogs(logsDir)),
    stillNoData: (logsDir) =>
      paragraphs(
        'A cópia não pôde ser restaurada. Este computador continua sem dados do Finora.',
        seeLogs(logsDir),
      ),
    /** `safetyCopy` is null when there was no data folder to copy. */
    done: (date, safetyCopy) =>
      paragraphs(
        restored(date),
        safetyCopy &&
          `A cópia dos dados de antes está em ${safetyCopy}. Ela é apagada se você desinstalar o Finora e escolher ` +
            'remover os dados.',
      ),
    doneFolderKept: (date, keptDir) =>
      paragraphs(
        restored(date),
        `Não foi possível fazer a cópia dos dados de antes. A pasta com eles foi guardada em ${keptDir}. O Finora ` +
          'não consegue restaurar essa pasta, mas não a apague.',
      ),
    /** `safetyCopy` is null when there is none. */
    cannotOpen: (safetyCopy, logsDir) =>
      paragraphs(
        'A cópia não pôde ser restaurada, e o Finora não conseguiu abrir os dados de antes. Nada foi apagado.' +
          (safetyCopy ? ` Eles também estão em uma cópia em ${safetyCopy}.` : ''),
        seeLogs(logsDir),
      ),
    offlineNotErased: (profileDir, logsDir) =>
      paragraphs(
        'Os dados foram restaurados, mas o Finora não conseguiu apagar os dados offline antigos deste computador. ' +
          'Feche esta janela e abra o Finora de novo. Se este aviso voltar, feche o Finora, apague a pasta ' +
          `${profileDir} (seus lançamentos não estão nela) e abra o Finora.`,
        seeLogs(logsDir),
      ),
  },

  menu: {
    file: 'Arquivo',
    backup: 'Fazer cópia de segurança…',
    restore: 'Restaurar cópia de segurança…',
    restoreBefore: 'Restaurar os dados de antes…',
    quit: 'Sair',
    help: 'Ajuda',
    checkUpdates: 'Verificar atualizações…',
    openLogs: 'Abrir pasta de registros',
    version: (version) => `Finora ${version}`,
  },
}
