import { articleToDocx, docxFileName } from './word.js';

/**
 * שליחת מאמרים במייל דרך סקריפט של המשתמש ב-Google Apps Script.
 * לאפליקציה אין שרת, ולכן המשתמש מתקין פעם אחת סקריפט בחשבון Google שלו, והסקריפט שולח מייל רק לבעל החשבון.
 */

/** מחזיר כתובת תקינה של הסקריפט (https://script.google.com/macros/s/.../exec), או ריק */
export function cleanMailUrl(v) {
  const s = String(v || '').replace(/[\s\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff"'`]/g, '').split(/[?#]/)[0];
  return /^https:\/\/script\.google\.com\/(a\/macros\/[\w.-]+|macros)\/s\/[\w-]+\/exec$/.test(s) ? s : '';
}

/** הקוד שהמשתמש מדביק ב-Apps Script. הסיסמה מונעת ממי שמגלה את הכתובת לשלוח דרכה. */
export const mailScript = (token) => `// שליחת המאמרים מהאפליקציה "כתיבת מאמרים" למייל שלי
const TOKEN = ${JSON.stringify(token)};

function doPost(e) {
  let out;
  try {
    const p = JSON.parse(e.postData.contents);
    if (p.token !== TOKEN) {
      out = { ok: false, error: 'token' };
    } else {
      // אותו מאמר לא נשלח פעמיים אם האפליקציה מנסה שוב
      const cache = CacheService.getScriptCache();
      if (!cache.get(p.key)) {
        const mail = {
          to: Session.getEffectiveUser().getEmail(),
          subject: p.subject,
          body: p.text,
          htmlBody: p.html,
          name: 'כתיבת מאמרים',
        };
        if (p.file) mail.attachments = [Utilities.newBlob(Utilities.base64Decode(p.file), p.fileType, p.fileName)];
        MailApp.sendEmail(mail);
        cache.put(p.key, '1', 21600);
      }
      out = { ok: true };
    }
  } catch (err) {
    out = { ok: false, error: String(err) };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}
`;

const toBase64 = (blob) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result).split(',')[1]);
  r.onerror = () => reject(r.error);
  r.readAsDataURL(blob);
});

/** שולח לסקריפט. text/plain, כי Apps Script לא עונה לבקשות OPTIONS של CORS. */
async function post(url, payload) {
  let res;
  try {
    res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(payload), credentials: 'omit', signal: AbortSignal.timeout(90000) });
  } catch (e) {
    console.warn(e);
    if (!navigator.onLine) throw new Error('אין חיבור לאינטרנט.');
    if (e?.name === 'TimeoutError') throw new Error('הסקריפט לא ענה בזמן.');
    throw new Error('אין תשובה מהסקריפט של Google. בדקו שבפריסה נבחר Who has access: Anyone.');
  }
  let out;
  try { out = JSON.parse(await res.text()); } catch { throw new Error('התקבלה תשובה לא צפויה מ-Google. בדקו שהכתובת היא של הפריסה האחרונה.'); }
  if (out.ok) return;
  if (out.error === 'token') throw new Error('הקוד בסקריפט לא תואם לאפליקציה. העתיקו שוב את הקוד מההגדרות ופרסו גרסה חדשה.');
  throw new Error('הסקריפט החזיר שגיאה: ' + out.error);
}

const wrap = (html) => `<div dir="rtl" lang="he" style="font-family:Arial,sans-serif;font-size:16px;line-height:1.6;text-align:right;color:#222">${html}</div>`;

/** key מזהה את השליחה: ניסיון חוזר עם אותו key לא שולח מייל נוסף */
export async function sendArticle({ url, token, key, article: a, bodyHtml, esc }) {
  const seo = [
    ['מילת מפתח ראשית', a.main_keyword], ['תיאור מטא', a.meta_description],
    ['תגיות', (a.tags || []).join(', ')], ['זנב ארוך', (a.long_tail_keywords || []).join(' · ')],
  ].filter(([, v]) => v);
  const html = wrap(`<h1 style="color:#2e5e3e">${esc(a.title)}</h1>${bodyHtml}<hr><h2>פרטי SEO</h2>${
    seo.map(([k, v]) => `<p><strong>${k}:</strong> ${esc(v)}</p>`).join('')}${
    a.image_prompt ? `<h2>תיאור תמונה ל-Gemini</h2><p dir="ltr" style="text-align:left">${esc(a.image_prompt)}</p>` : ''}`);
  const blob = await articleToDocx(a);
  await post(url, {
    token, key, html, subject: a.title,
    text: `${a.title}\n\n${String(a.body_markdown || '').replace(/\*\*/g, '').replace(/^#+\s*/gm, '')}`,
    file: await toBase64(blob), fileType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', fileName: docxFileName(a),
  });
}

export async function sendTest({ url, token }) {
  const text = 'השליחה האוטומטית עובדת. מעכשיו כל מאמר חדש יגיע לכאן.';
  await post(url, { token, key: 'test-' + crypto.randomUUID(), subject: 'מייל בדיקה מהאפליקציה "כתיבת מאמרים"', text, html: wrap(`<p>${text}</p>`) });
}
