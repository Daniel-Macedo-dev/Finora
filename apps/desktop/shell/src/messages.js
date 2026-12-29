'use strict'

// Every sentence the user can read in the shell (the web app has its own).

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

  menu: {
    file: 'Arquivo',
    quit: 'Sair',
    help: 'Ajuda',
    checkUpdates: 'Verificar atualizações…',
    openLogs: 'Abrir pasta de registros',
    version: (version) => `Finora ${version}`,
  },
}
