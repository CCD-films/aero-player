const { app, BrowserWindow, ipcMain, shell, clipboard } = require('electron');
const path = require('path');
const os = require('os');
const fs = require('fs');
const { spawn, spawnSync } = require('child_process');

// Windows 11 (build 22000 以降) のみ backgroundMaterial / DWM 角丸が使える
const winBuild = process.platform === 'win32' ? parseInt(os.release().split('.')[2], 10) : 0;
const useAcrylic = winBuild >= 22000;

// タスクバーへのピン留めには、ウィンドウとショートカットで AppUserModelID が
// 一致している必要がある。未設定だと Electron の既定 ID になり、ピン留めできない。
const APP_ID = 'com.aero.player';
app.setAppUserModelId(APP_ID);

let win;

function createWindow() {
  win = new BrowserWindow({
    width: 960,
    height: 660,
    minWidth: 720,
    minHeight: 480,
    frame: false,                    // 標準枠を外して自前のWindows風ボタンを使う
    // アクリルはウィンドウ矩形全体を塗るため、角丸は DWM に任せる (transparent:true だと DWM 角丸が効かない)
    // 非対応環境では transparent:true にフォールバックし、CSS の border-radius で角を丸める
    transparent: !useAcrylic,
    backgroundColor: '#00000000',
    ...(useAcrylic ? { backgroundMaterial: 'acrylic' } : {}),
    roundedCorners: true,
    hasShadow: true,
    show: false,
    icon: path.join(__dirname, 'build', 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  win.loadFile('index.html');
  win.once('ready-to-show', () => win.show());

  // 最大化 / フルスクリーンのときは DWM が角を丸めないので CSS 側も角丸を外す
  const sendState = () => {
    if (win && !win.isDestroyed()) {
      win.webContents.send('win:state', win.isMaximized() || win.isFullScreen());
    }
  };

  // 最大化やフルスクリーンから戻ると DWM のバックドロップ (アクリル) が外れたままになり、
  // 背景が真っ黒/不透明になる。状態が変わるたびに貼り直す。
  const reapplyBackdrop = () => {
    if (!useAcrylic || !win || win.isDestroyed()) return;
    win.setBackgroundColor('#00000000');
    win.setBackgroundMaterial('none');
    // 同一ティックで戻すと DWM 側に反映されないことがあるため一拍置く
    setTimeout(() => {
      if (win && !win.isDestroyed()) win.setBackgroundMaterial('acrylic');
    }, 50);
  };

  const onStateChange = () => { sendState(); reapplyBackdrop(); };

  for (const ev of ['maximize', 'unmaximize', 'restore', 'enter-full-screen', 'leave-full-screen']) {
    win.on(ev, onStateChange);
  }
}

/* ================= ライブラリ ================= */

const AUDIO_EXT = /\.(mp3|m4a|aac|flac|wav|ogg|opus|wma)$/i;

function libraryDir() {
  const dir = path.join(app.getPath('music'), 'AeroPlayer');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

const trackOf = file => ({ name: path.basename(file), path: file });

ipcMain.handle('lib:list', () => {
  const dir = libraryDir();
  return fs.readdirSync(dir)
    .filter(f => AUDIO_EXT.test(f))
    .map(f => trackOf(path.join(dir, f)));
});

// file:// の音声を Web Audio に通すとオリジン違いで無音になるため、
// バイト列を渡してレンダラ側で Blob URL を作る
ipcMain.handle('lib:read', (_e, file) => {
  const abs = path.resolve(file);
  // ライブラリ直下のファイルだけを許可する。
  // path.relative() の '..' 前方一致で判定すると、'..webm.mp3' のような
  // 正当なファイル名まで親ディレクトリ参照と誤判定してしまう。
  if (path.dirname(abs) !== path.resolve(libraryDir())) {
    throw new Error('ライブラリ外のファイルは読み込めません。');
  }
  return fs.readFileSync(abs);
});

ipcMain.handle('lib:reveal', () => shell.openPath(libraryDir()));

/* プレイリスト(★)の登録状況をファイルパスで永続化する */
const favFile = () => path.join(app.getPath('userData'), 'favorites.json');

ipcMain.handle('fav:get', () => {
  try {
    const data = JSON.parse(fs.readFileSync(favFile(), 'utf8'));
    return Array.isArray(data) ? data : [];
  } catch {
    return [];   // 未作成 / 壊れている場合は空扱い
  }
});

ipcMain.handle('fav:set', (_e, paths) => {
  fs.writeFileSync(favFile(), JSON.stringify(paths ?? []), 'utf8');
});

/* 音量などの設定を保存する */
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');

function readSettings() {
  try {
    const data = JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
    return (data && typeof data === 'object') ? data : {};
  } catch {
    return {};
  }
}

ipcMain.handle('settings:get', () => readSettings());

ipcMain.handle('settings:set', (_e, patch) => {
  const next = { ...readSettings(), ...(patch || {}) };
  fs.writeFileSync(settingsFile(), JSON.stringify(next), 'utf8');
  return next;
});

ipcMain.handle('clip:read', () => clipboard.readText().trim());

// 外部ブラウザで開く。任意の URL を渡されないよう http/https に限定する。
ipcMain.handle('shell:open-external', (_e, url) => {
  try {
    const u = new URL(url);
    if (u.protocol === 'http:' || u.protocol === 'https:') return shell.openExternal(url);
  } catch { /* 不正な URL は無視 */ }
});

/* ================= 依存ツール (yt-dlp / FFmpeg) ================= */

// winget でのインストール先。インストール直後は起動中プロセスの PATH に
// 反映されないため、既定の配置先を直接見に行く。
function toolDirs() {
  const home = os.homedir();
  return [
    // 開発時 / 将来同梱した場合に備えて
    app.isPackaged ? path.join(process.resourcesPath, 'bin') : path.join(__dirname, 'bin'),
    path.join(home, 'AppData', 'Local', 'Microsoft', 'WinGet', 'Links'),
    path.join(home, 'AppData', 'Local', 'Microsoft', 'WindowsApps'),
    'C:\\ProgramData\\chocolatey\\bin',
    'C:\\ffmpeg\\bin'
  ];
}

const runsOk = (bin, arg) => {
  try {
    return spawnSync(bin, [arg], { windowsHide: true, timeout: 15000 }).status === 0;
  } catch {
    return false;
  }
};

// 既定の配置先 → PATH の順に探す。見つからなければ null。
function findTool(exe, versionArg) {
  for (const dir of toolDirs()) {
    const p = path.join(dir, exe);
    if (fs.existsSync(p) && runsOk(p, versionArg)) return p;
  }
  const bare = exe.replace(/\.exe$/i, '');
  return runsOk(bare, versionArg) ? bare : null;   // PATH 経由
}

// winget は Packages 配下にバージョン付きで入ることがあるので、そこも走査する
function findInWingetPackages(exe) {
  const root = path.join(os.homedir(), 'AppData', 'Local', 'Microsoft', 'WinGet', 'Packages');
  if (!fs.existsSync(root)) return null;
  const stack = [root];
  let depth = 0;
  while (stack.length && depth++ < 5000) {
    const dir = stack.pop();
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) stack.push(full);
      else if (e.name.toLowerCase() === exe.toLowerCase()) return full;
    }
  }
  return null;
}

let toolCache = null;

function detectTools({ refresh = false } = {}) {
  if (toolCache && !refresh) return toolCache;
  const ytDlp = findTool('yt-dlp.exe', '--version')
    || (() => { const p = findInWingetPackages('yt-dlp.exe'); return p && runsOk(p, '--version') ? p : null; })();
  const ffmpeg = findTool('ffmpeg.exe', '-version')
    || (() => { const p = findInWingetPackages('ffmpeg.exe'); return p && runsOk(p, '-version') ? p : null; })();
  toolCache = { ytDlp, ffmpeg };
  return toolCache;
}

const wingetPath = () => (runsOk('winget', '--version') ? 'winget' : null);

ipcMain.handle('deps:check', (_e, refresh) => {
  const t = detectTools({ refresh: !!refresh });
  return {
    ytDlp: !!t.ytDlp,
    ffmpeg: !!t.ffmpeg,
    ready: !!t.ytDlp && !!t.ffmpeg,
    winget: !!wingetPath()
  };
});

// winget で不足分だけを導入する
ipcMain.handle('deps:install', () => new Promise(resolve => {
  if (!wingetPath()) {
    return resolve({ ok: false, error: 'winget (アプリ インストーラー) が見つかりません。手動でインストールしてください。' });
  }

  const t = detectTools({ refresh: true });
  const jobs = [];
  if (!t.ytDlp)  jobs.push({ label: 'yt-dlp', id: 'yt-dlp.yt-dlp' });
  if (!t.ffmpeg) jobs.push({ label: 'FFmpeg', id: 'Gyan.FFmpeg' });
  if (!jobs.length) return resolve({ ok: true, already: true });

  const send = (ch, payload) => win && !win.isDestroyed() && win.webContents.send(ch, payload);

  const runNext = i => {
    if (i >= jobs.length) {
      const after = detectTools({ refresh: true });
      if (after.ytDlp && after.ffmpeg) return resolve({ ok: true });
      const missing = [!after.ytDlp && 'yt-dlp', !after.ffmpeg && 'FFmpeg'].filter(Boolean).join(' / ');
      return resolve({ ok: false, error: `${missing} を導入できませんでした。アプリを再起動しても直らない場合は手動でインストールしてください。` });
    }

    const job = jobs[i];
    send('deps:progress', { stage: `${job.label} をインストール中…`, index: i, total: jobs.length });

    const args = [
      'install', '--id', job.id, '--exact',
      '--source', 'winget',
      '--accept-package-agreements', '--accept-source-agreements',
      '--disable-interactivity'
    ];

    const child = spawn('winget', args, { windowsHide: true });
    let tail = '';
    const grab = s => { s.setEncoding('utf8'); s.on('data', d => { tail = (tail + d).slice(-2000); }); };
    grab(child.stdout);
    grab(child.stderr);

    child.on('error', err => resolve({ ok: false, error: `winget の起動に失敗しました: ${err.message}` }));
    child.on('close', () => runNext(i + 1));   // 個別の失敗は最後の再検出でまとめて判定する
  };

  runNext(0);
}));

/* ================= yt-dlp ダウンロード ================= */

const PRINT_TAG = '@@AEROTRACK@@';

// Windows のファイル名に使えない文字を落とす。全部落ちて空になったら null を返す。
function safeStem(s) {
  const cleaned = (s || '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 120)
    .trim();
  // 空、あるいは置換後のアンダースコアしか残らなかった場合は名前として使わない
  return /[^_]/.test(cleaned) ? cleaned : null;
}

// '..webm.mp3' や '.mp3' のように実体のない名前になっていたら title / id で付け直す
function repairName(file, id, title) {
  const base = path.basename(file);
  const m = base.match(AUDIO_EXT);
  const ext = m ? m[0] : path.extname(base) || '.mp3';
  const stem = base.slice(0, base.length - ext.length);

  if (stem && !stem.startsWith('.')) return file;   // 名前は正常

  const wanted = safeStem(title) || safeStem(id) || 'track';
  let dest = path.join(path.dirname(file), wanted + ext);
  for (let n = 2; fs.existsSync(dest) && dest !== file; n++) {
    dest = path.join(path.dirname(file), `${wanted} (${n})${ext}`);
  }
  try {
    fs.renameSync(file, dest);
    return dest;
  } catch {
    return file;   // リネームできなくても再生自体は可能なので元のまま使う
  }
}

ipcMain.handle('dl:start', (_e, url) => new Promise(resolve => {
  // 引数は配列で渡す (シェルを介さないのでコマンド注入の余地は無い) が、URL 自体も検証しておく
  let parsed;
  try { parsed = new URL(url); } catch { return resolve({ ok: false, error: 'URL の形式が正しくありません。' }); }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return resolve({ ok: false, error: 'http / https の URL のみ対応しています。' });
  }

  const tools = detectTools();
  if (!tools.ytDlp || !tools.ffmpeg) {
    // レンダラ側でセットアップ案内を出させる
    const missing = [!tools.ytDlp && 'yt-dlp', !tools.ffmpeg && 'FFmpeg'].filter(Boolean);
    return resolve({ ok: false, needSetup: true, missing, error: `${missing.join(' と ')} が必要です。` });
  }
  const ytDlpPath = tools.ytDlp;

  const dir = libraryDir();
  // 保存先パスに加えて id / title も受け取る。タイトルが Windows の使用不可文字だけで
  // 構成されていると空にサニタイズされ、'..webm.mp3' のような壊れた名前になるため、
  // その場合にリネームで救えるようにしておく。
  const args = [
    '-t', 'mp3',
    '--no-playlist',
    '--newline', '--progress',
    '--no-simulate', '--print', `after_move:${PRINT_TAG}\t%(id)s\t%(title)s\t%(filepath)s`,
    '-P', dir,
    '-o', '%(title)s.%(ext)s'
  ];

  // PATH 外で見つけた場合は場所を明示する。PATH 解決なら yt-dlp に任せる
  // (findTool は PATH 経由のとき 'ffmpeg' のような裸の名前を返すため)
  if (path.isAbsolute(tools.ffmpeg)) {
    args.push('--ffmpeg-location', path.dirname(tools.ffmpeg));
  }

  args.push(url);

  // Windows の Python はパイプ出力をロケール (cp932 等) でエンコードするため、
  // 全角記号を含むファイル名が文字化けして存在チェックに失敗する。UTF-8 を強制する。
  const startedAt = Date.now();
  const child = spawn(ytDlpPath, args, {
    windowsHide: true,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' }
  });
  const send = (ch, payload) => win && !win.isDestroyed() && win.webContents.send(ch, payload);

  let outFile = '';
  let meta = { id: '', title: '' };
  let lastError = '';

  const onLine = line => {
    line = line.trim();
    if (!line) return;
    const pct = line.match(/^\[download\]\s+([\d.]+)%/);
    if (pct) return send('dl:progress', { percent: parseFloat(pct[1]), stage: 'ダウンロード中' });
    if (/^\[ExtractAudio\]/.test(line)) return send('dl:progress', { percent: 100, stage: 'MP3 に変換中' });
    if (line.startsWith(PRINT_TAG + '\t')) {
      const [, id, title, filepath] = line.split('\t');
      meta = { id, title };
      if (filepath) outFile = filepath;
      return;
    }
    // タグ付き出力が読めなかった場合の保険 (パスだけの行)
    if (path.isAbsolute(line) && AUDIO_EXT.test(line)) outFile = line;
  };

  // --print は --quiet を含意するため、進捗が stderr 側に出ることがある。両方を解析する。
  const pump = (stream, isErr) => {
    let buf = '';
    stream.setEncoding('utf8');
    stream.on('data', chunk => {
      if (isErr) lastError += chunk;
      buf += chunk;
      const lines = buf.split(/\r?\n|\r/);
      buf = lines.pop();
      lines.forEach(onLine);
    });
    stream.on('end', () => onLine(buf));
  };

  pump(child.stdout, false);
  pump(child.stderr, true);

  child.on('error', err => resolve({ ok: false, error: err.message }));

  // --print の出力が読めなかった場合の保険として、実行中に増えた音声ファイルを拾う
  const newestSince = since => {
    let best = null;
    for (const f of fs.readdirSync(dir)) {
      if (!AUDIO_EXT.test(f)) continue;
      const full = path.join(dir, f);
      const mtime = fs.statSync(full).mtimeMs;
      if (mtime >= since && (!best || mtime > best.mtime)) best = { full, mtime };
    }
    return best && best.full;
  };

  child.on('close', code => {
    if (code === 0) {
      const file = (outFile && fs.existsSync(outFile)) ? outFile : newestSince(startedAt - 2000);
      if (file) return resolve({ ok: true, track: trackOf(repairName(file, meta.id, meta.title)) });
    }
    const lines = lastError.split(/\r?\n|\r/).map(l => l.trim()).filter(Boolean);
    const msg = lines.filter(l => /^ERROR:/.test(l)).pop()
      || (code === 0
        ? 'ダウンロードは完了しましたが、保存されたファイルを特定できませんでした。'
        : `yt-dlp が終了コード ${code} で終了しました。`);
    resolve({ ok: false, error: msg });
  });
}));

ipcMain.on('win:minimize', () => win && win.minimize());
ipcMain.on('win:toggle-maximize', () => {
  if (!win) return;
  // F11 などでフルスクリーンに入っている場合は、まずそこから戻す
  if (win.isFullScreen()) return win.setFullScreen(false);
  win.isMaximized() ? win.unmaximize() : win.maximize();
});
ipcMain.on('win:close', () => win && win.close());

app.whenReady().then(createWindow);

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
