/**
 * FN PO โมเดิร์นเทรด (แจ้งเตือนกำหนดส่ง PO ลูกค้าโมเดิร์นเทรด) — Google Apps Script backend
 * ------------------------------------------------------------------
 * ฐานข้อมูล: Google Sheet ที่ผูกกับสคริปต์นี้ (หรือ Script Property SHEET_ID)
 * ไฟล์ PO / รูปถ่าย: Google Drive โฟลเดอร์ "PO Reminder Files"
 * แจ้งเตือน: time-driven trigger ทุก 15 นาที (reminderJob) ส่ง Email ด้วย MailApp
 * สำรองข้อมูล: ทุกคืน (dailyBackup) คัดลอกทั้งไฟล์ไปโฟลเดอร์ "PO Reminder Backups"
 *
 * ติดตั้งครั้งแรก: รันฟังก์ชัน setup() ใน editor 1 ครั้ง (อนุญาตสิทธิ์) แล้ว Deploy เป็น Web app
 *   Execute as: Me · Who has access: Anyone
 * หน้าเว็บเรียกทุกคำสั่งผ่าน POST (Content-Type text/plain) {action, token, ...}
 */

const APP_NAME = 'FN PO โมเดิร์นเทรด';
const TZ = 'Asia/Bangkok';
const FILES_FOLDER = 'PO Reminder Files';
const BACKUP_FOLDER = 'PO Reminder Backups';
const SESSION_DAYS = 180;          // จำการเข้าสู่ระบบไว้ 180 วัน (ไม่ต้องเข้าใหม่บ่อย)
const MAX_AUTO_ATTEMPTS = 3;
const CATCHUP_DAYS = 1;            // ถ้าพลาดรอบแจ้งเตือน ส่งย้อนหลังได้ไม่เกินกี่วัน
const SENDING_STALE_MIN = 10;      // สถานะ "กำลังส่ง" ค้างเกินกี่นาทีถือว่าล้มเหลว
const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;
const ALLOWED_DOMAIN = 'foodlenoodle.com'; // เข้าด้วย Google ได้เฉพาะบัญชีโดเมนนี้ (แก้ได้ในตั้งค่า)
const GOOGLE_CLIENT_ID = '95441549750-fkpkblngspbq4tdpsbbj5jtidsnlsuga.apps.googleusercontent.com';               // OAuth Client ID (ตั้งในหน้า ตั้งค่า ได้ด้วย)

const STATUSES = ['new', 'shipped', 'delayed', 'cancelled'];
const STATUS_TH = { new: 'New PO', shipped: 'จัดส่งแล้ว', delayed: 'ล่าช้า', cancelled: 'ยกเลิก' };
const QC_PRODUCTS_SHEET_ID = '1I-YOecZH3ta4vUnclPpoubh7ywMQ8XIT1XXxxGQSWiU'; // ชีตสินค้าของระบบ QC เช็คสินค้าก่อนจัดส่ง (ชีต Products)
const CLOSED = { shipped: 1, cancelled: 1 };

// ---------- ตาราง: [key, หัวคอลัมน์ในชีต] ----------
const T = {
  Users: [['id','รหัส'],['username','ชื่อผู้ใช้'],['name','ชื่อ'],['email','Email'],['role','สิทธิ์'],['salt','salt'],['hash','hash'],
    ['active','ใช้งาน'],['createdAt','สร้างเมื่อ'],['lastLogin','เข้าใช้ล่าสุด']],
  Sessions: [['tokenHash','tokenHash'],['userId','userId'],['expires','หมดอายุ'],['createdAt','สร้างเมื่อ']],
  Customers: [['id','รหัส'],['name','ชื่อลูกค้า'],['emails','Email แจ้งเตือนเริ่มต้น'],['active','ใช้งาน']],
  People: [['id','รหัส'],['name','ชื่อผู้รับผิดชอบ'],['email','Email'],['active','ใช้งาน']],
  POs: [['id','รหัส'],['customerId','รหัสลูกค้า'],['customer','ลูกค้า'],['poNumber','เลขที่ PO'],['poDate','วันที่ PO'],
    ['deliveryDate','กำหนดส่ง'],['deliveryTime','เวลาส่ง'],['itemsText','สินค้า'],['items','items_json'],
    ['responsibleId','รหัสผู้รับผิดชอบ'],['responsible','ผู้รับผิดชอบ'],['recipients','Email ผู้รับแจ้งเตือน'],
    ['status','สถานะ'],['remark','หมายเหตุ'],['createdBy','สร้างโดย'],['createdAt','สร้างเมื่อ'],['updatedBy','แก้ไขโดย'],
    ['updatedAt','แก้ไขเมื่อ'],['shippedAt','จัดส่งเมื่อ'],['deleted','ลบแล้ว'],['version','version'],['bookedDate','วันนัดส่งจริง (book)']],
  Files: [['id','รหัส'],['poId','รหัส PO'],['kind','ประเภท'],['name','ชื่อไฟล์'],['mime','mime'],['size','ขนาด'],
    ['driveId','Drive ID'],['url','ลิงก์ Drive'],['caption','คำอธิบาย'],['uploadedBy','อัปโหลดโดย'],['uploadedAt','อัปโหลดเมื่อ'],['deleted','ลบแล้ว']],
  Reminders: [['key','reminderKey'],['poId','รหัส PO'],['poNumber','เลขที่ PO'],['offset','ล่วงหน้า(วัน)'],['dueDate','วันแจ้ง'],
    ['deliveryDate','กำหนดส่ง'],['status','สถานะ'],['attempts','จำนวนครั้ง'],['lastError','error ล่าสุด'],['sentAt','ส่งเมื่อ'],['updatedAt','อัปเดต']],
  Logs: [['id','รหัส'],['at','เวลา'],['poId','รหัส PO'],['poNumber','เลขที่ PO'],['customer','ลูกค้า'],['reminderKey','reminderKey'],
    ['type','ประเภท'],['channel','ช่องทาง'],['recipients','ผู้รับ'],['result','ผล'],['error','Error'],['attempt','ครั้งที่'],['trigger','สั่งโดย']],
  History: [['at','เวลา'],['poId','รหัส PO'],['poNumber','เลขที่ PO'],['user','ผู้ใช้'],['action','การกระทำ'],['field','ช่อง'],['oldValue','ค่าเดิม'],['newValue','ค่าใหม่']],
  Settings: [['key','key'],['value','value'],['note','คำอธิบาย']]
};

const DEFAULT_SETTINGS = [
  ['reminderOffsets', '3,1,0', 'แจ้งเตือนล่วงหน้ากี่วัน (คั่นด้วย , ; 0 = วันกำหนดส่ง)'],
  ['sendHour', '8', 'ชั่วโมงที่เริ่มส่งแจ้งเตือน (0-23, เวลาไทย)'],
  ['senderName', 'FN PO โมเดิร์นเทรด', 'ชื่อผู้ส่ง Email'],
  ['replyTo', '', 'Email สำหรับตอบกลับ (เว้นว่างได้)'],
  ['ccAll', '', 'Email ที่ได้รับทุกการแจ้งเตือน (คั่นด้วย ,)'],
  ['appUrl', '', 'ลิงก์หน้าเว็บ (ใช้ในปุ่มเปิด PO ใน Email)'],
  ['notifyOnNew', 'true', 'ส่ง Email แจ้ง PO ใหม่ทันทีหลังบันทึก (true/false)'],
  ['dueSoonDays', '3', 'ถือว่า "ใกล้กำหนด" เมื่อเหลือไม่เกินกี่วัน'],
  ['backupKeep', '30', 'เก็บไฟล์สำรองย้อนหลังกี่ชุด'],
  ['googleClientId', '', 'OAuth Client ID สำหรับปุ่มเข้าสู่ระบบด้วย Google'],
  ['productSheetId', '', 'ID ชีตสินค้า (เว้นว่าง = ใช้ชีตของระบบ QC)'],
  ['allowedDomain', 'foodlenoodle.com', 'โดเมน Email ที่เข้าด้วย Google ได้'],
  ['lastJobAt', '', 'ระบบ: เวลาที่ตรวจ PO ครั้งล่าสุด'],
  ['lastJobResult', '', 'ระบบ: ผลการตรวจครั้งล่าสุด'],
  ['lastBackupAt', '', 'ระบบ: สำรองข้อมูลครั้งล่าสุด']
];
const DEFAULT_CUSTOMERS = ['Lemon Farm', 'Top Markets (DC)'];

// ======================================================================
// ติดตั้ง
// ======================================================================
function setup() {
  Object.keys(T).forEach(function (n) { sheet_(n); });
  const s = readSettingsRaw_();
  DEFAULT_SETTINGS.forEach(function (d) { if (!(d[0] in s)) append_('Settings', { key: d[0], value: d[1], note: d[2] }); });
  if (!table_('Customers').rows.length) DEFAULT_CUSTOMERS.forEach(function (n) { append_('Customers', { id: uid_('C'), name: n, emails: '', active: 'TRUE' }); });
  folder_(FILES_FOLDER); folder_(BACKUP_FOLDER);
  installTriggers();
  MailApp.getRemainingDailyQuota(); // ขอสิทธิ์ส่งเมล
  UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo?id_token=setup', { muteHttpExceptions: true }); // ขอสิทธิ์ตรวจ Google token (เข้าสู่ระบบด้วย Google)
  return 'setup ok';
}
function installTriggers() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    const f = t.getHandlerFunction();
    if (f === 'reminderJob' || f === 'dailyBackup') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('reminderJob').timeBased().everyMinutes(15).create();
  ScriptApp.newTrigger('dailyBackup').timeBased().atHour(2).everyDays(1).inTimezone(TZ).create();
  return triggerStatus_();
}
function triggerStatus_() {
  const r = { reminderJob: false, dailyBackup: false };
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() in r) r[t.getHandlerFunction()] = true; });
  return r;
}

// ======================================================================
// HTTP
// ======================================================================
function doGet() { return json_({ ok: true, app: 'po-reminder', time: new Date().toISOString() }); }

function doPost(e) {
  let body = {};
  try {
    body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    const a = body.action;
    // คำสั่งที่ไม่ต้อง login
    if (a === 'ping') { const st0 = settings_(); return json_({ ok: true, needsSetup: needsSetup_(), googleClientId: googleClientId_(st0), allowedDomain: allowedDomain_(st0), time: new Date().toISOString() }); }
    if (a === 'googleLogin') return json_(withLock_(function () { return googleLogin_(body.credential); }));
    if (a === 'login') return json_(withLock_(function () { return login_(body.username, body.password); }));
    if (a === 'createFirstAdmin') return json_(withLock_(function () { return createFirstAdmin_(body); }));

    const user = auth_(body.token);
    switch (a) {
      case 'logout': return json_(withLock_(function () { logout_(body.token); return {}; }));
      case 'bootstrap': return json_(bootstrap_(user));
      case 'getPO': return json_(getPODetail_(body.id));
      case 'savePO': need_(user, 'staff'); return json_(withLock_(function () { return { po: savePO_(body.po, user) }; }));
      case 'setBooked': need_(user, 'staff'); return json_(withLock_(function () { return { po: setBooked_(body.id, body.bookedDate, body.version, user) }; }));
      case 'setStatus': need_(user, 'staff'); return json_(withLock_(function () { return { po: setStatus_(body.id, body.status, body.version, body.note, user) }; }));
      case 'deletePO': need_(user, 'admin'); return json_(withLock_(function () { deletePO_(body.id, user); return {}; }));
      case 'deletePOs': need_(user, 'admin'); return json_(withLock_(function () { (body.ids || []).forEach(function (id) { deletePO_(id, user); }); return { count: (body.ids || []).length }; }));
      case 'products': return json_({ products: products_(body.refresh) });
      case 'uploadFile': need_(user, 'staff'); return json_(withLock_(function () { return { file: uploadFile_(body, user) }; }));
      case 'fileData': return json_(fileData_(body.id));
      case 'deleteFile': need_(user, 'staff'); return json_(withLock_(function () { deleteFile_(body.id, user); return {}; }));
      case 'logs': return json_({ logs: lastRows_('Logs', Number(body.limit) || 500) });
      case 'deleteLogs': need_(user, 'admin'); return json_(withLock_(function () { return { count: deleteLogs_(body.ids) }; }));
      case 'retryLog': need_(user, 'admin'); return json_(retryReminder_(body.reminderKey, user));
      case 'runJobNow': need_(user, 'admin'); return json_({ result: reminderJob('manual:' + user.username) });
      case 'sendTestEmail': need_(user, 'admin'); return json_(sendTestEmail_(body.to, user));
      case 'saveSettings': need_(user, 'admin'); return json_(withLock_(function () { saveSettings_(body.settings); return { settings: settings_() }; }));
      case 'saveCustomer': need_(user, 'admin'); return json_(withLock_(function () { return { item: saveRef_('Customers', body.item) }; }));
      case 'savePerson': need_(user, 'admin'); return json_(withLock_(function () { return { item: saveRef_('People', body.item) }; }));
      case 'deletePerson': need_(user, 'admin'); return json_(withLock_(function () { deleteRef_('People', body.id); return {}; }));
      case 'listUsers': need_(user, 'admin'); return json_({ users: listUsers_() });
      case 'saveUser': need_(user, 'admin'); return json_(withLock_(function () { return { user: saveUser_(body.user, user) }; }));
      case 'changePassword': return json_(withLock_(function () { changePassword_(user, body.oldPassword, body.newPassword); return {}; }));
      case 'systemStatus': need_(user, 'admin'); return json_(systemStatus_());
      case 'installTriggers': need_(user, 'admin'); return json_({ triggers: installTriggers() });
      case 'backupNow': need_(user, 'admin'); return json_({ backup: dailyBackup() });
      default: throw new Error('ไม่รู้จักคำสั่ง: ' + a);
    }
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message || err), code: err && err.code });
  }
}
function json_(o) {
  if (o.ok === undefined) o.ok = true;
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
function withLock_(fn) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw new Error('ระบบกำลังบันทึกข้อมูลอื่นอยู่ ลองใหม่อีกครั้ง');
  try { return fn(); } finally { SpreadsheetApp.flush(); lock.releaseLock(); }
}

// ======================================================================
// ผู้ใช้ / Login
// ======================================================================
const ROLE_RANK = { viewer: 1, staff: 2, admin: 3 };
function need_(user, role) { if ((ROLE_RANK[user.role] || 0) < ROLE_RANK[role]) throw new Error('สิทธิ์ของคุณทำรายการนี้ไม่ได้'); }
function needsSetup_() { return !table_('Users').rows.some(function (u) { return u.role === 'admin' && isTrue_(u.active); }); }

function hashPw_(salt, pw) {
  let h = salt + '|' + pw;
  for (let i = 0; i < 1000; i++) h = hex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, h, Utilities.Charset.UTF_8));
  return h;
}
function hex_(bytes) { return bytes.map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join(''); }
function sha_(s) { return hex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s, Utilities.Charset.UTF_8)); }
function checkPwPolicy_(pw) { if (String(pw || '').length < 8) throw new Error('รหัสผ่านต้องยาวอย่างน้อย 8 ตัวอักษร'); }

function createFirstAdmin_(b) {
  if (!needsSetup_()) throw new Error('มีผู้ดูแลระบบแล้ว กรุณาเข้าสู่ระบบ');
  checkPwPolicy_(b.password);
  const username = cleanUser_(b.username);
  const salt = Utilities.getUuid();
  append_('Users', { id: uid_('U'), username: username, name: String(b.name || username), email: String(b.email || ''),
    role: 'admin', salt: salt, hash: hashPw_(salt, b.password), active: 'TRUE', createdAt: nowIso_(), lastLogin: '' });
  return login_(username, b.password);
}
function cleanUser_(u) {
  u = String(u || '').trim().toLowerCase();
  if (!/^[a-z0-9._-]{2,32}$/.test(u)) throw new Error('ชื่อผู้ใช้ต้องเป็นอักษรอังกฤษ ตัวเลข หรือ . _ - ยาว 2-32 ตัว (ไม่มีเว้นวรรค/ภาษาไทย)');
  return u;
}
function login_(username, password) {
  username = String(username || '').trim().toLowerCase();
  const cache = CacheService.getScriptCache(), ck = 'fail_' + username;
  const fails = Number(cache.get(ck) || 0);
  if (fails >= 5) throw new Error('ใส่รหัสผิดหลายครั้ง ระบบล็อกบัญชีนี้ไว้ 10 นาที');
  const t = table_('Users');
  const u = t.rows.filter(function (r) { return (r.username === username || String(r.email).toLowerCase() === username) && isTrue_(r.active); })[0];
  if (u && !u.hash) { cache.put(ck, String(fails + 1), 600); throw new Error('บัญชีนี้ยังไม่ได้ตั้งรหัสผ่านสำรอง ให้เข้าด้วย Google ก่อน แล้วกดชื่อมุมขวาบน > ตั้งรหัสผ่าน หรือให้ผู้ดูแลตั้งให้'); }
  if (!u || hashPw_(u.salt, String(password || '')) !== u.hash) {
    cache.put(ck, String(fails + 1), 600);
    throw new Error('ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง');
  }
  cache.remove(ck);
  return createSession_(t, u);
}
function createSession_(t, u) {
  const token = Utilities.getUuid() + Utilities.getUuid();
  const exp = new Date(Date.now() + SESSION_DAYS * 864e5).toISOString();
  append_('Sessions', { tokenHash: sha_(token), userId: u.id, expires: exp, createdAt: nowIso_() });
  update_(t, u._row, { lastLogin: nowIso_() });
  pruneSessions_();
  return { token: token, user: publicUser_(u) };
}
function googleClientId_(st) { return String((st && st.googleClientId) || GOOGLE_CLIENT_ID || '').trim(); }
function allowedDomain_(st) { return String((st && st.allowedDomain) || ALLOWED_DOMAIN).trim().toLowerCase().replace(/^@/, ''); }
function ownerEmail_() { try { return String(Session.getEffectiveUser().getEmail() || '').toLowerCase(); } catch (e) { return ''; } }
/** เข้าสู่ระบบด้วย Google: ตรวจ ID token กับ Google แล้วรับเฉพาะ Email ในโดเมนที่อนุญาต */
function googleLogin_(credential) {
  const st = settings_();
  const clientId = googleClientId_(st);
  if (!clientId) throw new Error('ยังไม่ได้ตั้งค่า Google Client ID กรุณาใช้ชื่อผู้ใช้และรหัสผ่าน');
  if (!credential) throw new Error('ไม่ได้รับข้อมูลจาก Google ลองใหม่อีกครั้ง');
  const res = UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(credential), { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) throw new Error('ยืนยันบัญชี Google ไม่สำเร็จ ลองใหม่อีกครั้ง');
  const info = JSON.parse(res.getContentText());
  if (info.aud !== clientId) throw new Error('ข้อมูลเข้าสู่ระบบไม่ได้มาจากเว็บนี้');
  if (!/^(https:\/\/)?accounts\.google\.com$/.test(String(info.iss))) throw new Error('ผู้ออก token ไม่ถูกต้อง');
  if (String(info.email_verified) !== 'true') throw new Error('Email ของบัญชี Google นี้ยังไม่ได้ยืนยัน');
  if (Number(info.exp) * 1000 < Date.now()) throw new Error('ข้อมูลเข้าสู่ระบบหมดอายุ ลองใหม่อีกครั้ง');
  const email = String(info.email || '').toLowerCase();
  const domain = allowedDomain_(st);
  if (email.split('@')[1] !== domain) throw new Error('ใช้ได้เฉพาะบัญชี @' + domain + ' เท่านั้น');
  let t = table_('Users');
  let u = t.rows.filter(function (r) { return String(r.email).toLowerCase() === email; })[0];
  if (u && !isTrue_(u.active)) throw new Error('บัญชีนี้ถูกปิดการใช้งาน กรุณาติดต่อผู้ดูแลระบบ');
  if (!u) {
    const role = email === ownerEmail_() ? 'admin' : 'staff';
    append_('Users', { id: uid_('U'), username: uniqueUsername_(t, email), name: String(info.name || email.split('@')[0]), email: email,
      role: role, salt: '', hash: '', active: 'TRUE', createdAt: nowIso_(), lastLogin: '' });
    t = table_('Users');
    u = t.rows.filter(function (r) { return String(r.email).toLowerCase() === email; })[0];
  } else if (info.name && !u.name) update_(t, u._row, { name: String(info.name) });
  return createSession_(t, u);
}
function uniqueUsername_(t, email) {
  let base = String(email).split('@')[0].toLowerCase().replace(/[^a-z0-9._-]/g, '').slice(0, 28);
  if (base.length < 3) base = (base + 'user').slice(0, 28);
  let un = base, i = 2;
  while (t.rows.some(function (r) { return r.username === un; })) un = base + (i++);
  return un;
}
function auth_(token) {
  if (!token) { const e = new Error('กรุณาเข้าสู่ระบบ'); e.code = 'AUTH'; throw e; }
  const h = sha_(String(token));
  const cache = CacheService.getScriptCache();
  const cached = cache.get('s_' + h);
  if (cached) return JSON.parse(cached);
  const s = table_('Sessions').rows.filter(function (r) { return r.tokenHash === h; })[0];
  const u = s && new Date(s.expires) > new Date() && table_('Users').rows.filter(function (r) { return r.id === s.userId && isTrue_(r.active); })[0];
  if (!u) { const e2 = new Error('หมดเวลาการใช้งาน กรุณาเข้าสู่ระบบใหม่'); e2.code = 'AUTH'; throw e2; }
  const pu = publicUser_(u);
  cache.put('s_' + h, JSON.stringify(pu), 300);
  return pu;
}
function logout_(token) {
  const h = sha_(String(token || ''));
  CacheService.getScriptCache().remove('s_' + h);
  const t = table_('Sessions');
  for (let i = t.rows.length - 1; i >= 0; i--) if (t.rows[i].tokenHash === h) t.sh.deleteRow(t.rows[i]._row);
}
function pruneSessions_() {
  const t = table_('Sessions'), now = new Date();
  for (let i = t.rows.length - 1; i >= 0; i--) if (new Date(t.rows[i].expires) < now) t.sh.deleteRow(t.rows[i]._row);
}
function publicUser_(u) { return { id: u.id, username: u.username, name: u.name, email: u.email, role: u.role, active: isTrue_(u.active), lastLogin: u.lastLogin, hasPassword: !!u.hash }; }
function listUsers_() { return table_('Users').rows.map(publicUser_); }
function saveUser_(x, me) {
  const t = table_('Users');
  const role = ROLE_RANK[x.role] ? x.role : 'staff';
  if (x.id) {
    const u = t.rows.filter(function (r) { return r.id === x.id; })[0];
    if (!u) throw new Error('ไม่พบผู้ใช้');
    if (u.id === me.id && (role !== 'admin' || x.active === false)) throw new Error('ไม่สามารถลดสิทธิ์หรือปิดบัญชีของตัวเองได้');
    const patch = { name: String(x.name || u.name), email: String(x.email || ''), role: role, active: x.active === false ? 'FALSE' : 'TRUE' };
    if (x.password) { checkPwPolicy_(x.password); patch.salt = Utilities.getUuid(); patch.hash = hashPw_(patch.salt, x.password); }
    update_(t, u._row, patch);
    clearSessionsOf_(u.id, !!x.password || x.active === false);
    return publicUser_(Object.assign({}, u, patch));
  }
  const email = cleanEmails_(x.email)[0] || '';
  if (email && t.rows.some(function (r) { return String(r.email).toLowerCase() === email; })) throw new Error('Email นี้มีผู้ใช้อยู่แล้ว');
  const googleOk = email && email.split('@')[1] === allowedDomain_(settings_());
  const username = x.username ? cleanUser_(x.username) : (email ? uniqueUsername_(t, email) : cleanUser_(''));
  if (t.rows.some(function (r) { return r.username === username; })) throw new Error('ชื่อผู้ใช้นี้มีอยู่แล้ว');
  if (x.password || !googleOk) checkPwPolicy_(x.password);
  const salt = x.password ? Utilities.getUuid() : '';
  const nu = { id: uid_('U'), username: username, name: String(x.name || username), email: email, role: role,
    salt: salt, hash: x.password ? hashPw_(salt, x.password) : '', active: 'TRUE', createdAt: nowIso_(), lastLogin: '' };
  append_('Users', nu);
  return publicUser_(nu);
}
function clearSessionsOf_(userId, removeRows) {
  const t = table_('Sessions'), c = CacheService.getScriptCache();
  for (let i = t.rows.length - 1; i >= 0; i--) if (t.rows[i].userId === userId) {
    c.remove('s_' + t.rows[i].tokenHash);
    if (removeRows) t.sh.deleteRow(t.rows[i]._row);
  }
}
function changePassword_(me, oldPw, newPw) {
  const t = table_('Users');
  const u = t.rows.filter(function (r) { return r.id === me.id; })[0];
  if (!u || (u.hash && hashPw_(u.salt, String(oldPw || '')) !== u.hash)) throw new Error('รหัสผ่านเดิมไม่ถูกต้อง');
  checkPwPolicy_(newPw);
  const salt = Utilities.getUuid();
  update_(t, u._row, { salt: salt, hash: hashPw_(salt, newPw) });
}

// ======================================================================
// ข้อมูลหลัก
// ======================================================================
function bootstrap_(user) {
  const st = settings_();
  return {
    user: user,
    settings: st,
    statuses: STATUSES.map(function (s) { return { id: s, label: STATUS_TH[s] }; }),
    customers: table_('Customers').rows.map(refOut_),
    people: table_('People').rows.map(refOut_),
    pos: table_('POs').rows.filter(function (p) { return !isTrue_(p.deleted); }).map(poOut_),
    fileCounts: fileCounts_(),
    today: today_(),
    lastJobAt: st.lastJobAt, lastJobResult: st.lastJobResult
  };
}
function refOut_(r) { return { id: r.id, name: r.name, emails: r.emails || '', email: r.email || '', active: isTrue_(r.active) }; }
function poOut_(p) {
  return { id: p.id, customerId: p.customerId, customer: p.customer, poNumber: p.poNumber, poDate: p.poDate, deliveryDate: p.deliveryDate, bookedDate: ymd_(p.bookedDate) || '', dueDate: eff_(p),
    deliveryTime: p.deliveryTime, items: parse_(p.items, []), responsibleId: p.responsibleId, responsible: p.responsible,
    recipients: p.recipients, status: STATUSES.indexOf(p.status) < 0 ? 'new' : p.status, remark: p.remark, createdBy: p.createdBy, createdAt: p.createdAt,
    updatedBy: p.updatedBy, updatedAt: p.updatedAt, shippedAt: p.shippedAt, version: Number(p.version) || 1 };
}
function fileCounts_() {
  const m = {};
  table_('Files').rows.forEach(function (f) { if (isTrue_(f.deleted) || f.kind === 'photo') return; m[f.poId] = (m[f.poId] || 0) + 1; });
  return m;
}
/** รายการสินค้าจากชีต Products ของระบบ QC (ชื่อ + รูป) เก็บ cache 10 นาที */
function products_(refresh) {
  const cache = CacheService.getScriptCache();
  if (!refresh) { const c = cache.get('products'); if (c) return JSON.parse(c); }
  const id = String(settings_().productSheetId || QC_PRODUCTS_SHEET_ID).trim();
  const sh = SpreadsheetApp.openById(id).getSheetByName('Products');
  if (!sh || sh.getLastRow() < 2) return [];
  const head = sh.getRange(1, 1, 1, sh.getLastColumn()).getDisplayValues()[0];
  const col = function (name, def) { const i = head.indexOf(name); return i >= 0 ? i : def; };
  const ci = { code: col('รหัสสินค้า', 0), name: col('ชื่อสินค้า', 1), unit: col('หน่วย', 3), cat: col('หมวดหมู่', 5), img: col('รูปสินค้า', 6) };
  const seen = {};
  const list = sh.getRange(2, 1, sh.getLastRow() - 1, sh.getLastColumn()).getDisplayValues()
    .map(function (r) { return { code: r[ci.code] || '', name: String(r[ci.name] || '').trim(), unit: r[ci.unit] || '', category: r[ci.cat] || '', image: /^https:\/\//.test(r[ci.img]) ? r[ci.img] : '' }; })
    .filter(function (p) { if (!p.name || seen[p.name]) return false; seen[p.name] = 1; return true; });
  try { cache.put('products', JSON.stringify(list), 600); } catch (e) {}
  return list;
}
function deleteRef_(name, id) {
  const t = table_(name);
  const r = t.rows.filter(function (x) { return x.id === id; })[0];
  if (!r) throw new Error('ไม่พบข้อมูล');
  t.sh.deleteRow(r._row);
}
function saveRef_(name, x) {
  const t = table_(name);
  const row = { name: String(x.name || '').trim(), active: x.active === false ? 'FALSE' : 'TRUE' };
  if (!row.name) throw new Error('กรุณาใส่ชื่อ');
  if (name === 'Customers') row.emails = cleanEmails_(x.emails).join(', ');
  else row.email = cleanEmails_(x.email).join(', ');
  const dup = t.rows.filter(function (r) { return r.name.toLowerCase() === row.name.toLowerCase() && r.id !== x.id; })[0];
  if (dup) throw new Error('มีชื่อนี้อยู่แล้ว');
  if (x.id) {
    const r = t.rows.filter(function (q) { return q.id === x.id; })[0];
    if (!r) throw new Error('ไม่พบข้อมูล');
    update_(t, r._row, row);
    return refOut_(Object.assign({}, r, row));
  }
  row.id = uid_(name === 'Customers' ? 'C' : 'P');
  append_(name, row);
  return refOut_(row);
}

// ---------- PO ----------
function savePO_(x, user) {
  if (!x) throw new Error('ไม่มีข้อมูล PO');
  const t = table_('POs');
  let cust = table_('Customers').rows.filter(function (c) { return c.id === x.customerId; })[0];
  if (!cust && String(x.customerName || '').trim()) { // ลูกค้า "อื่นๆ (ระบุ)" → ใช้รายเดิมถ้าชื่อตรงกัน ไม่งั้นเพิ่มเข้ารายชื่อลูกค้า
    const nm = String(x.customerName).trim().slice(0, 100);
    cust = table_('Customers').rows.filter(function (c) { return String(c.name).toLowerCase() === nm.toLowerCase(); })[0] || saveRef_('Customers', { name: nm, emails: '', active: true });
  }
  if (!cust) throw new Error('กรุณาเลือกลูกค้า หรือระบุชื่อลูกค้า');
  const poNumber = String(x.poNumber || '').trim();
  if (!poNumber) throw new Error('กรุณาใส่เลขที่ PO');
  const deliveryDate = ymd_(x.deliveryDate);
  if (!deliveryDate) throw new Error('กรุณาใส่วันกำหนดส่ง');
  const poDate = x.poDate ? ymd_(x.poDate) : '';
  const bookedDate = x.bookedDate ? ymd_(x.bookedDate) : '';
  if (x.bookedDate && !bookedDate) throw new Error('วันนัดส่งจริงไม่ถูกต้อง');
  if (poDate && poDate > deliveryDate) throw new Error('วันที่ PO ต้องไม่เกินวันกำหนดส่ง');
  const items = (x.items || []).map(function (it) { const img = String(it.image || '').trim(); return { product: String(it.product || '').trim(), qty: String(it.qty == null ? '' : it.qty).trim(), unit: String(it.unit || '').trim(), image: /^https:\/\//.test(img) ? img.slice(0, 300) : '' }; })
    .filter(function (it) { return it.product; });
  if (!items.length) throw new Error('กรุณาใส่รายการสินค้าอย่างน้อย 1 รายการ');
  const person = table_('People').rows.filter(function (p) { return p.id === x.responsibleId; })[0];
  const recipients = cleanEmails_(x.recipients);
  if (!recipients.length) throw new Error('กรุณาใส่ Email ผู้รับแจ้งเตือนอย่างน้อย 1 รายการ');
  const dup = t.rows.filter(function (p) { return !isTrue_(p.deleted) && p.customerId === cust.id && p.poNumber.toLowerCase() === poNumber.toLowerCase() && p.id !== x.id; })[0];
  if (dup) throw new Error('PO เลขนี้ของ ' + cust.name + ' มีอยู่แล้วในระบบ');

  const data = {
    customerId: cust.id, customer: cust.name, poNumber: poNumber, poDate: poDate, deliveryDate: deliveryDate, bookedDate: bookedDate,
    deliveryTime: String(x.deliveryTime || '').trim(), items: JSON.stringify(items),
    itemsText: items.map(function (it) { return it.product + ' ' + it.qty + ' ' + it.unit; }).join(' | '),
    responsibleId: person ? person.id : '', responsible: person ? person.name : String(x.responsible || ''),
    recipients: recipients.join(', '), remark: String(x.remark || '')
  };
  if (x.id) {
    const cur = t.rows.filter(function (p) { return p.id === x.id && !isTrue_(p.deleted); })[0];
    if (!cur) throw new Error('ไม่พบ PO นี้ (อาจถูกลบไปแล้ว)');
    if (Number(x.version) !== Number(cur.version)) throw new Error('มีคนแก้ไข PO นี้ไปแล้ว กรุณาโหลดหน้าใหม่ก่อนแก้ไข');
    const labels = { customer: 'ลูกค้า', poNumber: 'เลขที่ PO', poDate: 'วันที่ PO', deliveryDate: 'กำหนดส่ง', bookedDate: 'วันนัดส่งจริง (book)', deliveryTime: 'เวลาส่ง',
      itemsText: 'สินค้า', responsible: 'ผู้รับผิดชอบ', recipients: 'Email ผู้รับ', remark: 'หมายเหตุ' };
    Object.keys(labels).forEach(function (k) {
      if (String(cur[k]) !== String(data[k])) history_(cur.id, poNumber, user, k === 'deliveryDate' ? 'เปลี่ยนกำหนดส่ง' : k === 'bookedDate' ? 'เปลี่ยนวันนัดส่ง' : 'แก้ไข', labels[k], cur[k], data[k]);
    });
    if (eff_(cur) !== eff_(data)) cancelPendingReminders_(cur.id, 'เปลี่ยนวันส่งเป็น ' + eff_(data));
    data.updatedBy = user.name; data.updatedAt = nowIso_(); data.version = Number(cur.version) + 1;
    update_(t, cur._row, data);
    return poOut_(Object.assign({}, cur, data));
  }
  data.id = uid_('PO'); data.status = 'new'; data.createdBy = user.name; data.createdAt = nowIso_();
  data.updatedBy = user.name; data.updatedAt = data.createdAt; data.shippedAt = ''; data.deleted = 'FALSE'; data.version = 1;
  append_('POs', data);
  history_(data.id, poNumber, user, 'สร้าง PO', '', '', 'กำหนดส่ง ' + deliveryDate + (bookedDate ? ' · นัดส่ง ' + bookedDate : ''));
  const out = poOut_(data);
  out.notified = notifyNewPO_(data, 'new:' + user.username);
  return out;
}
/** เปลี่ยนวันนัดส่งจริง (book) อย่างเดียว — แจ้งเตือนเลื่อนตามวันใหม่ */
function setBooked_(id, date, version, user) {
  const t = table_('POs');
  const cur = t.rows.filter(function (p) { return p.id === id && !isTrue_(p.deleted); })[0];
  if (!cur) throw new Error('ไม่พบ PO');
  if (version != null && Number(version) !== Number(cur.version)) throw new Error('มีคนแก้ไข PO นี้ไปแล้ว กรุณาโหลดหน้าใหม่');
  const d = date ? ymd_(date) : '';
  if (date && !d) throw new Error('วันนัดส่งไม่ถูกต้อง');
  if (d === (ymd_(cur.bookedDate) || '')) return poOut_(cur);
  const patch = { bookedDate: d, updatedBy: user.name, updatedAt: nowIso_(), version: Number(cur.version) + 1 };
  const next = Object.assign({}, cur, patch);
  update_(t, cur._row, patch);
  history_(id, cur.poNumber, user, 'เปลี่ยนวันนัดส่ง', 'วันนัดส่งจริง (book)', ymd_(cur.bookedDate) || '', d || '(ใช้กำหนดส่งใน PO)');
  if (eff_(cur) !== eff_(next)) cancelPendingReminders_(id, 'เปลี่ยนวันส่งเป็น ' + eff_(next));
  return poOut_(next);
}
function setStatus_(id, status, version, note, user) {
  if (STATUSES.indexOf(status) < 0) throw new Error('สถานะไม่ถูกต้อง');
  const t = table_('POs');
  const cur = t.rows.filter(function (p) { return p.id === id && !isTrue_(p.deleted); })[0];
  if (!cur) throw new Error('ไม่พบ PO');
  if (version != null && Number(version) !== Number(cur.version)) throw new Error('มีคนแก้ไข PO นี้ไปแล้ว กรุณาโหลดหน้าใหม่');
  if (cur.status === status) return poOut_(cur);
  const oldStatus = cur.status;
  const patch = { status: status, updatedBy: user.name, updatedAt: nowIso_(), version: Number(cur.version) + 1 };
  if (status === 'shipped') patch.shippedAt = nowIso_();
  update_(t, cur._row, patch);
  history_(id, cur.poNumber, user, 'เปลี่ยนสถานะ', 'สถานะ', STATUS_TH[oldStatus] || oldStatus, (STATUS_TH[status] || status) + (note ? ' — ' + note : ''));
  if (CLOSED[status]) cancelPendingReminders_(id, 'สถานะเป็น ' + status);
  return poOut_(Object.assign({}, cur, patch));
}
function deletePO_(id, user) {
  const t = table_('POs');
  const cur = t.rows.filter(function (p) { return p.id === id; })[0];
  if (!cur) throw new Error('ไม่พบ PO');
  update_(t, cur._row, { deleted: 'TRUE', updatedBy: user.name, updatedAt: nowIso_(), version: Number(cur.version) + 1 });
  cancelPendingReminders_(id, 'ลบ PO');
  history_(id, cur.poNumber, user, 'ลบ PO (ซ่อน กู้คืนได้ในชีต)', '', '', '');
}
function getPODetail_(id) {
  const p = table_('POs').rows.filter(function (r) { return r.id === id && !isTrue_(r.deleted); })[0];
  if (!p) throw new Error('ไม่พบ PO นี้');
  const files = table_('Files').rows.filter(function (f) { return f.poId === id && !isTrue_(f.deleted); }).map(fileOut_);
  const history = table_('History').rows.filter(function (h) { return h.poId === id; }).map(strip_).reverse();
  const logs = table_('Logs').rows.filter(function (l) { return l.poId === id; }).map(strip_).reverse();
  return { po: poOut_(p), files: files, history: history, logs: logs, schedule: scheduleFor_(p) };
}
function history_(poId, poNumber, user, action, field, oldV, newV) {
  append_('History', { at: nowIso_(), poId: poId, poNumber: poNumber, user: user ? user.name : 'ระบบ', action: action, field: field || '', oldValue: oldV == null ? '' : String(oldV), newValue: newV == null ? '' : String(newV) });
}

// ---------- ไฟล์ / รูป ----------
function uploadFile_(b, user) {
  const po = table_('POs').rows.filter(function (r) { return r.id === b.poId && !isTrue_(r.deleted); })[0];
  if (!po) throw new Error('ไม่พบ PO');
  const m = String(b.data || '').match(/^data:([^;,]+)?(?:;[^,]*)?;base64,(.*)$/);
  if (!m) throw new Error('รูปแบบไฟล์ไม่ถูกต้อง');
  const mime = m[1] || 'application/octet-stream';
  if (!/^(image\/|application\/pdf)/.test(mime)) throw new Error('รองรับเฉพาะไฟล์ PDF หรือรูปภาพ');
  const bytes = Utilities.base64Decode(m[2]);
  if (bytes.length > MAX_UPLOAD_BYTES) throw new Error('ไฟล์ใหญ่เกิน 15 MB');
  const kind = b.kind === 'photo' ? 'photo' : 'po';
  const name = String(b.name || (kind + '-' + Date.now())).replace(/[\\/:*?"<>|]/g, '_');
  const root = folder_(FILES_FOLDER);
  const cf = sub_(root, po.customer.replace(/[\\/]/g, '_'));
  const pf = sub_(cf, po.poNumber.replace(/[\\/]/g, '_'));
  const f = pf.createFile(Utilities.newBlob(bytes, mime, name));
  const row = { id: uid_('F'), poId: po.id, kind: kind, name: name, mime: mime, size: bytes.length, driveId: f.getId(), url: f.getUrl(),
    caption: String(b.caption || ''), uploadedBy: user.name, uploadedAt: nowIso_(), deleted: 'FALSE' };
  append_('Files', row);
  history_(po.id, po.poNumber, user, kind === 'photo' ? 'เพิ่มรูปถ่าย' : 'แนบไฟล์ PO', '', '', name);
  return fileOut_(row);
}
function fileOut_(f) { return { id: f.id, poId: f.poId, kind: f.kind, name: f.name, mime: f.mime, size: Number(f.size) || 0, url: f.url, caption: f.caption, uploadedBy: f.uploadedBy, uploadedAt: f.uploadedAt }; }
function fileData_(id) {
  const f = table_('Files').rows.filter(function (r) { return r.id === id && !isTrue_(r.deleted); })[0];
  if (!f) throw new Error('ไม่พบไฟล์');
  const blob = DriveApp.getFileById(f.driveId).getBlob();
  return { mime: f.mime, name: f.name, data: Utilities.base64Encode(blob.getBytes()) };
}
function deleteFile_(id, user) {
  const t = table_('Files');
  const f = t.rows.filter(function (r) { return r.id === id; })[0];
  if (!f) throw new Error('ไม่พบไฟล์');
  update_(t, f._row, { deleted: 'TRUE' });
  try { DriveApp.getFileById(f.driveId).setTrashed(true); } catch (e) {}
  const po = table_('POs').rows.filter(function (r) { return r.id === f.poId; })[0];
  history_(f.poId, po ? po.poNumber : '', user, 'ลบไฟล์ (ย้ายไปถังขยะ Drive)', '', f.name, '');
}

// ======================================================================
// แจ้งเตือนอัตโนมัติ
// ======================================================================
function offsets_(st) {
  const arr = String(st.reminderOffsets || '3,1,0').split(/[,\s]+/).map(Number).filter(function (n) { return n >= 0 && n <= 60 && Math.floor(n) === n; });
  return arr.filter(function (n, i) { return arr.indexOf(n) === i; }).sort(function (a, b) { return b - a; });
}
function typeLabel_(off) { return off === 'new' ? 'New PO – แจ้ง PO ใหม่' : off === 0 ? 'Due Today – วันกำหนดส่ง' : off === 1 ? '1 Day Before – ล่วงหน้า 1 วัน' : off + ' Days Before – ล่วงหน้า ' + off + ' วัน'; }
function reminderKey_(poId, off, deliveryDate) { return poId + '|' + off + '|' + deliveryDate; }
/** วันที่ใช้แจ้งเตือน/นับเลยกำหนด: วันนัดส่งจริง (book) ถ้ามี ไม่งั้นกำหนดส่งใน PO */
function eff_(p) { return ymd_(p.bookedDate) || p.deliveryDate; }

/** รอบแจ้งเตือนของ PO พร้อมสถานะ (ใช้แสดงในหน้า PO) */
function scheduleFor_(p) {
  const st = settings_(), today = today_();
  const rem = {};
  table_('Reminders').rows.forEach(function (r) { if (r.poId === p.id) rem[r.key] = r; });
  const list = offsets_(st).map(function (off) {
    const due = addDays_(eff_(p), -off), key = reminderKey_(p.id, off, eff_(p)), r = rem[key];
    let state = r ? r.status : (CLOSED[p.status] ? 'stopped' : due < today ? 'missed' : 'scheduled');
    return { offset: off, type: typeLabel_(off), dueDate: due, key: key, state: state, sentAt: r ? r.sentAt : '', attempts: r ? Number(r.attempts) : 0, error: r ? r.lastError : '' };
  });
  Object.keys(rem).forEach(function (k) {
    const r = rem[k]; if (r.offset !== 'new') return;
    list.unshift({ offset: 'new', type: typeLabel_('new'), dueDate: r.dueDate, key: k, state: r.status, sentAt: r.sentAt, attempts: Number(r.attempts), error: r.lastError });
  });
  return list;
}

/** Trigger ทุก 15 นาที — ป้องกันส่งซ้ำด้วย ScriptLock + reminderKey ที่ไม่ซ้ำ */
function reminderJob(triggeredBy) {
  if (typeof triggeredBy !== 'string') triggeredBy = 'auto';
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(60000)) return 'busy';
  const out = { sent: 0, failed: 0, skipped: 0 };
  try {
    const st = settings_(), today = today_();
    const hour = Number(Utilities.formatDate(new Date(), TZ, 'H'));
    const offs = offsets_(st);
    const rt = table_('Reminders');
    const remByKey = {}; rt.rows.forEach(function (r) { remByKey[r.key] = r; });
    const pos = table_('POs').rows.filter(function (p) { return !isTrue_(p.deleted) && !CLOSED[p.status] && eff_(p) >= today; });
    // แจ้ง PO ใหม่ที่ส่งไม่สำเร็จ → ลองใหม่ (ไม่รอเวลาส่ง)
    rt.rows.forEach(function (r) {
      if (r.offset !== 'new' || r.status !== 'failed' || Number(r.attempts) >= MAX_AUTO_ATTEMPTS || diffDays_(r.dueDate, today) > CATCHUP_DAYS) return;
      const p = pos.filter(function (x) { return x.id === r.poId; })[0];
      if (p) out[sendReminder_(p, 'new', r.key, triggeredBy, st)]++;
    });
    if (hour >= Number(st.sendHour || 8) || triggeredBy !== 'auto') {
      pos.forEach(function (p) {
        // เลือกรอบที่ใกล้วันส่งที่สุดที่ถึงกำหนดแล้ว (ไม่ส่งรอบเก่าที่ถูกแทนแล้ว)
        const dueOffs = offs.filter(function (o) { return addDays_(eff_(p), -o) <= today; });
        if (!dueOffs.length) return;
        const off = Math.min.apply(null, dueOffs);
        const due = addDays_(eff_(p), -off);
        if (diffDays_(due, today) > CATCHUP_DAYS) return;
        const key = reminderKey_(p.id, off, eff_(p));
        const r = remByKey[key];
        if (r) {
          if (r.status === 'sent' || r.status === 'cancelled' || r.status === 'skipped') return;
          if (r.status === 'sending' && (Date.now() - new Date(r.updatedAt).getTime()) < SENDING_STALE_MIN * 60000) return;
          if (r.status === 'failed' && Number(r.attempts) >= MAX_AUTO_ATTEMPTS) return;
        }
        const res = sendReminder_(p, off, key, triggeredBy, st);
        out[res]++;
      });
    }
    out.at = nowIso_();
    setSetting_('lastJobAt', out.at);
    setSetting_('lastJobResult', 'ส่งสำเร็จ ' + out.sent + ' · ล้มเหลว ' + out.failed + ' (' + triggeredBy + ')');
    return out;
  } finally {
    SpreadsheetApp.flush();
    lock.releaseLock();
  }
}

/** ส่ง 1 รอบ: จองสถานะ sending ก่อนส่งจริง แล้วบันทึกผล */
function sendReminder_(p, off, key, by, st) {
  const rt = table_('Reminders');
  let r = rt.rows.filter(function (x) { return x.key === key; })[0];
  const attempt = (r ? Number(r.attempts) || 0 : 0) + 1;
  const base = { key: key, poId: p.id, poNumber: p.poNumber, offset: off, dueDate: off === 'new' ? today_() : addDays_(eff_(p), -off), deliveryDate: eff_(p),
    status: 'sending', attempts: attempt, updatedAt: nowIso_() };
  if (r) update_(rt, r._row, base); else append_('Reminders', Object.assign({ lastError: '', sentAt: '' }, base));
  SpreadsheetApp.flush();
  const reRead = table_('Reminders'); r = reRead.rows.filter(function (x) { return x.key === key; })[0];

  const to = cleanEmails_(p.recipients);
  const cc = cleanEmails_(st.ccAll).filter(function (e) { return to.indexOf(e) < 0; });
  let ok = false, error = '';
  try {
    if (!to.length) throw new Error('PO นี้ไม่มี Email ผู้รับ');
    const need = to.length + cc.length;
    if (MailApp.getRemainingDailyQuota() < need) throw new Error('โควตา Email วันนี้ไม่พอ (เหลือ ' + MailApp.getRemainingDailyQuota() + ') ระบบจะลองใหม่รอบถัดไป');
    const mail = buildEmail_(p, off, st);
    const opt = { to: to.join(','), subject: mail.subject, htmlBody: mail.html, body: mail.text, name: st.senderName || APP_NAME };
    if (cc.length) opt.cc = cc.join(',');
    if (st.replyTo) opt.replyTo = st.replyTo;
    MailApp.sendEmail(opt);
    ok = true;
  } catch (e) { error = String(e && e.message || e); }
  update_(reRead, r._row, ok ? { status: 'sent', sentAt: nowIso_(), lastError: '', updatedAt: nowIso_() } : { status: 'failed', lastError: error, updatedAt: nowIso_() });
  append_('Logs', { id: uid_('L'), at: nowIso_(), poId: p.id, poNumber: p.poNumber, customer: p.customer, reminderKey: key, type: typeLabel_(off),
    channel: 'email', recipients: to.concat(cc).join(', '), result: ok ? 'Success' : 'Failed', error: error, attempt: attempt, trigger: by });
  return ok ? 'sent' : 'failed';
}
/** แจ้ง PO ใหม่ทันทีหลังบันทึก (ส่งครั้งเดียวต่อ PO; ล้มเหลวจะลองใหม่อัตโนมัติในรอบ reminderJob) */
function notifyNewPO_(p, by) {
  const st = settings_();
  if (!isTrue_(st.notifyOnNew)) return 'off';
  try { return sendReminder_(p, 'new', reminderKey_(p.id, 'new', eff_(p)), by, st); }
  catch (e) { return 'failed'; }
}
function retryReminder_(key, user) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw new Error('ระบบกำลังส่งแจ้งเตือนอยู่ ลองใหม่อีกครั้ง');
  try {
    const r = table_('Reminders').rows.filter(function (x) { return x.key === key; })[0];
    if (!r) throw new Error('ไม่พบรอบแจ้งเตือนนี้');
    if (r.status === 'sent') throw new Error('รอบนี้ส่งสำเร็จแล้ว ไม่ส่งซ้ำ');
    const p = table_('POs').rows.filter(function (x) { return x.id === r.poId && !isTrue_(x.deleted); })[0];
    if (!p) throw new Error('ไม่พบ PO');
    if (CLOSED[p.status]) throw new Error('PO นี้ปิดแล้ว (' + p.status + ') ไม่ต้องแจ้งเตือน');
    if (eff_(p) !== r.deliveryDate && r.offset !== 'new') throw new Error('กำหนดส่งเปลี่ยนแล้ว รอบนี้ถูกแทนด้วยรอบใหม่');
    const res = sendReminder_(p, r.offset === 'new' ? 'new' : Number(r.offset), key, 'retry:' + user.username, settings_());
    return { result: res };
  } finally { SpreadsheetApp.flush(); lock.releaseLock(); }
}
/** ลบประวัติการแจ้งเตือน (ไม่กระทบการกันส่งซ้ำ เพราะสถานะการส่งเก็บในชีต Reminders) */
function deleteLogs_(ids) {
  const want = {}; (ids || []).forEach(function (id) { if (id) want[String(id)] = 1; });
  const t = table_('Logs');
  const rows = t.rows.filter(function (r) { return want[r.id]; }).map(function (r) { return r._row; }).sort(function (a, b) { return b - a; });
  rows.forEach(function (n) { t.sh.deleteRow(n); });
  return rows.length;
}
function cancelPendingReminders_(poId, reason) {
  const t = table_('Reminders');
  t.rows.forEach(function (r) {
    if (r.poId === poId && (r.status === 'failed' || r.status === 'pending' || r.status === 'sending'))
      update_(t, r._row, { status: 'cancelled', lastError: reason, updatedAt: nowIso_() });
  });
}
function buildEmail_(p, off, st) {
  const items = parse_(p.items, []);
  const due = eff_(p), booked = ymd_(p.bookedDate) && ymd_(p.bookedDate) !== p.deliveryDate;
  const left = diffDays_(today_(), due);
  const isNew = off === 'new';
  const when = left < 0 ? 'เลยกำหนด ' + (-left) + ' วัน' : left === 0 ? 'ส่งวันนี้' : 'อีก ' + left + ' วัน';
  const color = isNew ? '#2563a8' : left <= 0 ? '#d4483b' : left <= 1 ? '#d98a00' : '#11875f';
  const url = st.appUrl ? String(st.appUrl).replace(/#.*$/, '').replace(/\/?$/, '/') + '#/po/' + encodeURIComponent(p.id) : '';
  const subject = '[PO โมเดิร์นเทรด] ' + (isNew ? 'PO ใหม่ · ' : '') + p.customer + ' · PO ' + p.poNumber + ' · ' + (booked ? 'นัดส่ง ' : 'กำหนดส่ง ') + thDate_(due) + ' (' + when + ')';
  const esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };
  const row = function (k, v) { return '<tr><td style="padding:6px 12px;color:#5f7a72;white-space:nowrap;vertical-align:top">' + k + '</td><td style="padding:6px 12px;color:#16302a;font-weight:600">' + v + '</td></tr>'; };
  const itemsHtml = items.map(function (it) { return '<div style="display:flex;align-items:center;gap:8px;margin:2px 0">' + (it.image ? '<img src="' + esc(it.image) + '" width="40" height="40" style="border-radius:6px;object-fit:cover" alt="">' : '') + '<span>' + esc(it.product) + ' — <b>' + esc(it.qty) + ' ' + esc(it.unit) + '</b></span></div>'; }).join('');
  const html = '<div style="font-family:Tahoma,Arial,sans-serif;max-width:600px;margin:auto;border:1px solid #d8ebe3;border-radius:12px;overflow:hidden">' +
    '<div style="background:' + color + ';color:#fff;padding:16px 20px"><div style="font-size:13px;opacity:.9">' + esc(typeLabel_(off)) + '</div>' +
    '<div style="font-size:20px;font-weight:700;margin-top:4px">' + (isNew ? 'ลง PO ใหม่ · ' : '') + 'PO ' + esc(p.poNumber) + ' · ' + (isNew ? (booked ? 'นัดส่ง ' : 'กำหนดส่ง ') + esc(thDate_(due)) + ' (' + esc(when) + ')' : esc(when)) + '</div></div>' +
    '<table style="border-collapse:collapse;width:100%;font-size:14px;margin:8px 0">' +
    row('ลูกค้า', esc(p.customer)) + row('เลขที่ PO', esc(p.poNumber)) + row('สินค้า / จำนวน', itemsHtml) +
    (booked ? row('วันนัดส่งจริง (book)', '<b>' + esc(thDate_(due)) + '</b>' + (p.deliveryTime ? ' เวลา ' + esc(p.deliveryTime) : '')) + row('กำหนดส่งใน PO', esc(thDate_(p.deliveryDate))) : row('กำหนดส่ง', esc(thDate_(p.deliveryDate)) + (p.deliveryTime ? ' เวลา ' + esc(p.deliveryTime) : ''))) +
    row('ผู้รับผิดชอบ', esc(p.responsible || '-')) + row('สถานะปัจจุบัน', esc(STATUS_TH[p.status] || p.status)) +
    (p.remark ? row('หมายเหตุ', esc(p.remark)) : '') + (isNew ? row('บันทึกโดย', esc(p.createdBy || '-')) : '') + '</table>' +
    (url ? '<div style="padding:4px 20px 20px"><a href="' + url + '" style="display:inline-block;background:#11875f;color:#fff;text-decoration:none;padding:10px 18px;border-radius:8px;font-weight:700">เปิดดูรายละเอียด PO</a></div>' : '') +
    '<div style="background:#f1fbf6;color:#5f7a72;font-size:12px;padding:10px 20px">Email อัตโนมัติจาก ' + APP_NAME + ' · เมื่อจัดส่งแล้วกรุณาเปลี่ยนสถานะเป็น "จัดส่งแล้ว" เพื่อหยุดการแจ้งเตือน</div></div>';
  const text = typeLabel_(off) + '\nลูกค้า: ' + p.customer + '\nPO: ' + p.poNumber + '\nสินค้า: ' + items.map(function (it) { return it.product + ' ' + it.qty + ' ' + it.unit; }).join(', ') +
    (booked ? '\nวันนัดส่งจริง (book): ' : '\nกำหนดส่ง: ') + thDate_(due) + (p.deliveryTime ? ' ' + p.deliveryTime : '') + ' (' + when + ')\nผู้รับผิดชอบ: ' + (p.responsible || '-') +
    '\nสถานะ: ' + (STATUS_TH[p.status] || p.status) + (url ? '\nเปิดดู: ' + url : '');
  return { subject: subject, html: html, text: text };
}
function sendTestEmail_(to, user) {
  const list = cleanEmails_(to || user.email);
  if (!list.length) throw new Error('กรุณาใส่ Email ที่จะทดสอบ');
  const st = settings_();
  MailApp.sendEmail({ to: list.join(','), subject: '[ทดสอบ] ' + APP_NAME + ' ส่ง Email ได้ปกติ', name: st.senderName || APP_NAME,
    htmlBody: '<p>นี่คือ Email ทดสอบจากระบบแจ้งเตือนกำหนดส่ง PO</p><p>ส่งโดย ' + user.name + ' เมื่อ ' + Utilities.formatDate(new Date(), TZ, 'd/M/yyyy HH:mm') + '</p>' });
  append_('Logs', { id: uid_('L'), at: nowIso_(), poId: '', poNumber: '', customer: '', reminderKey: '', type: 'Test Email', channel: 'email',
    recipients: list.join(', '), result: 'Success', error: '', attempt: 1, trigger: 'test:' + user.username });
  return { quotaLeft: MailApp.getRemainingDailyQuota() };
}
function systemStatus_() {
  const st = settings_();
  return { triggers: triggerStatus_(), quotaLeft: MailApp.getRemainingDailyQuota(), lastJobAt: st.lastJobAt, lastJobResult: st.lastJobResult,
    lastBackupAt: st.lastBackupAt, owner: Session.getEffectiveUser().getEmail(), sheetUrl: ss_().getUrl(), filesUrl: folder_(FILES_FOLDER).getUrl() };
}

// ======================================================================
// สำรองข้อมูล
// ======================================================================
function dailyBackup() {
  const st = settings_();
  const keep = Math.max(3, Number(st.backupKeep) || 30);
  const bf = folder_(BACKUP_FOLDER);
  const name = 'PO Reminder Backup ' + Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HHmm');
  DriveApp.getFileById(ss_().getId()).makeCopy(name, bf);
  const files = []; const it = bf.getFiles();
  while (it.hasNext()) files.push(it.next());
  files.sort(function (a, b) { return b.getDateCreated() - a.getDateCreated(); });
  files.slice(keep).forEach(function (f) { f.setTrashed(true); });
  setSetting_('lastBackupAt', nowIso_());
  return { name: name, kept: Math.min(files.length, keep) };
}

// ======================================================================
// Settings
// ======================================================================
const EDITABLE_SETTINGS = ['reminderOffsets', 'sendHour', 'senderName', 'replyTo', 'ccAll', 'appUrl', 'dueSoonDays', 'backupKeep', 'googleClientId', 'allowedDomain', 'productSheetId', 'notifyOnNew'];
function readSettingsRaw_() { const o = {}; table_('Settings').rows.forEach(function (r) { o[r.key] = r.value; }); return o; }
function settings_() {
  const o = {}; DEFAULT_SETTINGS.forEach(function (d) { o[d[0]] = d[1]; });
  return Object.assign(o, readSettingsRaw_());
}
function setSetting_(k, v) {
  const t = table_('Settings');
  const r = t.rows.filter(function (x) { return x.key === k; })[0];
  if (r) update_(t, r._row, { value: v });
  else append_('Settings', { key: k, value: v, note: '' });
}
function saveSettings_(s) {
  s = s || {};
  if ('reminderOffsets' in s) { const o = offsets_({ reminderOffsets: s.reminderOffsets }); if (!o.length) throw new Error('กรุณาใส่จำนวนวันแจ้งเตือนอย่างน้อย 1 ค่า'); s.reminderOffsets = o.join(','); }
  if ('sendHour' in s) { const h = Number(s.sendHour); if (!(h >= 0 && h <= 23)) throw new Error('ชั่วโมงส่งต้องอยู่ระหว่าง 0-23'); }
  if ('replyTo' in s) s.replyTo = cleanEmails_(s.replyTo).join(',');
  if ('ccAll' in s) s.ccAll = cleanEmails_(s.ccAll).join(', ');
  if ('allowedDomain' in s) { s.allowedDomain = String(s.allowedDomain || '').trim().toLowerCase().replace(/^@/, ''); if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(s.allowedDomain)) throw new Error('โดเมนไม่ถูกต้อง เช่น foodlenoodle.com'); }
  if ('googleClientId' in s) { s.googleClientId = String(s.googleClientId || '').trim(); if (s.googleClientId && !/\.apps\.googleusercontent\.com$/.test(s.googleClientId)) throw new Error('Google Client ID ต้องลงท้ายด้วย .apps.googleusercontent.com'); }
  if ('notifyOnNew' in s) s.notifyOnNew = isTrue_(s.notifyOnNew) || s.notifyOnNew === true ? 'true' : 'false';
  EDITABLE_SETTINGS.forEach(function (k) { if (k in s) setSetting_(k, String(s[k])); });
}

// ======================================================================
// Sheet helpers
// ======================================================================
let SS_CACHE = null;
function ss_() {
  if (SS_CACHE) return SS_CACHE;
  const id = PropertiesService.getScriptProperties().getProperty('SHEET_ID');
  SS_CACHE = id ? SpreadsheetApp.openById(id) : SpreadsheetApp.getActiveSpreadsheet();
  if (!SS_CACHE) throw new Error('ไม่พบ Google Sheet ของระบบ (ตั้ง Script Property SHEET_ID)');
  return SS_CACHE;
}
function sheet_(name) {
  const ss = ss_();
  let sh = ss.getSheetByName(name);
  const labels = T[name].map(function (c) { return c[1]; });
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, labels.length).setValues([labels]).setFontWeight('bold').setBackground('#dcf6ea');
    sh.setFrozenRows(1);
    if (name === 'Users' || name === 'Sessions') sh.hideSheet();
  } else if (sh.getLastColumn() < labels.length) {
    sh.getRange(1, 1, 1, labels.length).setValues([labels]);
  }
  return sh;
}
const TABLE_CACHE = {};
function table_(name) {
  const sh = sheet_(name);
  const cols = T[name].map(function (c) { return c[0]; });
  const n = sh.getLastRow() - 1;
  const vals = n > 0 ? sh.getRange(2, 1, n, cols.length).getValues() : [];
  const rows = [];
  vals.forEach(function (v, i) {
    if (v.every(function (x) { return x === '' || x === null; })) return;
    const o = { _row: i + 2 };
    cols.forEach(function (k, j) { o[k] = cell_(v[j], k); });
    rows.push(o);
  });
  return { sh: sh, cols: cols, rows: rows, name: name };
}
function cell_(v, k) {
  if (v instanceof Date) {
    if (/Date$/.test(k) || k === 'dueDate') return Utilities.formatDate(v, TZ, 'yyyy-MM-dd');
    if (k === 'deliveryTime') return Utilities.formatDate(v, TZ, 'HH:mm');
    return v.toISOString();
  }
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  return String(v == null ? '' : v);
}
function out_(name, o) { return T[name].map(function (c) { const v = o[c[0]]; return text_(v); }); }
function append_(name, o) { const sh = sheet_(name); sh.appendRow(out_(name, o)); }
function update_(t, row, patch) {
  const cur = t.sh.getRange(row, 1, 1, t.cols.length).getValues()[0];
  t.cols.forEach(function (k, j) { if (k in patch) cur[j] = text_(patch[k]); });
  t.sh.getRange(row, 1, 1, t.cols.length).setValues([cur]);
  const r = t.rows.filter(function (x) { return x._row === row; })[0];
  if (r) Object.keys(patch).forEach(function (k) { r[k] = String(patch[k] == null ? '' : patch[k]); });
}
function lastRows_(name, limit) { const rows = table_(name).rows; return rows.slice(Math.max(0, rows.length - limit)).reverse().map(strip_); }
function strip_(o) { const c = Object.assign({}, o); delete c._row; return c; }
/** เก็บเป็นข้อความเสมอ ไม่ให้ Sheets แปลงเลข PO/วันที่/เวลาเอง */
function text_(v) {
  if (v == null) return '';
  if (typeof v === 'number') return v;
  v = String(v);
  return /^[0-9+\-=@]/.test(v) && !/^(TRUE|FALSE)$/.test(v) ? "'" + v : v;
}
function folder_(name) { const it = DriveApp.getFoldersByName(name); return it.hasNext() ? it.next() : DriveApp.createFolder(name); }
function sub_(parent, name) { const it = parent.getFoldersByName(name); return it.hasNext() ? it.next() : parent.createFolder(name); }

// ======================================================================
// Utils
// ======================================================================
function uid_(p) { return p + '-' + Utilities.formatDate(new Date(), TZ, 'yyMMddHHmmss') + '-' + Utilities.getUuid().slice(0, 6); }
function nowIso_() { return new Date().toISOString(); }
function today_() { return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd'); }
function ymd_(s) { s = String(s || '').trim(); return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : ''; }
function addDays_(ymd, n) { const d = new Date(ymd + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function diffDays_(a, b) { return Math.round((new Date(b + 'T00:00:00Z') - new Date(a + 'T00:00:00Z')) / 864e5); }
const TH_MONTHS = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
function thDate_(ymd) { const p = String(ymd).split('-'); return p.length === 3 ? Number(p[2]) + ' ' + TH_MONTHS[Number(p[1]) - 1] + ' ' + (Number(p[0]) + 543) : ymd; }
function isTrue_(v) { return v === true || String(v).toUpperCase() === 'TRUE'; }
function parse_(s, d) { try { return s ? JSON.parse(s) : d; } catch (e) { return d; } }
function cleanEmails_(s) {
  const arr = (Array.isArray(s) ? s.join(',') : String(s || '')).split(/[,;\s]+/).map(function (e) { return e.trim().toLowerCase(); }).filter(Boolean);
  const bad = arr.filter(function (e) { return !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e); });
  if (bad.length) throw new Error('Email ไม่ถูกต้อง: ' + bad.join(', '));
  return arr.filter(function (e, i) { return arr.indexOf(e) === i; });
}

// ======================================================================
// ทดสอบใน editor (ไม่ส่ง Email จริง)
// ======================================================================
function selfTest() {
  const r = [];
  r.push(addDays_('2026-12-10', -3) === '2026-12-07' ? 'ok addDays' : 'FAIL addDays');
  r.push(diffDays_('2026-12-07', '2026-12-10') === 3 ? 'ok diffDays' : 'FAIL diffDays');
  r.push(offsets_({ reminderOffsets: '1, 3,0,3' }).join(',') === '3,1,0' ? 'ok offsets' : 'FAIL offsets');
  r.push(reminderKey_('PO-1', 3, '2026-12-10') === 'PO-1|3|2026-12-10' ? 'ok key' : 'FAIL key');
  Logger.log(r.join('\n'));
  return r;
}
