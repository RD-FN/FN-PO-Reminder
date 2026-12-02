/* FN PO Reminder — frontend (GitHub Pages) → Google Apps Script backend */
"use strict";
const APP_VERSION = "1.1.1";
const CHANGELOG = [
  { v: "1.1.1", date: "2026-12-02", items: [
    "ปุ่มรูปตาแสดง/ซ่อนรหัสผ่านทุกช่อง",
    "ชื่อผู้ใช้สั้นได้ 2 ตัว (เช่น rd) และแจ้งเงื่อนไขชัดขึ้น"
  ] },
  { v: "1.1.0", date: "2026-12-02", items: [
    "เข้าสู่ระบบด้วยบัญชี Google (@foodlenoodle.com) ไม่ต้องจำรหัสผ่าน",
    "ยังเข้าด้วยชื่อผู้ใช้และรหัสผ่านได้เป็นทางสำรอง",
    "ผู้ดูแลเพิ่มผู้ใช้ด้วย Email ได้เลย ไม่ต้องตั้งรหัสผ่าน และกำหนดสิทธิ์ล่วงหน้าได้"
  ] },
  { v: "1.0.0", date: "2026-12-02", items: [
    "เวอร์ชันแรก: บันทึก/แก้ไข/ติดตาม PO ของ Lemon Farm และ Top Markets (DC)",
    "แจ้งเตือนทาง Email อัตโนมัติ ล่วงหน้า 3 วัน, 1 วัน และวันกำหนดส่ง (ปรับได้)",
    "กันส่ง Email ซ้ำ, คำนวณรอบใหม่เมื่อเปลี่ยนวันส่ง, หยุดแจ้งเมื่อ Shipped/Cancelled",
    "ถ่ายรูปตรวจสินค้า + แนบไฟล์ PO, ประวัติการแจ้งเตือน + ส่งใหม่, ระบบ Login",
    "สำรองข้อมูลอัตโนมัติทุกคืน"
  ] }
];
const CFG = window.PO_CONFIG || {};
const TZ = "Asia/Bangkok";
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));
const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const IS_TOUCH = matchMedia("(pointer:coarse)").matches;
const HAS_WEBCAM = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia) && window.isSecureContext !== false;
const ST_SHORT = { new: "New PO", in_progress: "In Progress", ready: "Ready to Ship", shipped: "Shipped", delayed: "Delayed", cancelled: "Cancelled" };
const CLOSED = { shipped: 1, cancelled: 1 };
const TH_M = ["ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."];

const S = { token: localStorage.getItem("po_token") || "", user: null, data: null, cache: {}, filter: { q: "", customer: "", person: "", status: "", from: "", to: "", quick: "open" }, sort: { key: "deliveryDate", dir: 1 } };

/* ---------- utils ---------- */
const todayYmd = () => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date());
const diffDays = (a, b) => Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 864e5);
function thDate(ymd, short) { if (!ymd) return "-"; const [y, m, d] = ymd.split("-").map(Number); return `${d} ${TH_M[m - 1]} ${short ? String(y + 543).slice(2) : y + 543}`; }
function thDateTime(iso) { if (!iso) return "-"; const d = new Date(iso); if (isNaN(d)) return iso; const ymd = new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(d); const t = new Intl.DateTimeFormat("th-TH", { timeZone: TZ, hour: "2-digit", minute: "2-digit" }).format(d); return thDate(ymd, true) + " " + t; }
function dayParts(ymd) { const [y, m, d] = ymd.split("-").map(Number); return { d, m: TH_M[m - 1] }; }
function urgency(p) {
  if (CLOSED[p.status]) return "closed";
  const left = diffDays(todayYmd(), p.deliveryDate);
  if (left < 0) return "overdue";
  if (left === 0) return "today";
  if (left <= Number((S.data && S.data.settings.dueSoonDays) || 3)) return "soon";
  return "ok";
}
function dueText(p) {
  if (p.status === "shipped") return `<span class="due u-ok">ส่งแล้ว</span>`;
  if (p.status === "cancelled") return `<span class="due u-closed">ยกเลิก</span>`;
  const left = diffDays(todayYmd(), p.deliveryDate);
  if (left < 0) return `<span class="due u-overdue">เลยกำหนด ${-left} วัน</span>`;
  if (left === 0) return `<span class="due u-overdue">ส่งวันนี้</span>`;
  return `<span class="due ${left <= Number(S.data.settings.dueSoonDays || 3) ? "u-soon" : "u-ok"}">อีก ${left} วัน</span>`;
}
const chip = s => `<span class="chip st-${esc(s)}">${esc(ST_SHORT[s] || s)}</span>`;
const itemsLine = p => (p.items || []).map(i => `${i.product} ${i.qty} ${i.unit}`.trim()).join(", ");
function toast(msg, bad) { const t = $("#toast"); t.textContent = msg; t.classList.toggle("bad", !!bad); t.classList.add("show"); clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove("show"), bad ? 5000 : 2600); }
function loading(on, text) { $("#loading").hidden = !on; if (text) $("#loadingText").textContent = text; }
const EYE_ON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';
const EYE_OFF = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3l18 18"/><path d="M10.6 5.1A10.8 10.8 0 0 1 12 5c6.5 0 10 7 10 7a17.6 17.6 0 0 1-3.2 4.1M6.6 6.6C3.9 8.4 2 12 2 12s3.5 7 10 7a9.7 9.7 0 0 0 5.4-1.6"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>';
/** ใส่ปุ่มรูปตาให้ทุกช่องรหัสผ่าน เพื่อดูสิ่งที่พิมพ์ */
function eyeify(root = document) {
  $$('input[type="password"]', root).forEach(inp => {
    if (inp.dataset.eye) return; inp.dataset.eye = "1";
    const w = document.createElement("span"); w.className = "pwwrap";
    inp.parentNode.insertBefore(w, inp); w.appendChild(inp);
    const b = document.createElement("button"); b.type = "button"; b.className = "eye"; b.innerHTML = EYE_ON; b.setAttribute("aria-label", "แสดงรหัสผ่าน"); b.title = "แสดงรหัสผ่าน";
    b.onclick = () => { const show = inp.type === "password"; inp.type = show ? "text" : "password"; b.innerHTML = show ? EYE_OFF : EYE_ON; b.setAttribute("aria-label", show ? "ซ่อนรหัสผ่าน" : "แสดงรหัสผ่าน"); b.title = b.getAttribute("aria-label"); inp.focus(); };
    w.appendChild(b);
  });
}
function modal(html, wide) { $("#modalCard").innerHTML = html; $("#modalCard").classList.toggle("wide", !!wide); $("#modal").hidden = false; eyeify($("#modalCard")); const f = $("#modalCard input,#modalCard select,#modalCard textarea,#modalCard button"); if (f && !IS_TOUCH) f.focus(); }
function closeModal() { stopCamera(); $("#modal").hidden = true; $("#modalCard").innerHTML = ""; }
$("#modal").addEventListener("click", e => { if (e.target.id === "modal" || e.target.closest("[data-close]")) closeModal(); });
document.addEventListener("keydown", e => { if (e.key === "Escape" && !$("#modal").hidden) closeModal(); });
const isRole = r => ({ viewer: 1, staff: 2, admin: 3 }[S.user && S.user.role] || 0) >= ({ viewer: 1, staff: 2, admin: 3 }[r]);
function confirmBox(title, text, okLabel = "ยืนยัน", danger) {
  return new Promise(res => {
    modal(`<h2>${esc(title)}</h2><p>${text}</p><div class="acts"><button class="btn btn-ghost" id="cfNo">ยกเลิก</button><button class="btn ${danger ? "btn-danger" : "btn-primary"}" id="cfYes">${esc(okLabel)}</button></div>`);
    $("#cfNo").onclick = () => { closeModal(); res(false); };
    $("#cfYes").onclick = () => { closeModal(); res(true); };
  });
}

/* ---------- API ---------- */
async function api(action, payload = {}) {
  if (!CFG.API_URL) throw new Error("ยังไม่ได้ตั้งค่า API_URL ใน config.js");
  let res;
  try {
    res = await fetch(CFG.API_URL, { method: "POST", redirect: "follow", headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(Object.assign({ action, token: S.token, appVersion: APP_VERSION }, payload)) });
  } catch (e) { throw new Error("เชื่อมต่อเซิร์ฟเวอร์ไม่ได้ ตรวจสอบอินเทอร์เน็ตแล้วลองใหม่"); }
  if (!res.ok) throw new Error("เซิร์ฟเวอร์ตอบกลับ HTTP " + res.status);
  const j = await res.json();
  if (!j.ok) {
    if (j.code === "AUTH") { logoutLocal(); throw new Error(j.error); }
    throw new Error(j.error || "เกิดข้อผิดพลาด");
  }
  return j;
}

/* ---------- auth ---------- */
let setupMode = false, gReady = false;
async function showAuth() {
  $("#app").hidden = true; $("#auth").hidden = false;
  $$(".appver").forEach(e => e.textContent = APP_VERSION);
  let p = {};
  try { p = await api("ping"); setupMode = !!p.needsSetup; } catch (e) { $("#authErr").textContent = e.message; }
  const gid = p.googleClientId || CFG.GOOGLE_CLIENT_ID || "";
  const hasG = !!gid;
  $("#gWrap").hidden = !hasG;
  $("#loginForm").hidden = hasG;
  $("#setupFields").hidden = $("#setupFields2").hidden = $("#userHint").hidden = !setupMode;
  eyeify($("#loginForm"));
  $("#authTitle").textContent = hasG ? "เข้าสู่ระบบ" : setupMode ? "สร้างบัญชีผู้ดูแลระบบคนแรก" : "เข้าสู่ระบบ";
  $("#authHint").textContent = hasG ? `ใช้บัญชี Google ของบริษัท (@${p.allowedDomain || "foodlenoodle.com"})` : setupMode ? "ระบบยังไม่มีผู้ใช้ บัญชีแรกจะเป็นผู้ดูแล (admin) รหัสผ่านอย่างน้อย 8 ตัว" : "";
  $("#authBtn").textContent = setupMode ? "สร้างบัญชีและเข้าสู่ระบบ" : "เข้าสู่ระบบ";
  $("#lgPass").autocomplete = setupMode ? "new-password" : "current-password";
  if (hasG) renderGoogleButton(gid); else $("#lgUser").focus();
}
function renderGoogleButton(gid) {
  const g = window.google && google.accounts && google.accounts.id;
  if (!g) { $("#gBtn").textContent = "กำลังโหลดปุ่ม Google…"; return setTimeout(() => renderGoogleButton(gid), 300); }
  if (!gReady) { g.initialize({ client_id: gid, callback: onGoogleCredential, ux_mode: "popup", auto_select: false, hd: undefined }); gReady = true; }
  $("#gBtn").innerHTML = "";
  g.renderButton($("#gBtn"), { theme: "filled_blue", size: "large", shape: "pill", text: "signin_with", locale: "th", width: 280 });
}
async function onGoogleCredential(resp) {
  $("#gErr").textContent = "";
  loading(true, "กำลังเข้าสู่ระบบ…");
  try {
    const r = await api("googleLogin", { credential: resp.credential });
    S.token = r.token; localStorage.setItem("po_token", r.token);
    loading(false); await start();
  } catch (e) { loading(false); $("#gErr").textContent = e.message; }
}
$("#pwToggle").addEventListener("click", () => { const f = $("#loginForm"); f.hidden = !f.hidden; if (!f.hidden) $("#lgUser").focus(); });
$("#loginForm").addEventListener("submit", async e => {
  e.preventDefault();
  $("#authErr").textContent = "";
  const username = $("#lgUser").value.trim().toLowerCase(), password = $("#lgPass").value;
  if (setupMode && !/^[a-z0-9._-]{2,32}$/.test(username)) { $("#authErr").textContent = "ชื่อผู้ใช้ต้องเป็นอักษรอังกฤษ ตัวเลข หรือ . _ - ยาว 2-32 ตัว (ไม่มีเว้นวรรค/ภาษาไทย)"; return; }
  try {
    let r;
    if (setupMode) {
      if (password !== $("#suPass2").value) throw new Error("ยืนยันรหัสผ่านไม่ตรงกัน");
      r = await api("createFirstAdmin", { username, password, name: $("#suName").value.trim(), email: $("#suEmail").value.trim() });
    } else r = await api("login", { username, password });
    S.token = r.token; localStorage.setItem("po_token", r.token);
    $("#lgPass").value = ""; $("#suPass2").value = "";
    await start();
  } catch (err) { $("#authErr").textContent = err.message; }
});
function logoutLocal() { S.token = ""; S.user = null; S.data = null; localStorage.removeItem("po_token"); try { google.accounts.id.disableAutoSelect(); } catch (e) {} showAuth(); }
async function logout() { try { await api("logout"); } catch (e) {} logoutLocal(); }

/* ---------- boot ---------- */
async function start() {
  if (!S.token) return showAuth();
  loading(true, "กำลังโหลดข้อมูล…");
  try { await reload(); }
  catch (e) { loading(false); if (S.token) { toast(e.message, true); } return; }
  loading(false);
  $("#auth").hidden = true; $("#app").hidden = false;
  route();
}
async function reload() {
  const d = await api("bootstrap");
  S.data = d; S.user = d.user;
  $("#userName").textContent = S.user.name; $("#avatar").textContent = (S.user.name || "?").trim().charAt(0).toUpperCase();
  $("#settingsTab").hidden = !isRole("admin");
  $("#addBtn").hidden = !isRole("staff");
  $("#openBadge").textContent = d.pos.filter(p => !CLOSED[p.status]).length;
  renderSysbar();
}
function renderSysbar() {
  const d = S.data, bar = $("#sysbar");
  const last = d.lastJobAt ? new Date(d.lastJobAt) : null;
  const mins = last ? (Date.now() - last) / 60000 : Infinity;
  $("#footJob").textContent = last ? `ระบบตรวจ PO ล่าสุด ${thDateTime(d.lastJobAt)}` : "";
  $("#footVer").textContent = "เวอร์ชัน " + APP_VERSION;
  $("#verBtn").textContent = "v" + APP_VERSION;
  if (mins > 60) {
    bar.hidden = false; bar.className = "sysbar";
    bar.textContent = last ? `⚠ ระบบแจ้งเตือนอัตโนมัติไม่ได้ทำงานมา ${Math.round(mins / 60)} ชั่วโมง — แจ้งผู้ดูแลระบบให้ตรวจที่หน้า ตั้งค่า > สถานะระบบ` : "⚠ ระบบแจ้งเตือนอัตโนมัติยังไม่เคยทำงาน — ผู้ดูแลกรุณาตรวจที่หน้า ตั้งค่า > สถานะระบบ";
  } else bar.hidden = true;
}
$("#verBtn").addEventListener("click", e => { e.preventDefault(); e.stopPropagation();
  modal(`<h2>ประวัติเวอร์ชัน</h2><p class="hint">ตอนนี้ใช้งานเวอร์ชัน <b>${APP_VERSION}</b></p><div class="cl">${CHANGELOG.map(c => `<section class="${c.v === APP_VERSION ? "cur" : ""}"><h3>v${esc(c.v)} <span class="pill">${thDate(c.date)}</span></h3><ul>${c.items.map(i => `<li>${esc(i)}</li>`).join("")}</ul></section>`).join("")}</div><div class="acts"><button class="btn btn-primary" data-close>ปิด</button></div>`);
});
$("#userBtn").addEventListener("click", () => {
  modal(`<h2>${esc(S.user.name)}</h2><p class="hint">ชื่อผู้ใช้ ${esc(S.user.username)} · สิทธิ์ ${esc(S.user.role)}</p>
  <form id="pwForm">${S.user.hasPassword ? `<label class="lb" for="pw0">รหัสผ่านเดิม</label><input class="inp" id="pw0" type="password" autocomplete="current-password" required>` : `<p class="hint">บัญชีนี้เข้าด้วย Google ตั้งรหัสผ่านสำรองไว้ได้ (ไม่บังคับ)</p><input type="hidden" id="pw0" value="">`}
  <label class="lb" for="pw1">รหัสผ่านใหม่ (อย่างน้อย 8 ตัว)</label><input class="inp" id="pw1" type="password" autocomplete="new-password" minlength="8" required>
  <p class="err" id="pwErr"></p>
  <div class="acts"><button type="button" class="btn btn-danger" id="logoutBtn">ออกจากระบบ</button><span class="spacer"></span><button type="button" class="btn btn-ghost" data-close>ปิด</button><button class="btn btn-primary">เปลี่ยนรหัสผ่าน</button></div></form>`);
  $("#logoutBtn").onclick = () => { closeModal(); logout(); };
  $("#pwForm").onsubmit = async e => { e.preventDefault(); try { await api("changePassword", { oldPassword: $("#pw0").value, newPassword: $("#pw1").value }); closeModal(); toast("เปลี่ยนรหัสผ่านแล้ว"); } catch (err) { $("#pwErr").textContent = err.message; } };
});

/* ---------- router ---------- */
window.addEventListener("hashchange", route);
function route() {
  if (!S.data) return;
  const h = location.hash.replace(/^#\/?/, "") || "dashboard";
  const [view, id] = h.split("/");
  $$(".tab").forEach(t => t.classList.toggle("on", t.dataset.view === (view === "po" || view === "new" || view === "edit" ? "pos" : view)));
  stopCamera();
  const m = $("#main");
  if (view === "pos") renderList(m);
  else if (view === "po" && id) renderDetail(m, decodeURIComponent(id));
  else if (view === "new") renderForm(m, null);
  else if (view === "edit" && id) renderForm(m, decodeURIComponent(id));
  else if (view === "logs") renderLogs(m);
  else if (view === "settings" && isRole("admin")) renderSettings(m);
  else renderDashboard(m);
  window.scrollTo(0, 0);
}

/* ---------- dashboard ---------- */
function renderDashboard(m) {
  const pos = S.data.pos, t = todayYmd();
  const open = pos.filter(p => !CLOSED[p.status]);
  const over = open.filter(p => p.deliveryDate < t).sort((a, b) => a.deliveryDate.localeCompare(b.deliveryDate));
  const todayList = open.filter(p => p.deliveryDate === t);
  const soon = open.filter(p => ["soon"].includes(urgency(p))).sort((a, b) => a.deliveryDate.localeCompare(b.deliveryDate));
  const shipped = pos.filter(p => p.status === "shipped");
  const upcoming = open.filter(p => urgency(p) === "ok").sort((a, b) => a.deliveryDate.localeCompare(b.deliveryDate)).slice(0, 6);
  const li = p => `<li class="u-${urgency(p)}"><a href="#/po/${encodeURIComponent(p.id)}"><div class="datebox"><b>${dayParts(p.deliveryDate).d}</b><small>${dayParts(p.deliveryDate).m}</small></div>
    <div class="meta"><b>${esc(p.customer)} · PO ${esc(p.poNumber)}</b><small>${esc(itemsLine(p))}</small><small>ผู้รับผิดชอบ: ${esc(p.responsible || "-")}${p.deliveryTime ? " · เวลา " + esc(p.deliveryTime) : ""}</small></div>
    <div style="text-align:right">${chip(p.status)}<br>${dueText(p)}</div></a></li>`;
  const list = (arr, emptyText) => arr.length ? `<ul class="alert-list">${arr.map(li).join("")}</ul>` : `<p class="empty">${emptyText}</p>`;
  m.innerHTML = `
  <div class="page-head"><div><h2>ภาพรวม PO</h2><p class="hint">วันนี้ ${thDate(t)}</p></div>
    <button class="btn btn-ghost btn-sm" id="refreshBtn">รีเฟรชข้อมูล</button></div>
  <div class="kpis">
    <a class="kpi" href="#/pos" data-q="all"><b class="num">${pos.length}</b><span>Total PO · ทั้งหมด</span></a>
    <a class="kpi" href="#/pos" data-q="open"><b class="num">${open.length}</b><span>Pending · ยังไม่เสร็จ</span></a>
    <a class="kpi k-soon" href="#/pos" data-q="soon"><b class="num">${soon.length + todayList.length}</b><span>Due Soon · ใกล้กำหนด</span></a>
    <a class="kpi k-over" href="#/pos" data-q="overdue"><b class="num">${over.length}</b><span>Overdue · เลยกำหนด</span></a>
    <a class="kpi k-ship" href="#/pos" data-q="shipped"><b class="num">${shipped.length}</b><span>Shipped · ส่งแล้ว</span></a>
  </div>
  <div class="dash">
    <div class="stack">
      <div class="card today-card"><div class="card-head"><h2>🚚 ต้องส่งวันนี้ (${todayList.length})</h2></div>${list(todayList, "วันนี้ไม่มี PO ที่ต้องส่ง")}</div>
      <div class="card"><div class="card-head"><h2 class="u-overdue">เลยกำหนดส่ง (${over.length})</h2></div>${list(over, "ไม่มี PO ที่เลยกำหนด 👍")}</div>
    </div>
    <div class="stack">
      <div class="card"><div class="card-head"><h2 class="u-soon">ใกล้กำหนดส่ง (${soon.length})</h2></div>${list(soon, "ไม่มี PO ที่ใกล้กำหนด")}</div>
      <div class="card"><div class="card-head"><h2>ถัดไป</h2><a href="#/pos" class="btn btn-ghost btn-sm" data-q="open">ดูทั้งหมด</a></div>${list(upcoming, "ไม่มี PO ที่รอส่ง")}</div>
    </div>
  </div>`;
  $$("[data-q]", m).forEach(a => a.addEventListener("click", () => { S.filter = { q: "", customer: "", person: "", status: "", from: "", to: "", quick: a.dataset.q }; }));
  $("#refreshBtn").onclick = refresh;
}
async function refresh() { loading(true, "กำลังรีเฟรช…"); try { await reload(); route(); } catch (e) { toast(e.message, true); } loading(false); }

/* ---------- list ---------- */
function filtered() {
  const f = S.filter, t = todayYmd(), q = f.q.trim().toLowerCase();
  let arr = S.data.pos.filter(p => {
    const u = urgency(p);
    if (f.quick === "open" && CLOSED[p.status]) return false;
    if (f.quick === "soon" && !(u === "soon" || u === "today")) return false;
    if (f.quick === "overdue" && u !== "overdue") return false;
    if (f.quick === "today" && !(p.deliveryDate === t && !CLOSED[p.status])) return false;
    if (f.quick === "shipped" && p.status !== "shipped") return false;
    if (f.customer && p.customerId !== f.customer) return false;
    if (f.person && p.responsibleId !== f.person) return false;
    if (f.status && p.status !== f.status) return false;
    if (f.from && p.deliveryDate < f.from) return false;
    if (f.to && p.deliveryDate > f.to) return false;
    if (q && !(`${p.poNumber} ${p.customer} ${itemsLine(p)} ${p.responsible} ${p.remark}`.toLowerCase().includes(q))) return false;
    return true;
  });
  const { key, dir } = S.sort;
  arr.sort((a, b) => String(a[key] || "").localeCompare(String(b[key] || ""), "th", { numeric: true }) * dir || a.deliveryDate.localeCompare(b.deliveryDate));
  return arr;
}
function renderList(m) {
  const f = S.filter, d = S.data;
  const opt = (arr, sel, all) => `<option value="">${all}</option>` + arr.map(x => `<option value="${esc(x.id)}" ${x.id === sel ? "selected" : ""}>${esc(x.name || x.label)}</option>`).join("");
  m.innerHTML = `
  <div class="page-head"><h2>รายการ PO</h2><div class="row"><button class="btn btn-ghost btn-sm" id="csvBtn">ดาวน์โหลด CSV</button><button class="btn btn-ghost btn-sm" id="refreshBtn">รีเฟรช</button></div></div>
  <div class="chips" id="quick">${[["open", "ยังไม่เสร็จ"], ["today", "ส่งวันนี้"], ["soon", "ใกล้กำหนด"], ["overdue", "เลยกำหนด"], ["shipped", "ส่งแล้ว"], ["all", "ทั้งหมด"]]
    .map(([k, l]) => `<button class="fchip ${f.quick === k ? "on" : ""}" data-k="${k}">${l}</button>`).join("")}</div>
  <div class="filters">
    <div class="fsearch"><label class="lb" for="fq">ค้นหา (เลข PO, สินค้า, หมายเหตุ)</label><input class="inp" id="fq" value="${esc(f.q)}" placeholder="พิมพ์เพื่อค้นหา…" type="search"></div>
    <div><label class="lb" for="fc">ลูกค้า</label><select class="inp" id="fc">${opt(d.customers, f.customer, "ทุกลูกค้า")}</select></div>
    <div><label class="lb" for="fp">ผู้รับผิดชอบ</label><select class="inp" id="fp">${opt(d.people, f.person, "ทุกคน")}</select></div>
    <div><label class="lb" for="fs">สถานะ</label><select class="inp" id="fs">${opt(d.statuses.map(s => ({ id: s.id, name: ST_SHORT[s.id] })), f.status, "ทุกสถานะ")}</select></div>
    <div><label class="lb" for="ff">กำหนดส่งตั้งแต่</label><input class="inp" type="date" id="ff" value="${esc(f.from)}"></div>
    <div><label class="lb" for="ft">ถึง</label><input class="inp" type="date" id="ft" value="${esc(f.to)}"></div>
  </div>
  <div id="listOut"></div>`;
  const out = $("#listOut");
  const draw = () => {
    const arr = filtered(), pc = d.photoCounts || {};
    const th = (k, l) => `<th class="sort ${S.sort.key === k ? (S.sort.dir > 0 ? "asc" : "desc") : ""}" data-s="${k}">${l}</th>`;
    out.innerHTML = !arr.length ? `<div class="card empty">ไม่พบ PO ตามเงื่อนไข${isRole("staff") ? ` · <a href="#/new">เพิ่ม PO ใหม่</a>` : ""}</div>` : `
    <p class="hint" style="margin-bottom:8px">พบ ${arr.length} รายการ</p>
    <div class="tablewrap respond"><table class="t"><thead><tr>${th("deliveryDate", "กำหนดส่ง")}<th>เหลือ</th>${th("customer", "ลูกค้า")}${th("poNumber", "เลขที่ PO")}<th>สินค้า</th>${th("responsible", "ผู้รับผิดชอบ")}${th("status", "สถานะ")}<th>ไฟล์</th></tr></thead>
    <tbody>${arr.map(p => `<tr class="click u-${urgency(p)}" data-id="${esc(p.id)}"><td class="num">${thDate(p.deliveryDate, true)}${p.deliveryTime ? `<br><small class="muted">${esc(p.deliveryTime)}</small>` : ""}</td><td>${dueText(p)}</td>
      <td>${esc(p.customer)}</td><td><b>${esc(p.poNumber)}</b></td><td class="prod">${esc(itemsLine(p))}</td><td>${esc(p.responsible || "-")}</td><td>${chip(p.status)}</td>
      <td class="muted num">${pc[p.id] ? `📷${pc[p.id].photo} 📄${pc[p.id].po}` : "-"}</td></tr>`).join("")}</tbody></table></div>
    <div class="pocards">${arr.map(p => `<a class="pocard u-${urgency(p)}" href="#/po/${encodeURIComponent(p.id)}"><div class="l1"><b>${esc(p.customer)} · ${esc(p.poNumber)}</b>${chip(p.status)}</div>
      <div class="l1" style="margin-top:4px"><span class="num">ส่ง ${thDate(p.deliveryDate, true)}${p.deliveryTime ? " " + esc(p.deliveryTime) : ""}</span>${dueText(p)}</div>
      <div class="l2">${esc(itemsLine(p))}</div><div class="l2">ผู้รับผิดชอบ: ${esc(p.responsible || "-")}</div></a>`).join("")}</div>`;
    $$("tr[data-id]", out).forEach(tr => tr.onclick = () => location.hash = "#/po/" + encodeURIComponent(tr.dataset.id));
    $$("th[data-s]", out).forEach(h => h.onclick = () => { S.sort = { key: h.dataset.s, dir: S.sort.key === h.dataset.s ? -S.sort.dir : 1 }; draw(); });
  };
  $$("#quick .fchip").forEach(b => b.onclick = () => { S.filter.quick = b.dataset.k; $$("#quick .fchip").forEach(x => x.classList.toggle("on", x === b)); draw(); });
  [["#fq", "q"], ["#fc", "customer"], ["#fp", "person"], ["#fs", "status"], ["#ff", "from"], ["#ft", "to"]].forEach(([sel, k]) => $(sel).addEventListener("input", e => { S.filter[k] = e.target.value; draw(); }));
  $("#refreshBtn").onclick = refresh;
  $("#csvBtn").onclick = () => downloadCsv(filtered());
  draw();
}
function downloadCsv(arr) {
  const rows = [["ลูกค้า", "เลขที่ PO", "วันที่ PO", "กำหนดส่ง", "เวลาส่ง", "สินค้า", "ผู้รับผิดชอบ", "สถานะ", "หมายเหตุ"]]
    .concat(arr.map(p => [p.customer, p.poNumber, p.poDate, p.deliveryDate, p.deliveryTime, itemsLine(p), p.responsible, ST_SHORT[p.status], p.remark]));
  const csv = "﻿" + rows.map(r => r.map(v => `"${String(v == null ? "" : v).replace(/"/g, '""')}"`).join(",")).join("\r\n");
  const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" })); a.download = `PO-${todayYmd()}.csv`; a.click();
}

/* ---------- PO form ---------- */
let pendingUploads = [];
function renderForm(m, id) {
  if (!isRole("staff")) { m.innerHTML = `<div class="card empty">สิทธิ์ของคุณดูได้อย่างเดียว</div>`; return; }
  const d = S.data;
  const p = id ? d.pos.find(x => x.id === id) : null;
  if (id && !p) { m.innerHTML = `<div class="card empty">ไม่พบ PO นี้</div>`; return; }
  pendingUploads = [];
  const v = p || { customerId: "", poNumber: "", poDate: todayYmd(), deliveryDate: "", deliveryTime: "", items: [{ product: "", qty: "", unit: "" }], responsibleId: "", recipients: "", remark: "" };
  const custOpts = d.customers.filter(c => c.active || c.id === v.customerId).map(c => `<option value="${esc(c.id)}" ${c.id === v.customerId ? "selected" : ""}>${esc(c.name)}</option>`).join("");
  const pplOpts = d.people.filter(c => c.active || c.id === v.responsibleId).map(c => `<option value="${esc(c.id)}" ${c.id === v.responsibleId ? "selected" : ""}>${esc(c.name)}</option>`).join("");
  m.innerHTML = `
  <div class="page-head"><div><a href="${p ? "#/po/" + encodeURIComponent(p.id) : "#/pos"}">← กลับ</a><h2>${p ? "แก้ไข PO " + esc(p.poNumber) : "Add New PO – เพิ่ม PO ใหม่"}</h2></div></div>
  <form id="poForm" class="stack" novalidate>
    <div class="card"><div class="card-head"><h2>ข้อมูล PO</h2></div>
      <div class="grid2">
        <div><label class="lb" for="f_cust">ลูกค้า <span class="req">*</span></label><select class="inp" id="f_cust" required><option value="">— เลือกลูกค้า —</option>${custOpts}</select></div>
        <div><label class="lb" for="f_no">เลขที่ PO <span class="req">*</span></label><input class="inp" id="f_no" value="${esc(v.poNumber)}" required autocomplete="off"></div>
        <div><label class="lb" for="f_podate">วันที่ออก PO</label><input class="inp" type="date" id="f_podate" value="${esc(v.poDate)}"></div>
        <div class="grid2" style="gap:0 10px"><div><label class="lb" for="f_due">กำหนดส่ง <span class="req">*</span></label><input class="inp" type="date" id="f_due" value="${esc(v.deliveryDate)}" required></div>
          <div><label class="lb" for="f_time">เวลาส่ง (ถ้ามี)</label><input class="inp" type="time" id="f_time" value="${esc(v.deliveryTime)}"></div></div>
      </div>
      ${p ? `<p class="hint" id="dueHint"></p>` : ""}
    </div>
    <div class="card"><div class="card-head"><h2>รายการสินค้า</h2><button type="button" class="btn btn-ghost btn-sm" id="addItem">+ เพิ่มรายการ</button></div>
      <div class="itemrow hint" style="margin:0 0 4px"><span>สินค้า</span><span>จำนวน</span><span>หน่วย</span><span></span></div>
      <div class="items" id="items"></div>
    </div>
    <div class="card"><div class="card-head"><h2>ผู้รับผิดชอบและการแจ้งเตือน</h2></div>
      <div class="grid2">
        <div><label class="lb" for="f_resp">ผู้รับผิดชอบ</label><select class="inp" id="f_resp"><option value="">— เลือก —</option>${pplOpts}</select>
          ${d.people.length ? "" : `<p class="hint">ยังไม่มีรายชื่อ ${isRole("admin") ? `<a href="#/settings">เพิ่มที่หน้าตั้งค่า</a>` : "ให้ผู้ดูแลเพิ่มที่หน้าตั้งค่า"}</p>`}</div>
        <div><label class="lb" for="f_rcp">Email ผู้รับแจ้งเตือน <span class="req">*</span></label><textarea class="inp" id="f_rcp" rows="2" placeholder="คั่นด้วย , หรือขึ้นบรรทัดใหม่">${esc(v.recipients)}</textarea>
          <p class="hint">เลือกลูกค้า/ผู้รับผิดชอบแล้ว ระบบจะเติม Email ที่ตั้งไว้ให้อัตโนมัติ</p></div>
        <div class="full"><label class="lb" for="f_rm">หมายเหตุ</label><textarea class="inp" id="f_rm" rows="2">${esc(v.remark)}</textarea></div>
      </div>
    </div>
    ${p ? "" : `<div class="card"><div class="card-head"><h2>แนบไฟล์ PO และรูปถ่าย</h2></div>
      <div class="row"><button type="button" class="btn btn-ghost" id="pickPo">📄 แนบไฟล์ PO (PDF/รูป)</button><button type="button" class="btn btn-ghost" id="pickCam">📷 ถ่ายรูป</button><button type="button" class="btn btn-ghost" id="pickPh">🖼 เลือกรูปจากเครื่อง</button></div>
      <ul class="files" id="pendList" style="margin-top:10px"></ul><p class="hint">ไฟล์จะอัปโหลดหลังกดบันทึก รูปจะถูกย่อและประทับวันเวลาอัตโนมัติ</p></div>`}
    <p class="err" id="formErr" role="alert"></p>
    <div class="acts" style="justify-content:flex-start"><button class="btn btn-primary" id="saveBtn">${p ? "บันทึกการแก้ไข" : "บันทึก PO"}</button><a class="btn btn-ghost" href="${p ? "#/po/" + encodeURIComponent(p.id) : "#/pos"}">ยกเลิก</a></div>
  </form>`;
  const itemsEl = $("#items");
  const addRow = (it = { product: "", qty: "", unit: "" }) => {
    const r = document.createElement("div"); r.className = "itemrow";
    r.innerHTML = `<input class="inp i-p" placeholder="ชื่อสินค้า" value="${esc(it.product)}" aria-label="สินค้า"><input class="inp i-q num" inputmode="decimal" placeholder="0" value="${esc(it.qty)}" aria-label="จำนวน"><input class="inp i-u" placeholder="กล่อง" value="${esc(it.unit)}" aria-label="หน่วย" list="unitList"><button type="button" class="icon-btn" aria-label="ลบรายการ">✕</button>`;
    r.querySelector("button").onclick = () => { if ($$(".itemrow", itemsEl).length > 1) r.remove(); else r.querySelectorAll("input").forEach(i => i.value = ""); };
    itemsEl.appendChild(r);
  };
  (v.items && v.items.length ? v.items : [{}]).forEach(addRow);
  if (!$("#unitList")) document.body.insertAdjacentHTML("beforeend", `<datalist id="unitList">${["กล่อง", "แพ็ค", "ซอง", "ลัง", "ชิ้น", "กก.", "ถุง"].map(u => `<option value="${u}">`).join("")}</datalist>`);
  $("#addItem").onclick = () => { addRow(); $$(".i-p", itemsEl).pop().focus(); };
  const fillEmails = list => { const cur = $("#f_rcp").value.split(/[,;\s]+/).filter(Boolean); list.split(/[,;\s]+/).filter(Boolean).forEach(e => { if (!cur.includes(e)) cur.push(e); }); $("#f_rcp").value = cur.join(", "); };
  $("#f_cust").onchange = e => { const c = d.customers.find(x => x.id === e.target.value); if (c && c.emails) fillEmails(c.emails); };
  $("#f_resp").onchange = e => { const c = d.people.find(x => x.id === e.target.value); if (c && c.email) fillEmails(c.email); };
  if (p) $("#f_due").addEventListener("change", () => { $("#dueHint").textContent = $("#f_due").value !== p.deliveryDate ? "เปลี่ยนกำหนดส่ง: ระบบจะยกเลิกรอบแจ้งเตือนเดิมที่ยังไม่ส่ง และคำนวณรอบใหม่ตามวันใหม่ให้อัตโนมัติ" : ""; });
  if (!p) {
    const drawPend = () => { $("#pendList").innerHTML = pendingUploads.map((u, i) => `<li><span class="ftype ${u.kind === "photo" ? "img" : ""}">${u.kind === "photo" ? "รูป" : "PO"}</span><span class="fn">${esc(u.name)}</span><button type="button" class="btn btn-ghost btn-sm" data-i="${i}">ลบ</button></li>`).join(""); $$("#pendList [data-i]").forEach(b => b.onclick = () => { pendingUploads.splice(+b.dataset.i, 1); drawPend(); }); };
    photoTarget = async files => { for (const f of files) { try { const ph = await processPhoto(f, $("#f_no").value); pendingUploads.push({ kind: "photo", name: ph.name, data: ph.dataUrl }); } catch (e) { toast("เปิดรูปไม่ได้", true); } } drawPend(); };
    poFileTarget = async files => { for (const f of files) { try { pendingUploads.push(await readPoFile(f)); } catch (e) { toast(e.message, true); } } drawPend(); };
    $("#pickPo").onclick = () => $("#poFileInput").click();
    $("#pickPh").onclick = () => $("#phInput").click();
    $("#pickCam").onclick = () => takePhoto();
  }
  $("#poForm").onsubmit = async e => {
    e.preventDefault();
    const items = $$(".itemrow", itemsEl).map(r => ({ product: r.querySelector(".i-p").value.trim(), qty: r.querySelector(".i-q").value.trim(), unit: r.querySelector(".i-u").value.trim() })).filter(i => i.product);
    const po = { id: p && p.id, version: p && p.version, customerId: $("#f_cust").value, poNumber: $("#f_no").value.trim(), poDate: $("#f_podate").value, deliveryDate: $("#f_due").value,
      deliveryTime: $("#f_time").value, items, responsibleId: $("#f_resp").value, recipients: $("#f_rcp").value, remark: $("#f_rm").value.trim() };
    const err = !po.customerId ? "กรุณาเลือกลูกค้า" : !po.poNumber ? "กรุณาใส่เลขที่ PO" : !po.deliveryDate ? "กรุณาใส่วันกำหนดส่ง" : !items.length ? "กรุณาใส่รายการสินค้าอย่างน้อย 1 รายการ" : !po.recipients.trim() ? "กรุณาใส่ Email ผู้รับแจ้งเตือน" : "";
    $("#formErr").textContent = err; if (err) return;
    if (!p && po.deliveryDate < todayYmd() && !(await confirmBox("กำหนดส่งเป็นวันที่ผ่านมาแล้ว", `วันกำหนดส่ง ${thDate(po.deliveryDate)} ผ่านมาแล้ว ระบบจะไม่ส่งแจ้งเตือนให้ PO นี้ ต้องการบันทึกต่อหรือไม่?`, "บันทึกต่อ")))
      return;
    $("#saveBtn").disabled = true; loading(true, "กำลังบันทึก PO…");
    try {
      const r = await api("savePO", { po });
      const saved = r.po;
      for (let i = 0; i < pendingUploads.length; i++) {
        loading(true, `กำลังอัปโหลดไฟล์ ${i + 1}/${pendingUploads.length}…`);
        try { await api("uploadFile", Object.assign({ poId: saved.id }, pendingUploads[i])); } catch (e2) { toast("อัปโหลด " + pendingUploads[i].name + " ไม่สำเร็จ: " + e2.message, true); }
      }
      pendingUploads = [];
      await reload();
      toast(p ? "บันทึกการแก้ไขแล้ว" : "บันทึก PO แล้ว");
      location.hash = "#/po/" + encodeURIComponent(saved.id);
    } catch (e3) { $("#formErr").textContent = e3.message; }
    finally { loading(false); const b = $("#saveBtn"); if (b) b.disabled = false; }
  };
}

/* ---------- PO detail ---------- */
async function renderDetail(m, id) {
  const base = S.data.pos.find(p => p.id === id);
  m.innerHTML = `<div class="card empty">กำลังโหลด PO…</div>`;
  let det;
  try { det = await api("getPO", { id }); } catch (e) { m.innerHTML = `<div class="card empty">${esc(e.message)} · <a href="#/pos">กลับไปรายการ PO</a></div>`; return; }
  if (location.hash.indexOf(encodeURIComponent(id)) < 0) return;
  const p = det.po;
  const i = S.data.pos.findIndex(x => x.id === id); if (i >= 0) S.data.pos[i] = p; else S.data.pos.push(p);
  const photos = det.files.filter(f => f.kind === "photo"), poFiles = det.files.filter(f => f.kind !== "photo");
  const canEdit = isRole("staff");
  const RS = { sent: "ส่งแล้ว", scheduled: "รอส่ง", failed: "ส่งไม่สำเร็จ", sending: "กำลังส่ง", missed: "ข้าม (เลยวันแล้ว)", stopped: "หยุดแจ้ง (ปิด PO)", cancelled: "ยกเลิก", skipped: "ข้าม" };
  m.innerHTML = `
  <div class="page-head"><div><a href="#/pos">← รายการ PO</a><h2>${esc(p.customer)} · PO ${esc(p.poNumber)}</h2><div class="row" style="margin-top:6px">${chip(p.status)} ${dueText(p)}</div></div>
    ${canEdit ? `<div class="row"><a class="btn btn-ghost" href="#/edit/${encodeURIComponent(p.id)}">แก้ไข PO</a>${isRole("admin") ? `<button class="btn btn-danger" id="delPo">ลบ</button>` : ""}</div>` : ""}</div>
  <div class="detail">
    <div class="stack">
      ${canEdit ? `<div class="card"><div class="card-head"><h2>เปลี่ยนสถานะ</h2></div><div class="statusbar">${S.data.statuses.map(s => `<button class="stbtn chip st-${s.id} ${p.status === s.id ? "on" : ""}" data-st="${s.id}">${esc(ST_SHORT[s.id])}</button>`).join("")}</div>
        <p class="hint">เมื่อเปลี่ยนเป็น Shipped หรือ Cancelled ระบบจะหยุดแจ้งเตือน PO นี้ทันที</p></div>` : ""}
      <div class="card"><div class="card-head"><h2>รายละเอียด</h2></div>
        <dl class="kv"><dt>ลูกค้า</dt><dd>${esc(p.customer)}</dd><dt>เลขที่ PO</dt><dd>${esc(p.poNumber)}</dd><dt>วันที่ออก PO</dt><dd>${thDate(p.poDate)}</dd>
        <dt>กำหนดส่ง</dt><dd><b>${thDate(p.deliveryDate)}</b>${p.deliveryTime ? " เวลา " + esc(p.deliveryTime) : ""}</dd><dt>ผู้รับผิดชอบ</dt><dd>${esc(p.responsible || "-")}</dd>
        <dt>Email แจ้งเตือน</dt><dd>${esc(p.recipients)}</dd><dt>หมายเหตุ</dt><dd>${esc(p.remark || "-")}</dd>
        <dt>สร้างโดย</dt><dd>${esc(p.createdBy)} · ${thDateTime(p.createdAt)}</dd>${p.shippedAt ? `<dt>จัดส่งเมื่อ</dt><dd>${thDateTime(p.shippedAt)}</dd>` : ""}</dl>
        <h3 style="margin:16px 0 8px;font-size:1rem">รายการสินค้า</h3>
        <div class="tablewrap"><table class="t"><thead><tr><th>#</th><th>สินค้า</th><th>จำนวน</th><th>หน่วย</th></tr></thead><tbody>${p.items.map((it, k) => `<tr><td>${k + 1}</td><td>${esc(it.product)}</td><td class="num">${esc(it.qty)}</td><td>${esc(it.unit)}</td></tr>`).join("")}</tbody></table></div>
      </div>
      <div class="card"><div class="card-head"><h2>📷 รูปถ่ายตรวจสินค้า (${photos.length})</h2></div>
        <div class="photos" id="photos">${photos.map(f => `<div class="ph" data-fid="${esc(f.id)}"><span class="ld">กำลังโหลด…</span>${canEdit ? `<button class="x" data-del="${esc(f.id)}" aria-label="ลบรูป">✕</button>` : ""}</div>`).join("")}
        ${canEdit ? `<button class="addph" type="button" id="dCam"><span style="font-size:1.6rem">📷</span>ถ่ายรูป</button><button class="addph" type="button" id="dPh"><span style="font-size:1.6rem">🖼</span>เลือกจากเครื่อง</button>${IS_TOUCH && HAS_WEBCAM ? `<button class="addph" type="button" id="dWeb"><span style="font-size:1.6rem">🎥</span>กล้องในเว็บ</button>` : ""}` : ""}</div>
        <p class="hint">รูปจะถูกย่อและประทับเลข PO + วันเวลาที่มุมล่างอัตโนมัติ</p></div>
      <div class="card"><div class="card-head"><h2>📄 ไฟล์ PO (${poFiles.length})</h2>${canEdit ? `<button class="btn btn-ghost btn-sm" id="dPo">+ แนบไฟล์</button>` : ""}</div>
        ${poFiles.length ? `<ul class="files">${poFiles.map(f => `<li><span class="ftype ${/^image/.test(f.mime) ? "img" : ""}">${/pdf/.test(f.mime) ? "PDF" : "รูป"}</span><span class="fn">${esc(f.name)}</span><small class="muted">${thDateTime(f.uploadedAt)}</small>
          <button class="btn btn-ghost btn-sm" data-open="${esc(f.id)}">เปิด</button>${canEdit ? `<button class="btn btn-danger btn-sm" data-del="${esc(f.id)}">ลบ</button>` : ""}</li>`).join("")}</ul>` : `<p class="empty">ยังไม่มีไฟล์ PO</p>`}</div>
    </div>
    <div class="stack">
      <div class="card"><div class="card-head"><h2>🔔 รอบแจ้งเตือน Email</h2></div>
        <ul class="sched">${det.schedule.map(s => `<li><div style="flex:1"><b>${esc(s.type)}</b><br><small class="muted">${thDate(s.dueDate)}${s.sentAt ? " · ส่ง " + thDateTime(s.sentAt) : ""}${s.error ? " · " + esc(s.error) : ""}</small></div><span class="rs rs-${esc(s.state)}">${esc(RS[s.state] || s.state)}</span></li>`).join("")}</ul>
        <p class="hint">ส่งเวลาประมาณ ${esc(S.data.settings.sendHour)}:00 น. ของวันแจ้งเตือน ถึง: ${esc(p.recipients)}</p></div>
      <div class="card"><div class="card-head"><h2>ประวัติการส่ง Email (${det.logs.length})</h2></div>
        ${det.logs.length ? `<ul class="timeline">${det.logs.map(l => `<li><b class="${l.result === "Success" ? "ok-t" : "bad-t"}">${esc(l.result)}</b> · ${esc(l.type)}<small>${thDateTime(l.at)} · ครั้งที่ ${esc(l.attempt)} · ${esc(l.recipients)}</small>${l.error ? `<small class="bad-t">${esc(l.error)}</small>` : ""}</li>`).join("")}</ul>` : `<p class="empty">ยังไม่มีการส่ง</p>`}</div>
      <div class="card"><div class="card-head"><h2>ประวัติการเปลี่ยนแปลง</h2></div>
        ${det.history.length ? `<ul class="timeline">${det.history.map(h => `<li><b>${esc(h.action)}</b>${h.field ? " · " + esc(h.field) : ""}${h.oldValue || h.newValue ? `<small>${h.oldValue ? esc(h.oldValue) + " → " : ""}${esc(h.newValue)}</small>` : ""}<small>${esc(h.user)} · ${thDateTime(h.at)}</small></li>`).join("")}</ul>` : `<p class="empty">-</p>`}</div>
    </div>
  </div>`;
  // load photo thumbnails lazily
  $$(".ph[data-fid]", m).forEach(async el => {
    try { const url = await fileUrl(el.dataset.fid); el.querySelector(".ld").remove(); el.insertAdjacentHTML("afterbegin", `<img src="${url}" alt="รูปถ่ายตรวจสินค้า">`); }
    catch (e) { el.querySelector(".ld").textContent = "โหลดรูปไม่ได้"; }
  });
  m.onclick = async e => {
    const img = e.target.closest(".ph img");
    if (img) { modal(`<div class="lightbox"><img src="${img.src}" alt=""></div><div class="acts"><button class="btn btn-ghost" data-close>ปิด</button></div>`, true); return; }
    const op = e.target.closest("[data-open]");
    if (op) { loading(true, "กำลังเปิดไฟล์…"); try { const url = await fileUrl(op.dataset.open); window.open(url, "_blank"); } catch (er) { toast(er.message, true); } loading(false); return; }
    const del = e.target.closest("[data-del]");
    if (del && await confirmBox("ลบไฟล์นี้?", "ไฟล์จะถูกย้ายไปถังขยะใน Google Drive (กู้คืนได้ภายใน 30 วัน)", "ลบ", true)) {
      loading(true, "กำลังลบ…"); try { await api("deleteFile", { id: del.dataset.del }); toast("ลบแล้ว"); S.data.photoCounts = null; await reload(); route(); } catch (er) { toast(er.message, true); } loading(false); return;
    }
    const st = e.target.closest("[data-st]");
    if (st && st.dataset.st !== p.status) changeStatus(p, st.dataset.st, photos.length);
  };
  const uploadNow = async items => {
    for (let k = 0; k < items.length; k++) {
      loading(true, `กำลังอัปโหลด ${k + 1}/${items.length}…`);
      try { await api("uploadFile", Object.assign({ poId: p.id }, items[k])); } catch (er) { toast("อัปโหลดไม่สำเร็จ: " + er.message, true); }
    }
    loading(false); await reload(); route(); toast("อัปโหลดแล้ว");
  };
  photoTarget = async files => { const arr = []; for (const f of files) { try { const ph = await processPhoto(f, p.poNumber); arr.push({ kind: "photo", name: ph.name, data: ph.dataUrl }); } catch (er) { toast("เปิดรูปไม่ได้", true); } } if (arr.length) uploadNow(arr); };
  poFileTarget = async files => { const arr = []; for (const f of files) { try { arr.push(await readPoFile(f)); } catch (er) { toast(er.message, true); } } if (arr.length) uploadNow(arr); };
  if (canEdit) {
    $("#dCam").onclick = () => takePhoto();
    $("#dPh").onclick = () => $("#phInput").click();
    if ($("#dWeb")) $("#dWeb").onclick = () => openCamera();
    $("#dPo").onclick = () => $("#poFileInput").click();
  }
  if ($("#delPo")) $("#delPo").onclick = async () => {
    if (!(await confirmBox("ลบ PO " + p.poNumber + "?", "PO จะถูกซ่อนจากระบบและหยุดแจ้งเตือน (ผู้ดูแลกู้คืนได้จาก Google Sheet)", "ลบ PO", true))) return;
    loading(true); try { await api("deletePO", { id: p.id }); await reload(); location.hash = "#/pos"; toast("ลบ PO แล้ว"); } catch (er) { toast(er.message, true); } loading(false);
  };
  void base;
}
async function changeStatus(p, st, nPhotos) {
  let note = "";
  if (st === "shipped" && !nPhotos) {
    const must = String(S.data.settings.requirePhotoOnShip) === "true";
    if (must) { toast("ต้องแนบรูปถ่ายอย่างน้อย 1 รูปก่อนเปลี่ยนเป็น Shipped", true); return; }
    if (!(await confirmBox("ยังไม่มีรูปถ่ายตรวจสินค้า", "แนะนำให้ถ่ายรูปสินค้าก่อนจัดส่ง ต้องการเปลี่ยนเป็น Shipped เลยหรือไม่?", "เปลี่ยนเป็น Shipped"))) return;
  } else if (st === "cancelled" || st === "delayed") {
    const ok = await new Promise(res => {
      modal(`<h2>เปลี่ยนเป็น ${esc(ST_SHORT[st])}</h2><label class="lb" for="stNote">เหตุผล / หมายเหตุ</label><textarea class="inp" id="stNote" rows="3"></textarea>
        <div class="acts"><button class="btn btn-ghost" id="nNo">ยกเลิก</button><button class="btn btn-primary" id="nYes">ยืนยัน</button></div>`);
      $("#nNo").onclick = () => { closeModal(); res(false); };
      $("#nYes").onclick = () => { note = $("#stNote").value.trim(); closeModal(); res(true); };
    });
    if (!ok) return;
  }
  loading(true, "กำลังเปลี่ยนสถานะ…");
  try { await api("setStatus", { id: p.id, status: st, version: p.version, note }); await reload(); route(); toast("เปลี่ยนสถานะเป็น " + ST_SHORT[st]); }
  catch (e) { toast(e.message, true); }
  loading(false);
}
async function fileUrl(id) {
  if (S.cache[id]) return S.cache[id];
  const r = await api("fileData", { id });
  const bin = atob(r.data), arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return (S.cache[id] = URL.createObjectURL(new Blob([arr], { type: r.mime })));
}

/* ---------- photos & files ---------- */
let photoTarget = null, poFileTarget = null, camStream = null;
function takePhoto() { if (!IS_TOUCH && HAS_WEBCAM) openCamera(); else $("#camInput").click(); }
$("#camInput").addEventListener("change", e => { if (photoTarget && e.target.files.length) photoTarget(Array.from(e.target.files)); e.target.value = ""; });
$("#phInput").addEventListener("change", e => { if (photoTarget && e.target.files.length) photoTarget(Array.from(e.target.files).filter(f => /^image\//.test(f.type) || /\.(jpe?g|png|heic|webp)$/i.test(f.name))); e.target.value = ""; });
$("#poFileInput").addEventListener("change", e => { if (poFileTarget && e.target.files.length) poFileTarget(Array.from(e.target.files)); e.target.value = ""; });
function loadImage(file) { return new Promise((res, rej) => { const u = URL.createObjectURL(file); const im = new Image(); im.onload = () => { res(im); URL.revokeObjectURL(u); }; im.onerror = () => { rej(new Error("อ่านรูปไม่ได้")); URL.revokeObjectURL(u); }; im.src = u; }); }
async function processPhoto(file, poNumber) {
  const im = await loadImage(file);
  const max = 1600, r = Math.min(1, max / Math.max(im.naturalWidth, im.naturalHeight));
  const w = Math.round(im.naturalWidth * r), h = Math.round(im.naturalHeight * r);
  const c = document.createElement("canvas"); c.width = w; c.height = h;
  const x = c.getContext("2d"); x.drawImage(im, 0, 0, w, h);
  const d = new Date(); const fs = Math.max(16, Math.round(w / 38));
  const stamp = new Intl.DateTimeFormat("th-TH", { timeZone: TZ, dateStyle: "short", timeStyle: "medium" }).format(d);
  const text = `${poNumber ? "PO " + poNumber + " · " : ""}${stamp}`;
  x.font = `600 ${fs}px "IBM Plex Sans Thai", sans-serif`;
  const tw = x.measureText(text).width, pad = fs * .6;
  x.fillStyle = "rgba(11,79,58,.78)"; x.fillRect(w - tw - pad * 3, h - fs - pad * 3, tw + pad * 2, fs + pad * 2);
  x.fillStyle = "#fff"; x.textBaseline = "middle"; x.fillText(text, w - tw - pad * 2, h - fs / 2 - pad * 2);
  const dataUrl = c.toDataURL("image/jpeg", .82);
  const ts = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }).format(d).replace(/[^0-9]/g, "");
  return { dataUrl, name: `photo-${(poNumber || "po").replace(/[^\w-]/g, "_")}-${ts}.jpg` };
}
async function readPoFile(f) {
  if (f.size > 15 * 1024 * 1024) throw new Error(`${f.name} ใหญ่เกิน 15 MB`);
  if (!/pdf|image/.test(f.type) && !/\.(pdf|jpe?g|png)$/i.test(f.name)) throw new Error(`${f.name}: รองรับเฉพาะ PDF หรือรูปภาพ`);
  if (/^image\//.test(f.type) && f.size > 1.5 * 1024 * 1024) { // compress big images
    const im = await loadImage(f); const r = Math.min(1, 2200 / Math.max(im.naturalWidth, im.naturalHeight));
    const c = document.createElement("canvas"); c.width = Math.round(im.naturalWidth * r); c.height = Math.round(im.naturalHeight * r);
    c.getContext("2d").drawImage(im, 0, 0, c.width, c.height);
    return { kind: "po", name: f.name.replace(/\.\w+$/, "") + ".jpg", data: c.toDataURL("image/jpeg", .85) };
  }
  const data = await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = () => rej(new Error("อ่านไฟล์ไม่ได้")); fr.readAsDataURL(f); });
  return { kind: "po", name: f.name, data: f.type ? data : data.replace(/^data:[^;]*;/, "data:application/pdf;") };
}
let camFacing = "environment";
async function openCamera() {
  const shots = [];
  modal(`<h2>ถ่ายรูปตรวจสินค้า</h2><div class="cam"><video id="camVideo" autoplay playsinline muted></video><div class="flash" id="camFlash"></div></div>
    <p class="hint" id="camMsg" style="margin-top:8px">กำลังเปิดกล้อง… ถ้าเบราว์เซอร์ถาม ให้กด “อนุญาต”</p>
    <div class="camacts"><button class="btn btn-ghost" type="button" id="camFlip" hidden>สลับกล้อง</button>
    <button class="shutter" type="button" id="camSnap" aria-label="ถ่ายรูป" disabled></button>
    <button class="btn btn-primary" type="button" id="camDone">เสร็จ</button></div>`);
  $("#camSnap").onclick = async () => {
    const v = $("#camVideo"); if (!v || !v.videoWidth) return;
    const c = document.createElement("canvas"); c.width = v.videoWidth; c.height = v.videoHeight; c.getContext("2d").drawImage(v, 0, 0);
    const f = $("#camFlash"); f.classList.add("on"); setTimeout(() => f.classList.remove("on"), 30);
    shots.push(await new Promise(r => c.toBlob(r, "image/jpeg", .92)));
    $("#camMsg").textContent = `ถ่ายแล้ว ${shots.length} รูป ถ่ายต่อได้ หรือกด “เสร็จ”`;
  };
  $("#camDone").onclick = () => { closeModal(); if (shots.length && photoTarget) photoTarget(shots); };
  $("#camFlip").onclick = () => { camFacing = camFacing === "environment" ? "user" : "environment"; startCamera(); };
  await startCamera();
}
async function startCamera() {
  stopCamera();
  const msg = $("#camMsg");
  try {
    camStream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: camFacing }, width: { ideal: 1920 }, height: { ideal: 1440 } } });
    const v = $("#camVideo"); if (!v) { stopCamera(); return; }
    v.srcObject = camStream; await v.play().catch(() => {});
    $("#camSnap").disabled = false; msg.textContent = "กดปุ่มวงกลมเพื่อถ่าย";
    try { const cams = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === "videoinput"); $("#camFlip").hidden = cams.length < 2; } catch (e) {}
  } catch (err) {
    const n = err && err.name;
    msg.textContent = n === "NotAllowedError" || n === "SecurityError" ? "เบราว์เซอร์ไม่ได้อนุญาตให้ใช้กล้อง: กดไอคอนแม่กุญแจ/กล้องที่แถบที่อยู่ แล้วเลือก “อนุญาต”"
      : n === "NotFoundError" || n === "OverconstrainedError" ? "ไม่พบกล้องในเครื่องนี้ ใช้ปุ่ม “เลือกจากเครื่อง” แทน"
      : n === "NotReadableError" ? "กล้องถูกโปรแกรมอื่นใช้อยู่ ปิดโปรแกรมนั้นแล้วลองใหม่" : "เปิดกล้องไม่ได้ (" + (n || err) + ")";
    msg.classList.add("warnhint");
  }
}
function stopCamera() { if (camStream) { camStream.getTracks().forEach(t => t.stop()); camStream = null; } }
document.addEventListener("visibilitychange", () => { if (document.hidden && camStream) closeModal(); });

/* ---------- logs ---------- */
async function renderLogs(m) {
  m.innerHTML = `<div class="page-head"><div><h2>ประวัติการแจ้งเตือน</h2><p class="hint">ทุกครั้งที่ระบบส่ง Email แจ้งเตือน (ล่าสุด 500 รายการ)</p></div>
    <div class="row">${isRole("admin") ? `<button class="btn btn-ghost btn-sm" id="runNow">ตรวจและส่งตอนนี้</button>` : ""}<button class="btn btn-ghost btn-sm" id="refreshLogs">รีเฟรช</button></div></div>
    <div class="chips" id="lq">${[["", "ทั้งหมด"], ["Success", "สำเร็จ"], ["Failed", "ไม่สำเร็จ"]].map(([k, l], i) => `<button class="fchip ${i ? "" : "on"}" data-k="${k}">${l}</button>`).join("")}</div>
    <div id="logOut"><div class="card empty">กำลังโหลด…</div></div>`;
  let logs = [], fk = "";
  const sentKeys = new Set();
  const draw = () => {
    const arr = logs.filter(l => !fk || l.result === fk);
    $("#logOut").innerHTML = !arr.length ? `<div class="card empty">ยังไม่มีประวัติการแจ้งเตือน</div>` : `<div class="tablewrap"><table class="t"><thead><tr><th>วันเวลาที่ส่ง</th><th>PO</th><th>ลูกค้า</th><th>ประเภท</th><th>ผู้รับ</th><th>ผล</th><th>ครั้งที่ / โดย</th><th></th></tr></thead><tbody>
      ${arr.map(l => `<tr><td class="num">${thDateTime(l.at)}</td><td>${l.poId ? `<a href="#/po/${encodeURIComponent(l.poId)}">${esc(l.poNumber)}</a>` : "-"}</td><td>${esc(l.customer || "-")}</td><td>${esc(l.type)}</td><td class="prod">${esc(l.recipients)}</td>
        <td><b class="${l.result === "Success" ? "ok-t" : "bad-t"}">${esc(l.result)}</b>${l.error ? `<br><small class="bad-t">${esc(l.error)}</small>` : ""}</td><td class="muted">${esc(l.attempt)} · ${esc(l.trigger)}</td>
        <td>${l.result === "Failed" && l.reminderKey && !sentKeys.has(l.reminderKey) && isRole("admin") ? `<button class="btn btn-ghost btn-sm" data-retry="${esc(l.reminderKey)}">ส่งใหม่</button>` : ""}</td></tr>`).join("")}</tbody></table></div>`;
    $$("[data-retry]").forEach(b => b.onclick = async () => {
      b.disabled = true; loading(true, "กำลังส่งใหม่…");
      try { const r = await api("retryLog", { reminderKey: b.dataset.retry }); toast(r.result === "sent" ? "ส่งใหม่สำเร็จ" : "ส่งไม่สำเร็จอีกครั้ง ดูรายละเอียดในตาราง", r.result !== "sent"); await load(); } catch (e) { toast(e.message, true); }
      loading(false);
    });
  };
  const load = async () => {
    try { logs = (await api("logs")).logs; sentKeys.clear(); logs.forEach(l => { if (l.result === "Success" && l.reminderKey) sentKeys.add(l.reminderKey); }); draw(); }
    catch (e) { $("#logOut").innerHTML = `<div class="card empty">${esc(e.message)}</div>`; }
  };
  $$("#lq .fchip").forEach(b => b.onclick = () => { fk = b.dataset.k; $$("#lq .fchip").forEach(x => x.classList.toggle("on", x === b)); draw(); });
  $("#refreshLogs").onclick = load;
  if ($("#runNow")) $("#runNow").onclick = async () => {
    loading(true, "กำลังตรวจ PO และส่งแจ้งเตือน…");
    try { const r = await api("runJobNow"); const x = r.result; toast(x === "busy" ? "ระบบกำลังทำงานอยู่ ลองใหม่อีกครั้ง" : `ส่งสำเร็จ ${x.sent} · ล้มเหลว ${x.failed}`); await load(); await reload(); }
    catch (e) { toast(e.message, true); } loading(false);
  };
  load();
}

/* ---------- settings ---------- */
async function renderSettings(m) {
  const st = S.data.settings;
  m.innerHTML = `<div class="page-head"><h2>ตั้งค่า</h2></div>
  <div class="tabs2" id="stabs">${[["general", "การแจ้งเตือน"], ["customers", "ลูกค้า"], ["people", "ผู้รับผิดชอบ"], ["users", "ผู้ใช้งาน"], ["system", "สถานะระบบ"]].map(([k, l], i) => `<button class="fchip ${i ? "" : "on"}" data-k="${k}">${l}</button>`).join("")}</div>
  <div id="sOut"></div>`;
  const out = $("#sOut");
  const show = k => { $$("#stabs .fchip").forEach(b => b.classList.toggle("on", b.dataset.k === k)); ({ general, customers: () => refList("customers"), people: () => refList("people"), users, system })[k](); };
  $$("#stabs .fchip").forEach(b => b.onclick = () => show(b.dataset.k));
  function general() {
    out.innerHTML = `<form class="card" id="gForm"><div class="card-head"><h2>การแจ้งเตือน Email</h2></div><div class="grid2">
      <div><label class="lb" for="s_off">แจ้งเตือนล่วงหน้ากี่วัน</label><input class="inp" id="s_off" value="${esc(st.reminderOffsets)}"><p class="hint">คั่นด้วย , เช่น 3,1,0 (0 = วันกำหนดส่ง) ลบ 0 ออกถ้าไม่ต้องการแจ้งในวันส่ง</p></div>
      <div><label class="lb" for="s_hour">เวลาที่ส่ง (ชั่วโมง เวลาไทย)</label><select class="inp" id="s_hour">${Array.from({ length: 24 }, (_, h) => `<option value="${h}" ${String(h) === String(st.sendHour) ? "selected" : ""}>${String(h).padStart(2, "0")}:00</option>`).join("")}</select></div>
      <div><label class="lb" for="s_name">ชื่อผู้ส่ง Email</label><input class="inp" id="s_name" value="${esc(st.senderName)}"><p class="hint">ส่งจากบัญชี Google เจ้าของระบบ</p></div>
      <div><label class="lb" for="s_reply">Email สำหรับตอบกลับ (Reply-To)</label><input class="inp" id="s_reply" type="email" value="${esc(st.replyTo)}"></div>
      <div class="full"><label class="lb" for="s_cc">Email ที่ได้รับทุกการแจ้งเตือน (CC)</label><input class="inp" id="s_cc" value="${esc(st.ccAll)}" placeholder="เช่น หัวหน้าทีม คั่นด้วย ,"></div>
      <div><label class="lb" for="s_soon">ถือว่า "ใกล้กำหนด" เมื่อเหลือไม่เกิน (วัน)</label><input class="inp" id="s_soon" type="number" min="1" max="30" value="${esc(st.dueSoonDays)}"></div>
      <div><label class="lb" for="s_url">ลิงก์หน้าเว็บ (ใช้ในปุ่มใน Email)</label><input class="inp" id="s_url" value="${esc(st.appUrl || location.href.replace(/#.*$/, ""))}"></div>
      <div class="full"><label class="row" style="margin-top:12px"><input type="checkbox" id="s_photo" ${String(st.requirePhotoOnShip) === "true" ? "checked" : ""}> บังคับแนบรูปถ่ายอย่างน้อย 1 รูปก่อนเปลี่ยนเป็น Shipped</label></div>
      <div><label class="lb">Timezone</label><input class="inp" value="Asia/Bangkok (UTC+7)" disabled></div>
      <div><label class="lb" for="s_keep">เก็บไฟล์สำรองย้อนหลัง (ชุด)</label><input class="inp" id="s_keep" type="number" min="3" max="365" value="${esc(st.backupKeep)}"></div>
      <div><label class="lb" for="s_gid">Google Client ID (ปุ่มเข้าสู่ระบบด้วย Google)</label><input class="inp" id="s_gid" value="${esc(st.googleClientId)}" placeholder="xxxx.apps.googleusercontent.com"></div>
      <div><label class="lb" for="s_dom">โดเมน Email ที่เข้าด้วย Google ได้</label><input class="inp" id="s_dom" value="${esc(st.allowedDomain)}"></div>
    </div><p class="err" id="gErr"></p><div class="acts" style="justify-content:flex-start"><button class="btn btn-primary">บันทึกการตั้งค่า</button></div>
    <p class="hint">ช่องทางแจ้งเตือนเพิ่มเติม (เช่น LINE) ออกแบบโครงสร้างรองรับไว้แล้ว จะเปิดใช้ในเวอร์ชันถัดไป</p></form>`;
    $("#gForm").onsubmit = async e => {
      e.preventDefault(); $("#gErr").textContent = "";
      try {
        const r = await api("saveSettings", { settings: { reminderOffsets: $("#s_off").value, sendHour: $("#s_hour").value, senderName: $("#s_name").value, replyTo: $("#s_reply").value,
          ccAll: $("#s_cc").value, dueSoonDays: $("#s_soon").value, appUrl: $("#s_url").value.trim(), requirePhotoOnShip: $("#s_photo").checked ? "true" : "false", backupKeep: $("#s_keep").value, googleClientId: $("#s_gid").value.trim(), allowedDomain: $("#s_dom").value.trim() } });
        Object.assign(S.data.settings, r.settings); toast("บันทึกการตั้งค่าแล้ว");
      } catch (er) { $("#gErr").textContent = er.message; }
    };
  }
  function refList(kind) {
    const isC = kind === "customers", list = S.data[kind], action = isC ? "saveCustomer" : "savePerson";
    out.innerHTML = `<div class="card"><div class="card-head"><h2>${isC ? "รายชื่อลูกค้า" : "ผู้รับผิดชอบ"}</h2><button class="btn btn-primary btn-sm" id="rAdd">+ เพิ่ม</button></div>
      ${list.length ? `<div class="tablewrap"><table class="t"><thead><tr><th>ชื่อ</th><th>${isC ? "Email แจ้งเตือนเริ่มต้น" : "Email"}</th><th>สถานะ</th><th></th></tr></thead><tbody>
      ${list.map(x => `<tr><td><b>${esc(x.name)}</b></td><td class="prod">${esc(isC ? x.emails : x.email) || "-"}</td><td>${x.active ? `<span class="ok-t">ใช้งาน</span>` : `<span class="muted">ปิด</span>`}</td><td><button class="btn btn-ghost btn-sm" data-ed="${esc(x.id)}">แก้ไข</button></td></tr>`).join("")}</tbody></table></div>` : `<p class="empty">ยังไม่มีข้อมูล</p>`}
      <p class="hint">${isC ? "Email เริ่มต้นจะถูกเติมให้อัตโนมัติเมื่อเลือกลูกค้าตอนสร้าง PO · เพิ่มลูกค้ารายใหม่ได้ตลอด" : "Email ผู้รับผิดชอบจะถูกเติมในรายชื่อผู้รับแจ้งเตือนอัตโนมัติ"}</p></div>`;
    const edit = x => {
      x = x || { name: "", emails: "", email: "", active: true };
      modal(`<h2>${x.id ? "แก้ไข" : "เพิ่ม"}${isC ? "ลูกค้า" : "ผู้รับผิดชอบ"}</h2><form id="rForm"><label class="lb" for="r_n">ชื่อ</label><input class="inp" id="r_n" value="${esc(x.name)}" required>
        <label class="lb" for="r_e">${isC ? "Email แจ้งเตือนเริ่มต้น (คั่นด้วย ,)" : "Email"}</label><input class="inp" id="r_e" value="${esc(isC ? x.emails : x.email)}">
        <label class="row" style="margin-top:12px"><input type="checkbox" id="r_a" ${x.active ? "checked" : ""}> ใช้งาน</label><p class="err" id="rErr"></p>
        <div class="acts"><button type="button" class="btn btn-ghost" data-close>ยกเลิก</button><button class="btn btn-primary">บันทึก</button></div></form>`);
      $("#rForm").onsubmit = async e => {
        e.preventDefault();
        try { await api(action, { item: { id: x.id, name: $("#r_n").value, emails: $("#r_e").value, email: $("#r_e").value, active: $("#r_a").checked } }); closeModal(); await reload(); refList(kind); toast("บันทึกแล้ว"); }
        catch (er) { $("#rErr").textContent = er.message; }
      };
    };
    $("#rAdd").onclick = () => edit(null);
    $$("[data-ed]", out).forEach(b => b.onclick = () => edit(list.find(x => x.id === b.dataset.ed)));
  }
  async function users() {
    out.innerHTML = `<div class="card empty">กำลังโหลด…</div>`;
    let list = [];
    try { list = (await api("listUsers")).users; } catch (e) { out.innerHTML = `<div class="card empty">${esc(e.message)}</div>`; return; }
    const RL = { admin: "ผู้ดูแล (ทุกอย่าง)", staff: "ทีมงาน (เพิ่ม/แก้ PO)", viewer: "ดูอย่างเดียว" };
    out.innerHTML = `<div class="card"><div class="card-head"><h2>ผู้ใช้งาน</h2><button class="btn btn-primary btn-sm" id="uAdd">+ เพิ่มผู้ใช้</button></div>
      <div class="tablewrap"><table class="t"><thead><tr><th>ชื่อ</th><th>ชื่อผู้ใช้</th><th>สิทธิ์</th><th>เข้าใช้ล่าสุด</th><th></th></tr></thead><tbody>
      ${list.map(u => `<tr><td><b>${esc(u.name)}</b>${u.active ? "" : ` <span class="muted">(ปิด)</span>`}<br><small class="muted">${esc(u.email)}</small></td><td>${esc(u.username)}<br><small class="muted">${u.hasPassword ? "Google + รหัสผ่าน" : "Google"}</small></td><td>${esc(RL[u.role] || u.role)}</td><td class="muted">${thDateTime(u.lastLogin)}</td><td><button class="btn btn-ghost btn-sm" data-u="${esc(u.id)}">แก้ไข</button></td></tr>`).join("")}</tbody></table></div>
      <p class="hint">ทีมงาน @${esc(S.data.settings.allowedDomain || "foodlenoodle.com")} กด "เข้าสู่ระบบด้วย Google" ได้เลย ระบบจะสร้างบัญชีสิทธิ์ทีมงานให้อัตโนมัติ · เพิ่มผู้ใช้ล่วงหน้าด้วย Email เพื่อกำหนดสิทธิ์เองได้ · รหัสผ่านใช้เป็นทางสำรองเท่านั้น</p></div>`;
    const edit = u => {
      const nu = !u; u = u || { username: "", name: "", email: "", role: "staff", active: true };
      modal(`<h2>${nu ? "เพิ่มผู้ใช้" : "แก้ไขผู้ใช้ " + esc(u.username)}</h2><form id="uForm">
        ${nu ? `<label class="lb" for="u_un">ชื่อผู้ใช้ (a-z, 0-9) — เว้นว่าง = ใช้จาก Email</label><input class="inp" id="u_un" autocapitalize="none">` : ""}
        <label class="lb" for="u_n">ชื่อที่แสดง</label><input class="inp" id="u_n" value="${esc(u.name)}" required>
        <label class="lb" for="u_e">Email</label><input class="inp" id="u_e" type="email" value="${esc(u.email)}">
        <label class="lb" for="u_r">สิทธิ์</label><select class="inp" id="u_r">${Object.keys(RL).map(r => `<option value="${r}" ${u.role === r ? "selected" : ""}>${RL[r]}</option>`).join("")}</select>
        <label class="lb" for="u_p">${nu ? "รหัสผ่านสำรอง (เว้นว่างได้ถ้าใช้ Google)" : "ตั้งรหัสผ่านสำรองใหม่ (เว้นว่าง = ไม่เปลี่ยน)"}</label><input class="inp" id="u_p" type="password" autocomplete="new-password">
        ${nu ? "" : `<label class="row" style="margin-top:12px"><input type="checkbox" id="u_a" ${u.active ? "checked" : ""}> เปิดใช้งานบัญชี</label>`}
        <p class="err" id="uErr"></p><div class="acts"><button type="button" class="btn btn-ghost" data-close>ยกเลิก</button><button class="btn btn-primary">บันทึก</button></div></form>`);
      $("#uForm").onsubmit = async e => {
        e.preventDefault();
        try { await api("saveUser", { user: { id: u.id, username: nu ? $("#u_un").value : u.username, name: $("#u_n").value, email: $("#u_e").value, role: $("#u_r").value, password: $("#u_p").value, active: nu ? true : $("#u_a").checked } }); closeModal(); users(); toast("บันทึกผู้ใช้แล้ว"); }
        catch (er) { $("#uErr").textContent = er.message; }
      };
    };
    $("#uAdd").onclick = () => edit(null);
    $$("[data-u]", out).forEach(b => b.onclick = () => edit(list.find(x => x.id === b.dataset.u)));
  }
  async function system() {
    out.innerHTML = `<div class="card empty">กำลังตรวจสถานะ…</div>`;
    let s;
    try { s = await api("systemStatus"); } catch (e) { out.innerHTML = `<div class="card empty">${esc(e.message)}</div>`; return; }
    const okT = b => b ? `<span class="ok-t">ทำงานอยู่</span>` : `<span class="bad-t">ยังไม่ได้ติดตั้ง</span>`;
    const fresh = s.lastJobAt && (Date.now() - new Date(s.lastJobAt)) < 3600e3;
    out.innerHTML = `<div class="card"><div class="card-head"><h2>สถานะระบบ</h2></div><div class="status-grid">
      <div><small class="muted">ตัวตรวจ PO อัตโนมัติ (ทุก 15 นาที)</small><b>${okT(s.triggers.reminderJob)}</b></div>
      <div><small class="muted">ตรวจครั้งล่าสุด</small><b class="${fresh ? "ok-t" : "bad-t"}">${thDateTime(s.lastJobAt)}</b><small class="muted">${esc(s.lastJobResult)}</small></div>
      <div><small class="muted">สำรองข้อมูลทุกคืน</small><b>${okT(s.triggers.dailyBackup)}</b><small class="muted">ล่าสุด ${thDateTime(s.lastBackupAt)}</small></div>
      <div><small class="muted">โควตา Email ที่เหลือวันนี้</small><b class="num">${esc(s.quotaLeft)} ผู้รับ</b></div>
      <div><small class="muted">บัญชีที่ส่ง Email</small><b>${esc(s.owner)}</b></div>
    </div>
    <div class="row" style="margin-top:14px"><a class="btn btn-ghost btn-sm" href="${esc(s.sheetUrl)}" target="_blank" rel="noopener">เปิด Google Sheet (ฐานข้อมูล)</a><a class="btn btn-ghost btn-sm" href="${esc(s.filesUrl)}" target="_blank" rel="noopener">เปิดโฟลเดอร์ไฟล์ใน Drive</a></div></div>
    <div class="card"><div class="card-head"><h2>เครื่องมือผู้ดูแล</h2></div>
      <div class="row"><input class="inp" id="tTo" type="email" placeholder="Email ที่จะทดสอบ" value="${esc(S.user.email)}" style="max-width:320px"><button class="btn btn-ghost" id="tSend">ส่ง Email ทดสอบ</button></div>
      <div class="row" style="margin-top:10px"><button class="btn btn-ghost" id="tRun">ตรวจและส่งแจ้งเตือนตอนนี้</button><button class="btn btn-ghost" id="tTrig">ติดตั้ง/ซ่อมตัวตั้งเวลา</button><button class="btn btn-ghost" id="tBak">สำรองข้อมูลตอนนี้</button></div>
      <p class="hint">การส่งแจ้งเตือนป้องกันการส่งซ้ำแล้ว กด "ตรวจและส่งตอนนี้" ซ้ำได้โดยไม่ส่ง Email ซ้ำ</p></div>`;
    const run = async (label, fn) => { loading(true, label); try { await fn(); } catch (e) { toast(e.message, true); } loading(false); };
    $("#tSend").onclick = () => run("กำลังส่ง Email ทดสอบ…", async () => { const r = await api("sendTestEmail", { to: $("#tTo").value }); toast("ส่งแล้ว · โควตาเหลือ " + r.quotaLeft); });
    $("#tRun").onclick = () => run("กำลังตรวจ PO…", async () => { const r = await api("runJobNow"); toast(r.result === "busy" ? "ระบบกำลังทำงานอยู่" : `ส่งสำเร็จ ${r.result.sent} · ล้มเหลว ${r.result.failed}`); await reload(); system(); });
    $("#tTrig").onclick = () => run("กำลังติดตั้งตัวตั้งเวลา…", async () => { await api("installTriggers"); toast("ติดตั้งตัวตั้งเวลาแล้ว"); system(); });
    $("#tBak").onclick = () => run("กำลังสำรองข้อมูล…", async () => { const r = await api("backupNow"); toast("สำรองแล้ว: " + r.backup.name); system(); });
  }
  show("general");
}

/* ---------- go ---------- */
$$(".appver").forEach(e => e.textContent = APP_VERSION);
if (/\bLine\/|FBAN|FBAV|FB_IAB|Instagram/i.test(navigator.userAgent)) setTimeout(() => toast("แนะนำให้เปิดลิงก์นี้ใน Chrome หรือ Safari เพื่อใช้กล้องได้ปกติ"), 800);
start();
