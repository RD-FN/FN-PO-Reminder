/*
 * ตั้งค่าการเชื่อมต่อ backend (Google Apps Script)
 * วางลิงก์ Web app (ลงท้ายด้วย /exec) ใน API_URL
 * Apps Script: "FN PO Reminder Backend" (ผูกกับ Google Sheet "FN PO Reminder – Database")
 */
window.PO_CONFIG = {
  API_URL: "https://script.google.com/macros/s/AKfycbw_Eo40EBEzIPP3VPpEBDzdBq9884Ht0pYJrYwPVNAiAH8C-WgrQHdUTkBWyTf8sbNK/exec",
  GOOGLE_CLIENT_ID: "95441549750-fkpkblngspbq4tdpsbbj5jtidsnlsuga.apps.googleusercontent.com" // Google Cloud project "FN PO Reminder" (glossy-precinct-516504-n9)
};
