// ================= PENGATURAN (sesuaikan dengan robot) =================
const LOGIN = { user: 'Admin', pass:'kelompok14ujikom' };
const CMD = { F: 'F', B: 'B', L: 'L', R: 'R', STOP: 'S', GRIP: 'G', RELEASE: 'O' };
const REPEAT_MS = 200;   // perintah gerak dikirim ulang selama tombol ditahan
const PROFILES = [
  // ESP32 BLE (Nordic UART)
  { service: '6e400001-b5a3-f393-e0a9-e50e24dcca9e', char: '6e400002-b5a3-f393-e0a9-e50e24dcca9e' },
  // HM-10 / AT-09
  { service: '0000ffe0-0000-1000-8000-00805f9b34fb', char: '0000ffe1-0000-1000-8000-00805f9b34fb' }
];
// ======================================================================

// ================= FIREBASE (Realtime Database) ========================
// Ganti dengan konfigurasi dari Firebase Console > Project settings > Your apps
const firebaseConfig = {
  apiKey: 'ISI_API_KEY',
  authDomain: 'ISI_PROJECT_ID.firebaseapp.com',
  databaseURL: 'ISI_DATABASE_URL',
  projectId: 'ISI_PROJECT_ID',
  appId: 'ISI_APP_ID'
};
const FIREBASE_SDK = 'https://www.gstatic.com/firebasejs/12.15.0';
let fb = null, lastLogged = null;

async function initFirebase() {
  if (firebaseConfig.apiKey.startsWith('ISI_')) return console.warn('Firebase belum dikonfigurasi');
  try {
    const { initializeApp } = await import(`${FIREBASE_SDK}/firebase-app.js`);
    const sdk = await import(`${FIREBASE_SDK}/firebase-database.js`);
    fb = { ...sdk, db: sdk.getDatabase(initializeApp(firebaseConfig)) };
    saveStatus();
  } catch (err) { firebaseError(err); }
}

// Error Firebase tidak boleh mengganggu kontrol robot
function firebaseError(err) {
  console.error('Firebase:', err);
  say('Firebase bermasalah, robot tetap bisa dikendalikan');
}

// Simpan status koneksi robot ke transporter/status
function saveStatus() {
  if (!fb) return;
  try {
    const statusRef = fb.ref(fb.db, 'transporter/status');
    const connected = tx !== null && stage.dataset.state === 'on';
    fb.set(statusRef, { connected, device: connected ? device.name || 'Tanpa nama' : '-', updatedAt: fb.serverTimestamp() }).catch(firebaseError);
    // Jika halaman ditutup / internet putus, Firebase menandai robot tidak terhubung
    if (connected) fb.onDisconnect(statusRef).update({ connected: false }).catch(firebaseError);
  } catch (err) { firebaseError(err); }
}

// Simpan riwayat perintah ke transporter/log
function logCommand(cmd) {
  const repeated = MOVES.includes(cmd) && cmd === lastLogged; // abaikan kiriman ulang 200 ms
  lastLogged = cmd;
  if (!fb || repeated) return;
  try {
    fb.push(fb.ref(fb.db, 'transporter/log'), { command: cmd, time: fb.serverTimestamp() }).catch(firebaseError);
  } catch (err) { firebaseError(err); }
}
// ======================================================================

const $ = (id) => document.getElementById(id);
const stage = document.querySelector('.stage');
const MOVES = [CMD.F, CMD.B, CMD.L, CMD.R, CMD.STOP];
let device = null, tx = null, queue = [], sending = false, timer = null, current = null;

function fit() {
  document.documentElement.style.setProperty('--s', Math.min(innerWidth / 1210, innerHeight / 660));
}
addEventListener('resize', fit); fit();

const say = (text = '') => $('msg').textContent = text;

function show(state) {
  stage.dataset.state = state;
  const on = state === 'on';
  $('dot').style.background = on ? '#7cff00' : '#f00';
  $('statusText').textContent = on ? 'Connected' : 'Disconnected';
  $('grip').disabled = $('release').disabled = !on;
  $('grip').classList.toggle('off', !on);
  saveStatus();
}

// ---------- Login ----------
$('toggle').onclick = () => $('password').type = $('password').type === 'password' ? 'text' : 'password';
// Pakai klik (Enter juga memicu klik) agar tetap jalan di preview yang memblokir submit form
document.querySelector('.submit').onclick = (e) => {
  e.preventDefault();
  const user = $('username').value.trim(), pass = $('password').value.trim();
  if (!user || !pass) return say('Isi username dan password dulu');
  if (user.toLowerCase() !== LOGIN.user.toLowerCase() || pass !== LOGIN.pass) return say('Username atau password salah (perhatikan huruf besar/kecil)');
  say(); show('off');
};

// ---------- Bluetooth ----------
$('connect').onclick = async () => {
  if (!navigator.bluetooth) return say('Browser ini tidak mendukung Web Bluetooth. Gunakan Chrome / Edge (HTTPS atau localhost).');
  $('connect').disabled = true;
  $('connectText').textContent = 'Menghubungkan...';
  say();
  try {
    device = await navigator.bluetooth.requestDevice({ acceptAllDevices: true, optionalServices: PROFILES.map(p => p.service) });
    device.addEventListener('gattserverdisconnected', onDisconnect);
    const server = await device.gatt.connect();
    tx = null;
    for (const p of PROFILES) {
      try {
        tx = await (await server.getPrimaryService(p.service)).getCharacteristic(p.char);
        break;
      } catch (_) { /* coba profil berikutnya */ }
    }
    if (!tx) throw new Error('Service UART tidak ditemukan pada perangkat ini');
    show('on');
    send(CMD.STOP);
  } catch (err) {
    if (device && device.gatt.connected) device.gatt.disconnect();
    say(err.name === 'NotFoundError' ? 'Tidak ada perangkat yang dipilih' : 'Gagal terhubung: ' + err.message);
  }
  $('connect').disabled = false;
  $('connectText').textContent = 'Connect to Bluetooth';
};

function onDisconnect() {
  clearInterval(timer); current = null; tx = null; queue = [];
  resetControls();
  if (stage.dataset.state === 'on') { show('off'); say('Koneksi Bluetooth terputus'); }
}

// Antrian kirim: BLE hanya bisa mengirim satu data pada satu waktu
function send(cmd) {
  if (!tx) return;
  logCommand(cmd);
  if (MOVES.includes(cmd)) queue = queue.filter(c => !MOVES.includes(c)); // buang gerak lama
  cmd === CMD.STOP ? queue.unshift(cmd) : queue.push(cmd);                // STOP didahulukan
  pump();
}
async function pump() {
  if (sending) return;
  sending = true;
  while (tx && queue.length) {
    const data = new TextEncoder().encode(queue.shift());
    try {
      if (tx.properties.writeWithoutResponse) await tx.writeValueWithoutResponse(data);
      else await tx.writeValueWithResponse(data);
    } catch (err) { say('Gagal mengirim: ' + err.message); }
  }
  sending = false;
}

// ---------- Gerak ----------
function move(cmd) {
  if (!tx || cmd === current) return;
  clearInterval(timer); current = cmd; send(cmd);
  timer = setInterval(() => send(cmd), REPEAT_MS);
}
function stop() {
  clearInterval(timer); current = null; send(CMD.STOP);
}
function resetControls() {
  document.querySelectorAll('.active').forEach(el => el.classList.remove('active'));
  $('joystick').style.translate = '';
  owner = null;
  held = [];
}

// Hanya satu kontrol gerak aktif pada satu waktu
let owner = null;
function hold(el, onMove) {
  el.addEventListener('pointerdown', (e) => {
    if (!tx || owner !== null) return;
    resetControls();
    owner = e.pointerId; el.setPointerCapture(e.pointerId); onMove(e, true);
  });
  el.addEventListener('pointermove', (e) => { if (owner === e.pointerId) onMove(e, false); });
  const end = (e) => { if (owner === e.pointerId) { resetControls(); stop(); } };
  ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(n => el.addEventListener(n, end));
}

document.querySelectorAll('.dpad').forEach(btn => hold(btn, (e, first) => {
  if (first) { btn.classList.add('active'); move(CMD[btn.dataset.move]); }
}));

let origin = { x: 0, y: 0 };
hold($('joystick'), (e, first) => {
  if (first) origin = { x: e.clientX, y: e.clientY };
  const scale = Number(document.documentElement.style.getPropertyValue('--s'));
  let x = (e.clientX - origin.x) / scale, y = (e.clientY - origin.y) / scale;
  const d = Math.hypot(x, y), max = 40;
  if (d > max) { x *= max / d; y *= max / d; }
  $('joystick').style.translate = `${x}px ${y}px`;
  if (d < 15) { if (current) stop(); return; }
  move(Math.abs(x) > Math.abs(y) ? (x > 0 ? CMD.R : CMD.L) : (y > 0 ? CMD.B : CMD.F));
});

// ---------- Capit, STOP, Logout ----------
$('grip').onclick = () => send(CMD.GRIP);
$('release').onclick = () => send(CMD.RELEASE);
$('stop').addEventListener('pointerdown', () => { resetControls(); queue = []; stop(); });
$('stop').onclick = () => { resetControls(); stop(); };

$('logout').onclick = async () => {
  resetControls(); queue = []; stop();
  for (let i = 0; i < 20 && sending; i++) await new Promise(r => setTimeout(r, 50));
  show('login'); say(); $('password').value = '';
  if (device && device.gatt.connected) device.gatt.disconnect();
};

// ---------- Keyboard laptop ----------
const KEYS = { KeyW: 'F', ArrowUp: 'F', KeyS: 'B', ArrowDown: 'B', KeyA: 'L', ArrowLeft: 'L', KeyD: 'R', ArrowRight: 'R' };
let held = [];   // tombol arah yang sedang ditahan, yang terakhir ditekan menang

function driveKeys() {
  const dir = KEYS[held[held.length - 1]];
  document.querySelectorAll('.dpad').forEach(b => b.classList.toggle('active', b.dataset.move === dir));
  dir ? move(CMD[dir]) : stop();
}

addEventListener('keydown', (e) => {
  if (stage.dataset.state !== 'on' || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.code === 'Space') {                       // STOP darurat
    e.preventDefault(); held = []; resetControls(); queue = []; stop();
  } else if (KEYS[e.code]) {
    e.preventDefault();
    if (e.repeat || owner !== null || held.includes(e.code)) return;
    held.push(e.code); driveKeys();
  } else if (!e.repeat && e.code === 'KeyG') $('grip').click();
  else if (!e.repeat && e.code === 'KeyR') $('release').click();
});

addEventListener('keyup', (e) => {
  if (e.code === 'Space' && stage.dataset.state === 'on') e.preventDefault();
  if (!held.includes(e.code)) return;
  held = held.filter(k => k !== e.code); driveKeys();
});

// Pengaman: berhenti jika aplikasi diminimize / pindah jendela
const safety = () => { if (current) { resetControls(); stop(); } };
addEventListener('blur', safety);
document.addEventListener('visibilitychange', () => { if (document.hidden) safety(); });
addEventListener('contextmenu', (e) => e.preventDefault());

show('login');
initFirebase();
