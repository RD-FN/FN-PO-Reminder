# FN PO โมเดิร์นเทรด – ระบบแจ้งเตือนกำหนดส่ง PO ลูกค้าโมเดิร์นเทรด

ระบบกลางสำหรับบันทึก ติดตาม และแจ้งเตือนกำหนดส่งสินค้าตาม Purchase Order ของลูกค้า (Lemon Farm, Top Markets (DC) และรายอื่นในอนาคต)
ส่วนหนึ่งของ FN – Work Tools & Productivity Hub

## สถาปัตยกรรม (ไม่มีค่าใช้จ่าย)

| ส่วน | ใช้อะไร |
|---|---|
| หน้าเว็บ | GitHub Pages (HTML/CSS/JS ล้วน ไม่มี build) |
| Backend / API | Google Apps Script Web app (`apps-script/Code.gs`) |
| ฐานข้อมูล | Google Sheet "FN PO Reminder – Database" |
| ไฟล์ PO | Google Drive โฟลเดอร์ `PO Reminder Files/<ลูกค้า>/<เลข PO>` (ไม่เปิดแชร์ลิงก์ ดูผ่านระบบเท่านั้น) |
| แจ้งเตือนอัตโนมัติ | Time-driven trigger `reminderJob` ทุก 15 นาที → MailApp |
| สำรองข้อมูล | Trigger `dailyBackup` ทุกคืน 02:00 คัดลอกทั้งไฟล์ไป `PO Reminder Backups` (เก็บ 30 ชุด) |

Google ไม่หยุดหรือลบ Sheet/Drive/trigger เพราะไม่มีคนใช้งาน ข้อมูลอยู่ในบัญชี Google ของบริษัท

## ชีตในฐานข้อมูล
`POs` · `Files` · `Reminders` · `Logs` · `History` · `Customers` · `People` · `Settings` · `Users` (ซ่อน) · `Sessions` (ซ่อน)

## กติกาสำคัญ
- **กันส่งซ้ำ**: ทุกรอบมี `reminderKey = <PO id>|<วันล่วงหน้า>|<กำหนดส่ง>` + ScriptLock — ส่งได้ครั้งเดียวแม้ trigger ทำงานซ้อน
- **เปลี่ยนกำหนดส่ง**: รอบเดิมที่ยังไม่ส่งถูกยกเลิก, รอบใหม่คำนวณจากวันใหม่ (key ใหม่), บันทึกลง History
- สถานะ: New PO, จัดส่งแล้ว, ล่าช้า, ยกเลิก
- **จัดส่งแล้ว / ยกเลิก**: หยุดแจ้งเตือนทันที (ล่าช้า ยังแจ้งต่อ)
- แนบ PDF ของ PO แล้วดึงเลข PO/วันที่/กำหนดส่งอัตโนมัติ (`assets/poparse.js`, ใช้ pdf.js จาก CDN)
- รายการสินค้าอ่านจาก Google Sheet ของ QC แท็บ `Products` (ตั้ง ID ได้ที่ ตั้งค่า > การแจ้งเตือน)
- **ส่งไม่สำเร็จ**: ลองใหม่อัตโนมัติสูงสุด 3 ครั้ง, ผู้ดูแลกด "ส่งใหม่" ได้ที่หน้าประวัติแจ้งเตือน
- **ตกรอบ**: ถ้าระบบพลาดรอบ จะส่งย้อนหลังได้ 1 วัน และส่งเฉพาะรอบล่าสุด (ไม่ส่งรอบเก่าซ้อน)
- **Timezone**: Asia/Bangkok ทุกการคำนวณ
- **โควตา Email**: เช็คก่อนส่ง ถ้าไม่พอจะเลื่อนไปรอบถัดไปและบันทึก error
- **ลบ PO**: ซ่อน (deleted=TRUE) กู้คืนได้ในชีต

## การเข้าสู่ระบบ
- **เข้าด้วย Google** (หลัก): Google Identity Services บนหน้าเว็บ → backend ตรวจ ID token กับ `oauth2.googleapis.com/tokeninfo` (aud = Client ID, email_verified, ไม่หมดอายุ) และรับเฉพาะ Email ในโดเมนที่ตั้งไว้ (ค่าเริ่มต้น foodlenoodle.com)
- ผู้ใช้ใหม่ที่เข้าด้วย Google ได้สิทธิ์ `staff` อัตโนมัติ; บัญชีเจ้าของสคริปต์ได้ `admin`; ผู้ดูแลเพิ่มล่วงหน้าด้วย Email เพื่อกำหนดสิทธิ์ได้
- **ชื่อผู้ใช้ + รหัสผ่าน** (สำรอง)
- OAuth Client ID: Google Cloud Console > APIs & Services > Credentials (Web application, Authorized JavaScript origin `https://rd-fn.github.io`) แล้วใส่ในหน้า ตั้งค่า

## สิทธิ์ผู้ใช้
`admin` ทุกอย่าง + ตั้งค่า/ผู้ใช้/ส่งใหม่ · `staff` เพิ่ม/แก้ PO, เปลี่ยนสถานะ, แนบไฟล์ · `viewer` ดูอย่างเดียว
รหัสผ่านเก็บแบบ hash (SHA-256 + salt, 1000 รอบ) ใส่ผิด 5 ครั้งล็อก 10 นาที

## วิธีอัปเดต
1. หน้าเว็บ: แก้ `assets/app.js` (APP_VERSION + CHANGELOG), `CHANGELOG.md`, bump `?v=` ใน `index.html` แล้ว push → Pages อัปเดตใน 1-2 นาที
2. Backend: แก้ `apps-script/Code.gs` ใน repo แล้ววางใน Apps Script editor → Deploy > Manage deployments > Edit > New version (URL เดิม)

## ติดตั้งใหม่ (ถ้าต้องย้ายบัญชี)
1. สร้าง Google Sheet ใหม่ > Extensions > Apps Script > วาง `Code.gs`
2. รันฟังก์ชัน `setup` 1 ครั้ง (อนุญาตสิทธิ์) — สร้างชีต, โฟลเดอร์, trigger
3. Deploy > New deployment > Web app · Execute as: Me · Who has access: Anyone
4. ใส่ลิงก์ `/exec` ใน `config.js` → เปิดเว็บ → สร้างบัญชีผู้ดูแลคนแรก
