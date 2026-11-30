const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFile } = require('child_process');
const embedded = require('./embedded.js');

let sess = null; // { kind: 'ps3' | 'raw' | 'xbox', file, dir, pfd }

function findPfd() {
  const cands = [
    path.join(process.resourcesPath || '', 'pfdtool'),
    process.env.PORTABLE_EXECUTABLE_DIR && path.join(process.env.PORTABLE_EXECUTABLE_DIR, 'pfdtool'),
    path.join(path.dirname(process.execPath), 'pfdtool'),
    path.join(__dirname, 'vendor', 'pfdtool'),
    path.join(__dirname, 'pfdtool')
  ].filter(Boolean);
  for (const d of cands) {
    if (['pfdtool.exe', 'games.conf', 'global.conf'].every(f => fs.existsSync(path.join(d, f)))) return d;
  }
  return null;
}

// Use a pfdtool folder if one exists, otherwise unpack the embedded copy.
function getPfd() {
  const found = findPfd();
  if (found) return found;
  const dir = path.join(app.getPath('userData'), 'pfdtool');
  fs.mkdirSync(dir, { recursive: true });
  const files = { 'pfdtool.exe': embedded.exe, 'games.conf': embedded.games, 'global.conf': embedded.global };
  for (const [name, b64] of Object.entries(files)) {
    const buf = Buffer.from(b64, 'base64'), p = path.join(dir, name);
    if (!fs.existsSync(p) || fs.statSync(p).size !== buf.length) fs.writeFileSync(p, buf);
  }
  return dir;
}

function run(pfd, args) {
  return new Promise(resolve => {
    execFile(path.join(pfd, 'pfdtool.exe'), args,
      { cwd: pfd, windowsHide: true, timeout: 180000 },
      (err, stdout, stderr) => resolve({ err, out: (stdout || '') + (stderr || '') + (err ? '\n' + err.message : '') }));
  });
}

// Game code (e.g. BLUS30190) from PARAM.SFO, else from the folder name.
function gameId(dir) {
  try {
    const s = fs.readFileSync(path.join(dir, 'PARAM.SFO')).toString('latin1');
    const m = s.match(/(?:BL|BC|NP)[A-Z]{2}\d{5}/);
    if (m) return m[0];
  } catch (_) {}
  const m2 = path.basename(dir).match(/^[A-Z]{4}\d{5}/);
  return m2 ? m2[0] : 'BLUS30190';
}
const fails = t => (t.match(/FAIL/g) || []).length;

function copyDir(a, b) {
  fs.mkdirSync(b, { recursive: true });
  for (const f of fs.readdirSync(a)) {
    const s = path.join(a, f);
    if (fs.statSync(s).isFile()) fs.copyFileSync(s, path.join(b, f));
  }
}

// Encrypted data looks random (entropy ~8); a decrypted save is far lower.
function entropy(b) {
  const n = Math.min(b.length, 65536);
  if (n < 1024) return 8;
  const c = new Uint32Array(256);
  for (let i = 0; i < n; i++) c[b[i]]++;
  let h = 0;
  for (let i = 0; i < 256; i++) if (c[i]) { const p = c[i] / n; h -= p * Math.log2(p); }
  return h;
}
const isPlain = b => entropy(b) < 7.0;
const magic = b => b.length > 4 ? b.slice(0, 4).toString('latin1') : '';

// Copy a save folder to a temp folder that keeps the SAME folder name, then decrypt it there.
async function workCopy(dir, pfd, name) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'mcla-'));
  const sub = path.join(parent, path.basename(dir));
  copyDir(dir, sub);
  const r = await run(pfd, ['-g', gameId(dir), '-d', sub, name]);
  return { parent, sub, log: r.out };
}

ipcMain.handle('save:open', async (e) => {
  const send = (pct, label) => e.sender.send('save:progress', { pct, label });
  const r = await dialog.showOpenDialog({
    title: 'Open your MCLA save (RAGE.SAV)',
    properties: ['openFile'],
    filters: [{ name: 'MCLA save', extensions: ['SAV', 'sav', 'RAV', 'rav'] }, { name: 'All files', extensions: ['*'] }]
  });
  if (r.canceled || !r.filePaths.length) return null;
  const file = r.filePaths[0], dir = path.dirname(file);
  send(5, 'Reading file');
  const bytes = fs.readFileSync(file);
  if (['CON ', 'LIVE', 'PIRS'].includes(magic(bytes))) {
    sess = { kind: 'xbox', file };
    send(100, 'Xbox package loaded');
    return { kind: 'xbox', bytes };
  }
  if (isPlain(bytes)) {
    sess = { kind: 'raw', file };
    send(100, 'Save loaded (it was not encrypted)');
    return { kind: 'raw', bytes };
  }
  // Encrypted PS3 save
  if (!fs.existsSync(path.join(dir, 'PARAM.PFD')) || !fs.existsSync(path.join(dir, 'PARAM.SFO')))
    return { error: 'This file looks encrypted, but PARAM.PFD and PARAM.SFO are not in the same folder. Keep the whole save folder together.' };
  const pfd = getPfd();
  send(15, 'Copying save to a work folder');
  send(30, 'Decrypting with pfdtool');
  const w = await workCopy(dir, pfd, path.basename(file));
  const wf = path.join(w.sub, path.basename(file));
  const dec = fs.existsSync(wf) ? fs.readFileSync(wf) : Buffer.alloc(0);
  if (!isPlain(dec)) {
    const info = '\nSize ' + dec.length + ', entropy before ' + entropy(bytes).toFixed(2) + ' after ' + entropy(dec).toFixed(2) + ', unchanged=' + (Buffer.compare(dec, bytes) === 0) + '\nFiles in work folder: ' + fs.readdirSync(w.sub).join(', ') + '\nGame code: ' + gameId(dir);
    return { error: 'Decrypt did not work. Details below.', log: (w.log || 'pfdtool printed nothing') + info };
  }
  sess = { kind: 'ps3', file, dir, pfd };
  send(100, 'Decrypted and loaded');
  return { kind: 'ps3', bytes: dec, log: w.log };
});

ipcMain.handle('save:write', async (e, data) => {
  const send = (pct, label) => e.sender.send('save:progress', { pct, label });
  if (!sess) return { error: 'Open a save first.' };
  const bytes = Buffer.from(data);
  const stamp = Date.now();
  try {
    if (sess.kind !== 'ps3') {
      send(30, 'Making a backup');
      fs.copyFileSync(sess.file, sess.file + '.BACKUP_' + stamp);
      send(70, 'Writing file');
      fs.writeFileSync(sess.file, bytes);
      send(100, 'Saved');
      return { ok: true, backup: sess.file + '.BACKUP_' + stamp, log: '' };
    }
    const { dir, pfd, file } = sess, name = path.basename(file);
    send(5, 'Making a backup of your save folder');
    const backup = dir + '_BACKUP_' + stamp;
    copyDir(dir, backup);
    send(15, 'Preparing a work copy and decrypting it');
    const gid = gameId(dir);
    const base = await run(pfd, ['-g', gid, '-c', dir]);
    const w = await workCopy(dir, pfd, name);
    send(40, 'Writing your edits');
    fs.writeFileSync(path.join(w.sub, name), bytes);
    send(50, 'Encrypting with pfdtool');
    const enc = await run(pfd, ['-g', gid, '-e', w.sub, name]);
    const encBytes = fs.readFileSync(path.join(w.sub, name));
    if (isPlain(encBytes)) return { error: 'Encrypt did not run. Your save folder was NOT changed. pfdtool said: ' + enc.out.slice(0, 400), log: enc.out };
    send(62, 'Verifying the signatures (pfdtool check)');
    const res = await run(pfd, ['-g', gid, '-c', w.sub]);
    if (fails(res.out) > fails(base.out))
      return { error: 'Signature check failed after encrypting. Your save folder was NOT changed.', log: 'BEFORE:\n' + base.out + '\nAFTER:\n' + res.out };
    send(72, 'Checking the encrypted result (decrypting a copy)');
    const chk = await workCopy(w.sub, pfd, name);
    const back = fs.readFileSync(path.join(chk.sub, name));
    const n = Math.min(back.length, bytes.length);
    if (n < 400000 || Buffer.compare(back.subarray(0, n), bytes.subarray(0, n)) !== 0)
      return { error: 'Check failed: the encrypted file did not decrypt back to your edits. Your save folder was NOT changed.', log: enc.out + '\n' + chk.log };
    send(90, 'Writing the encrypted save into your save folder');
    copyDir(w.sub, dir);
    send(100, 'Saved and encrypted');
    return { ok: true, backup, log: 'Game code: ' + gid + '\n' + enc.out + '\n' + res.out };
  } catch (err) {
    return { error: 'Save failed: ' + err.message };
  }
});


// ---- R35 mod installer: copies carchive_cache2.rpf into the game folder ----
function findGameRoot(start) {
  const has = d => { try { return fs.readdirSync(d).some(f => /^[xc]archive_.*\.rpf$/i.test(f)); } catch (_) { return false; } };
  const walk = (d, depth) => {
    if (has(d)) return d;
    if (depth === 0) return null;
    let subs = [];
    try { subs = fs.readdirSync(d, { withFileTypes: true }).filter(x => x.isDirectory()).map(x => x.name); } catch (_) {}
    subs.sort((a, b) => (/^(PS3_GAME|USRDIR)$/i.test(b) ? 1 : 0) - (/^(PS3_GAME|USRDIR)$/i.test(a) ? 1 : 0));
    for (const s of subs) { const r = walk(path.join(d, s), depth - 1); if (r) return r; }
    return null;
  };
  return walk(start, 4);
}
ipcMain.handle('mod:install', async (e) => {
  const send = (pct, label) => e.sender.send('mod:progress', { pct, label });
  const a = await dialog.showOpenDialog({ title: 'Pick the R35 mod file (carchive_cache2.rpf)', properties: ['openFile'], filters: [{ name: 'RPF', extensions: ['rpf'] }] });
  if (a.canceled || !a.filePaths.length) return null;
  const srcFile = a.filePaths[0];
  const b = await dialog.showOpenDialog({ title: 'Pick your MCLA game folder (the one with PS3_GAME or the xarchive .rpf files)', properties: ['openDirectory'] });
  if (b.canceled || !b.filePaths.length) return null;
  send(2, 'Looking for the game folder');
  const root = findGameRoot(b.filePaths[0]);
  if (!root) return { error: 'I could not find the game files in that folder (no carchive_*.rpf or xarchive_*.rpf files within 4 levels). Pick the game folder that contains PS3_GAME, or the USRDIR folder itself. If your game is an ISO, it must be extracted first.' };
  const dest = path.join(root, 'carchive_cache2.rpf');
  try {
    const size = fs.statSync(srcFile).size;
    let backup = null;
    if (fs.existsSync(dest)) { backup = dest + '.BACKUP_' + Date.now(); send(5, 'Backing up the existing carchive_cache2.rpf'); fs.renameSync(dest, backup); }
    await new Promise((resolve, reject) => {
      const rs = fs.createReadStream(srcFile), ws = fs.createWriteStream(dest);
      let n = 0;
      rs.on('data', c => { n += c.length; send(Math.min(95, 5 + Math.floor(n / size * 90)), 'Copying mod file: ' + Math.round(n / 1048576) + ' of ' + Math.round(size / 1048576) + ' MB'); });
      rs.on('error', reject); ws.on('error', reject); ws.on('finish', resolve);
      rs.pipe(ws);
    });
    send(97, 'Checking the copy');
    if (fs.statSync(dest).size !== size) return { error: 'The copy is the wrong size. Check free space on that drive and try again.' };
    send(100, 'Installed');
    return { ok: true, dest, backup };
  } catch (err) { return { error: 'Install failed: ' + err.message }; }
});

// Old graphics drivers can show a blank white window; software rendering avoids that.
app.disableHardwareAcceleration();

function createWindow() {
  const win = new BrowserWindow({
    width: 980, height: 900, autoHideMenuBar: true, title: 'MCLA ModTool 2', backgroundColor: '#f4f4f6',
    webPreferences: { contextIsolation: true, nodeIntegration: false, preload: path.join(__dirname, 'preload.js') }
  });
  const page = path.join(__dirname, 'index.html');
  win.webContents.on('did-fail-load', (_e, code, desc, url) =>
    dialog.showErrorBox('MCLA ModTool 2', 'Could not load the page: ' + desc + ' (' + code + ')\n' + url));
  win.webContents.on('render-process-gone', (_e, d) =>
    dialog.showErrorBox('MCLA ModTool 2', 'The window crashed: ' + d.reason + '. Close the tool and open it again.'));
  // Press F12 to open the developer console (useful for error photos).
  win.webContents.on('before-input-event', (_e, input) => {
    if (input.type === 'keyDown' && input.key === 'F12') win.webContents.toggleDevTools();
  });
  if (!fs.existsSync(page)) {
    dialog.showErrorBox('MCLA ModTool 2', 'index.html is missing from the app. Folder: ' + __dirname + '\nFiles: ' + fs.readdirSync(__dirname).join(', '));
    return;
  }
  win.loadFile(page);
}

process.on('uncaughtException', err => { try { dialog.showErrorBox('MCLA ModTool 2', 'Unexpected error: ' + err.message); } catch (_) {} });

app.whenReady().then(createWindow);
app.on('window-all-closed', () => app.quit());
