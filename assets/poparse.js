/* ดึงเลข PO / วันที่สั่ง / กำหนดส่ง / ลูกค้า จากข้อความในไฟล์ PO (PDF ที่เป็นข้อความ)
   ทดสอบกับ: Lemon Farm (บจ. สังคมสุขภาพ) และ Tops (เซ็นทรัล ฟู้ด รีเทล) */
(function (root) {
  const DATE = "(\\d{1,2}\\s*[\\/\\-.]\\s*\\d{1,2}\\s*[\\/\\-.]\\s*\\d{2,4})";
  const SEP = "\\s*[:：]?\\s*";

  function toYmd(s) {
    const m = String(s || "").match(/(\d{1,2})\s*[\/\-.]\s*(\d{1,2})\s*[\/\-.]\s*(\d{2,4})/);
    if (!m) return "";
    let d = +m[1], mo = +m[2], y = +m[3];
    if (y < 100) y = y >= 50 ? 2500 + y : 2000 + y; // 69 → 2569 (พ.ศ.), 26 → 2026
    if (y > 2400) y -= 543;                           // พ.ศ. → ค.ศ.
    if (mo < 1 || mo > 12 || d < 1 || d > 31 || y < 2000 || y > 2100) return "";
    return `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  }
  function first(text, patterns) {
    for (const p of patterns) { const m = text.match(p); if (m) return m[1]; }
    return "";
  }

  const CUSTOMER_HINTS = [
    { test: /เลมอน\s*ฟาร์ม|lemon\s*farm|สังคมสุขภาพ/i, name: /lemon|เลมอน/i },
    { test: /เซ็นทรัล\s*ฟู้ด\s*รีเทล|central\s*food\s*retail|tops\s*market|ท็อปส์/i, name: /top|ท็อป/i }
  ];

  function parse(text, customers, fileName) {
    const t = String(text || "").replace(/ /g, " ");
    const out = { poNumber: "", poDate: "", deliveryDate: "", customerId: "", deliverTo: "", found: [] };

    out.poNumber = first(t, [
      new RegExp("PO\\s*ref\\.?\\)?" + SEP + "([A-Z0-9][A-Z0-9\\/\\-]{3,})", "i"),
      new RegExp("เลขที่ใบสั่งซื้อ" + SEP + "([A-Z0-9][A-Z0-9\\/\\-]{3,})", "i"),
      new RegExp("(?:PO|P\\.O\\.)\\s*(?:No\\.?|Number|#)" + SEP + "([A-Z0-9][A-Z0-9\\/\\-]{3,})", "i"),
      new RegExp("เลขที่\\s*PO" + SEP + "([A-Z0-9][A-Z0-9\\/\\-]{3,})", "i")
    ]);
    if (out.poNumber && !/\d/.test(out.poNumber)) out.poNumber = "";

    out.deliveryDate = toYmd(first(t, [
      new RegExp("วันที่กำหนดส่ง" + SEP + DATE),
      new RegExp("กำหนดส่ง(?:สินค้า)?(?:วันที่)?" + SEP + DATE),
      new RegExp("วันที่ส่งสินค้า" + SEP + DATE),
      new RegExp("Delivery\\s*Date" + SEP + DATE, "i")
    ]));
    out.poDate = toYmd(first(t, [
      new RegExp("วันที่สั่งซื้อ" + SEP + DATE),
      new RegExp("วันที่สั่ง" + SEP + DATE),
      new RegExp("(?:PO|Order)\\s*Date" + SEP + DATE, "i"),
      new RegExp("(?:^|\\s)วันที่" + SEP + DATE)
    ]));

    out.deliverTo = (first(t, [
      /สถานที่จัดส่ง\s*[:：]\s*([^\n]+?)(?:\s{2,}|\n|$)/,
      /เซ็นทรัล\s*ฟู้ด\s*รีเทล\s*บจ\.?\s*(สาขา\S+)/
    ]) || "").trim();

    const list = customers || [];
    for (const h of CUSTOMER_HINTS) {
      if (h.test.test(t)) { const c = list.find(c => h.name.test(c.name || "")); if (c) { out.customerId = c.id; break; } }
    }
    if (!out.customerId) { const c = list.find(c => c.name && t.toLowerCase().includes(String(c.name).toLowerCase())); if (c) out.customerId = c.id; }

    // สำรอง: ชื่อไฟล์ เช่น "... PPL6911-0189 ... 12-12-26.pdf"
    if (fileName && !out.deliveryDate) { const m = String(fileName).match(/(\d{1,2}-\d{1,2}-\d{2,4})(?=\D*$)/); if (m) out.deliveryDate = toYmd(m[1]); }

    ["poNumber", "deliveryDate", "poDate", "customerId"].forEach(k => { if (out[k]) out.found.push(k); });
    return out;
  }

  let pdfjsP = null;
  async function pdfText(file) {
    if (!pdfjsP) pdfjsP = import("https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs").then(m => {
      m.GlobalWorkerOptions.workerSrc = "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs"; return m;
    });
    const pdfjs = await pdfjsP;
    const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
    let out = "";
    for (let i = 1; i <= Math.min(doc.numPages, 3); i++) {
      const tc = await (await doc.getPage(i)).getTextContent();
      out += tc.items.map(x => x.str + (x.hasEOL ? "\n" : " ")).join("") + "\n";
    }
    return out;
  }

  const api = { parse, toYmd, pdfText };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.PoParse = api;
})(typeof window !== "undefined" ? window : globalThis);
