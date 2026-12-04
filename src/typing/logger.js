'use strict';

const log = require('electron-log/main');

log.initialize();
log.transports.file.level = 'debug';
// The terminal only needs to surface real status changes and failures —
// every click, tab key, and in-flight edit also logs at 'debug', which is
// the right level of detail for the file but floods a live terminal during
// normal dictation. The file lives in the per-OS userData logs folder (e.g.
// %APPDATA%/Captain Bing Bong/logs/main.log), so timing/ordering issues that
// only show up over a real session can be inspected after the fact.
log.transports.console.level = 'info';

module.exports = { logger: log };
