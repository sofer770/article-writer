import { kvGet, kvSet, putArticle, getArticle, deleteArticle, allArticles } from './db.js';
import { israelNow, isWritingDay, nextWritingSlot, DAY_NAMES, hebrewDateLabel } from './calendar.js';
import { writeArticle, writeImagePrompt, friendlyError, testKey, cleanKey, isApiKey, cleanWorkspaceId, DEFAULT_MODEL } from './generate.js';
import { articleToDocx, docxFileName } from './word.js';
import { sendArticle, sendTest, mailScript, cleanMailUrl } from './mail.js';
import { DEFAULT_PROMPT } from './default-prompt.js';
import { DEFAULT_TOPICS } from './topics.js';
import { igTick, viewInstagram, bindInstagram, viewIgSettings, bindIgSettings } from './instagram.js';

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const DEFAULTS = {
  apiKey: '', workspaceId: '', model: DEFAULT_MODEL, time: '10:00', days: [0, 1, 2, 3, 4],
  skipHolidays: true, skipErev: false, basePrompt: DEFAULT_PROMPT, autoSave: true,
  topics: DEFAULT_TOPICS, usedTopics: [], autoSend: true, mailUrl: '', mailToken: '',
};
let settings = { ...DEFAULTS };
let busy = null; // { label, chars, abort }
let swReg = null;

// ---------- הגדרות ----------
async function loadSettings() {
  settings = { ...DEFAULTS, ...((await kvGet('settings')) || {}) };
  settings.workspaceId = cleanWorkspaceId(settings.workspaceId);
}
async function saveSettings() { await kvSet('settings', settings); }
const timeMinutes = () => { const [h, m] = settings.time.split(':').map(Number); return h * 60 + (m || 0); };

// ---------- התראות ----------
async function notify(title, body, articleId, page = 'article') {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  const opts = { body, icon: './icons/icon-192.png', badge: './icons/icon-192.png', tag: 'article-' + (articleId || 'msg'), requireInteraction: !!articleId, data: { id: articleId, page }, lang: 'he', dir: 'rtl' };
  try {
    const reg = swReg || (await navigator.serviceWorker?.ready);
    if (reg) return reg.showNotification(title, opts);
  } catch {}
  const n = new Notification(title, opts);
  n.onclick = () => { window.focus(); if (articleId) location.hash = `#/${page}/${articleId}`; };
}

function toast(msg, kind = '') {
  const t = document.createElement('div');
  t.className = 'toast ' + kind;
  t.textContent = msg;
  $('#toasts').append(t);
  setTimeout(() => t.classList.add('show'), 10);
  setTimeout(() => { t.classList.remove('show'); setTimeout(() => t.remove(), 400); }, 4500);
}

// ---------- שמירה לתיקייה ----------
async function folderHandle() { return kvGet('folder'); }
async function saveToFolder(a, interactive) {
  const dir = await folderHandle();
  if (!dir) return false;
  let perm = await dir.queryPermission({ mode: 'readwrite' });
  if (perm !== 'granted' && interactive) perm = await dir.requestPermission({ mode: 'readwrite' });
  if (perm !== 'granted') return false;
  const blob = await articleToDocx(a);
  const fh = await dir.getFileHandle(docxFileName(a), { create: true });
  const w = await fh.createWritable();
  await w.write(blob);
  await w.close();
  a.savedFile = fh.name;
  await putArticle(a);
  return true;
}

// ---------- גיבוי ----------
const backupData = async () => ({ app: 'article-writer', exportedAt: new Date().toISOString(), articles: await allArticles(), settings: { ...settings, apiKey: '' } });

// מבקש הרשאה לתיקייה. חייב לרוץ מיד אחרי לחיצה של המשתמש, אחרת Chrome חוסם את הבקשה.
async function askFolderPermission() {
  try { await (await folderHandle())?.requestPermission({ mode: 'readwrite' }); } catch (e) { console.warn(e); }
}

/**
 * קובץ הגיבוי של ההתקנה הזו. אחרי מחיקת נתוני הדפדפן נוצר מזהה חדש, ולכן נכתב קובץ חדש
 * והגיבוי הישן (והמלא יותר) נשאר בתיקייה. קובץ שלא שייך להתקנה הזו אף פעם לא נדרס.
 */
async function ownBackupFile(dir, own) {
  for (let n = 1; ; n++) {
    const name = `${own.base}${n > 1 ? `-${n}` : ''}.json`;
    let fh;
    try { fh = await dir.getFileHandle(name); } catch (e) {
      if (e?.name === 'NotFoundError') return dir.getFileHandle(name, { create: true });
      throw e;
    }
    try { if (JSON.parse(await (await fh.getFile()).text()).backupId === own.id) return fh; } catch (e) { if (!(e instanceof SyntaxError)) throw e; }
  }
}

/** שומר את כל המאמרים וההגדרות (בלי מפתח ה-API) בתיקייה שנבחרה. התוצאה נשמרת ומוצגת במסך הבית ובהגדרות. */
async function autoBackup() {
  const dir = await folderHandle();
  if (!dir) return false;
  const last = (await kvGet('backupState')) || {};
  try {
    if ((await dir.queryPermission({ mode: 'readwrite' })) !== 'granted') throw new DOMException('', 'NotAllowedError');
    let own = await kvGet('backupFile');
    if (!own) { own = { id: crypto.randomUUID(), base: `גיבוי-מאמרים-אוטומטי-${israelNow().dateKey}` }; await kvSet('backupFile', own); }
    const data = await backupData();
    const fh = await ownBackupFile(dir, own);
    const w = await fh.createWritable();
    await w.write(JSON.stringify({ ...data, backupId: own.id }, null, 1));
    await w.close();
    await kvSet('backupState', { at: Date.now(), file: fh.name, count: data.articles.length });
    return true;
  } catch (e) {
    console.warn(e);
    const error = e?.name === 'NotAllowedError' ? 'Chrome צריך אישור מחודש לתיקייה.'
      : e?.name === 'NotFoundError' ? 'התיקייה לא נמצאה. בחרו תיקייה מחדש בהגדרות.' : (e?.message || String(e));
    await kvSet('backupState', { ...last, error });
    return false;
  }
}
async function backupNow() {
  await askFolderPermission();
  const ok = await autoBackup();
  toast(ok ? 'הגיבוי נשמר בתיקייה' : 'הגיבוי לא נשמר: ' + ((await kvGet('backupState'))?.error || 'לא נבחרה תיקייה'), ok ? 'ok' : 'err');
  render();
}

// ---------- שליחה במייל ----------
const MAIL_RETRY = 15 * 60 * 1000;
const MAIL_KEEP = 7 * 24 * 60 * 60 * 1000; // אחרי שבוע מפסיקים לנסות לבד
const mailState = (id) => kvGet('mail:' + id);

/** מסמן שהמאמר מחכה לשליחה. הסימון נשמר, ולכן השליחה ממשיכה גם אם האפליקציה נסגרה או שלא היה אינטרנט. */
const queueMail = (id) => kvSet('mail:' + id, { status: 'pending', key: crypto.randomUUID(), queuedAt: Date.now() });

/** שולח מאמר שמחכה לשליחה. מחזיר הודעת שגיאה, או null אם נשלח. */
async function sendQueued(id) {
  const run = async () => {
    const st = await mailState(id);
    if (st?.status !== 'pending') return null;
    const a = await getArticle(id);
    if (!a) return null;
    let error = null;
    try {
      await sendArticle({ url: settings.mailUrl, token: settings.mailToken, key: st.key, article: a, bodyHtml: mdToHtml(a.body_markdown), esc });
    } catch (e) { console.warn(e); error = e?.message || String(e); }
    // אם בזמן השליחה נכתבה גרסה חדשה, הסימון שלה נשאר
    if ((await mailState(id))?.key === st.key) await kvSet('mail:' + id, error ? { ...st, error, retryAt: Date.now() + MAIL_RETRY } : { status: 'sent', key: st.key, at: Date.now() });
    return error;
  };
  // מונע שליחה כפולה אם האפליקציה פתוחה בשני חלונות
  return navigator.locks ? navigator.locks.request('send-mail', run) : run();
}

async function waitingMail() {
  const out = [];
  for (const a of await allArticles()) {
    if (Date.now() - (a.updatedAt || a.createdAt || 0) > MAIL_KEEP) continue;
    const st = await mailState(a.id);
    if (st?.status === 'pending' && Date.now() - st.queuedAt < MAIL_KEEP) out.push({ a, st });
  }
  return out;
}

let flushing = false;
async function flushMail() {
  if (flushing || !settings.autoSend || !settings.mailUrl) return;
  flushing = true;
  try {
    for (const { a, st } of await waitingMail()) {
      if (Date.now() < (st.retryAt || 0)) continue;
      const error = await sendQueued(a.id);
      toast(error ? 'המאמר לא נשלח במייל: ' + error : 'המאמר נשלח למייל', error ? 'err' : 'ok');
      refreshMailLine(a.id);
    }
  } finally { flushing = false; }
}

const fmtTime = (t) => new Date(t).toLocaleString('he-IL', { dateStyle: 'short', timeStyle: 'short' });
function mailLine(st) {
  if (!st) return '';
  if (st.status === 'sent') return `נשלח למייל ב-${fmtTime(st.at)}`;
  return st.error ? `לא נשלח למייל: ${st.error}` : 'מחכה לשליחה למייל';
}
async function refreshMailLine(id) {
  const el = $('#mail-line');
  if (el?.dataset.id === id) el.textContent = mailLine(await mailState(id));
}

async function download(a) {
  const blob = await articleToDocx(a);
  if (window.showSaveFilePicker) {
    try {
      const fh = await window.showSaveFilePicker({ suggestedName: docxFileName(a), startIn: 'documents', id: 'save-docx',
        types: [{ description: 'מסמך Word', accept: { 'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['.docx'] } }] });
      const w = await fh.createWritable(); await w.write(blob); await w.close();
      toast('הקובץ נשמר', 'ok');
      return;
    } catch (e) { if (e?.name === 'AbortError') return; }
  }
  const url = URL.createObjectURL(blob);
  const link = Object.assign(document.createElement('a'), { href: url, download: docxFileName(a) });
  document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

// ---------- כתיבה ----------
async function historyForPrompt(excludeId) {
  return (await allArticles()).filter((a) => a.id !== excludeId).slice(0, 400)
    .map((a) => ({ title: a.title, main_keyword: a.main_keyword }));
}

async function runWrite({ dateKey, auto, rewriteOf, feedback }) {
  if (busy) { toast('כבר נכתב מאמר כרגע, רגע בבקשה'); return; }
  if (!settings.apiKey) { toast('צריך להזין מפתח API בהגדרות', 'err'); location.hash = '#/settings'; return; }
  if (!auto) await askFolderPermission();
  if (busy) return;
  const abort = new AbortController();
  busy = { label: rewriteOf ? 'כותב מחדש את המאמר...' : 'כותב את המאמר של היום...', chars: 0, abort };
  render();
  try {
    const prev = rewriteOf ? await getArticle(rewriteOf) : null;
    const topic = prev ? undefined : nextTopic();
    const res = await writeArticle({
      apiKey: settings.apiKey, workspaceId: settings.workspaceId, model: settings.model, basePrompt: settings.basePrompt,
      history: await historyForPrompt(rewriteOf), dateKey: prev?.date || dateKey, topic,
      previous: prev && pick(prev), feedback, signal: abort.signal,
      onProgress: (c) => { busy.chars = c; updateProgress(); },
    });
    let a;
    if (prev) {
      a = { ...prev, ...pick(res), versions: [...(prev.versions || []), { ...pick(prev), at: prev.updatedAt || prev.createdAt }], updatedAt: Date.now(), model: res.model };
    } else {
      a = { id: crypto.randomUUID(), date: dateKey, createdAt: Date.now(), auto: !!auto, model: res.model, ...pick(res), ...(topic ? { listTopic: topic } : {}) };
    }
    await putArticle(a);
    if (topic) await markTopicUsed(topic, dateKey);
    if (settings.autoSave) { try { await saveToFolder(a, false); } catch (e) { console.warn(e); } }
    if (settings.autoSend && settings.mailUrl) await queueMail(a.id);
    await autoBackup();
    busy = null;
    notify(prev ? 'הגרסה החדשה מוכנה' : 'המאמר היומי מוכן! ✍️', a.title, a.id);
    toast(prev ? 'הגרסה החדשה מוכנה' : 'המאמר מוכן: ' + a.title, 'ok');
    location.hash = '#/article/' + a.id;
    flushMail(); // ברקע, כדי לא לעכב את ההודעה שהמאמר מוכן
    return a;
  } catch (e) {
    busy = null;
    if (abort.signal.aborted) { toast('הכתיבה בוטלה'); render(); return; }
    const msg = friendlyError(e);
    console.error(e);
    if (auto) {
      const st = (await kvGet('autoState')) || {};
      st.attempts = (st.date === dateKey ? st.attempts || 0 : 0) + 1;
      st.date = dateKey; st.lastError = msg; st.retryAt = Date.now() + 15 * 60 * 1000;
      await kvSet('autoState', st);
      if (st.attempts >= 3) notify('המאמר היומי לא נכתב', msg + ' אפשר ללחוץ "כתוב מאמר עכשיו".');
    }
    toast(msg, 'err');
    render();
  }
}
// ---------- רשימת נושאים ----------
const nextTopic = () => (settings.topics || []).map((t) => String(t).trim()).find(Boolean);
async function markTopicUsed(topic, dateKey) {
  await loadSettings(); // אולי הרשימה נערכה בזמן הכתיבה
  settings.topics = (settings.topics || []).filter((t) => String(t).trim() !== topic);
  settings.usedTopics = [...(settings.usedTopics || []), { t: topic, date: dateKey }];
  await saveSettings();
}
const parseTopics = (txt) => txt.split('\n').map((l) => l.replace(/^\s*(\d+[.)]|[-*•])\s*/, '').trim()).filter(Boolean);

const pick = (o) => ({ topic: o.topic, title: o.title, main_keyword: o.main_keyword, meta_description: o.meta_description, long_tail_keywords: o.long_tail_keywords, tags: o.tags, body_markdown: o.body_markdown, image_prompt: o.image_prompt });

// ---------- תזמון ----------
async function hasArticleFor(dateKey) {
  return (await allArticles()).some((a) => a.date === dateKey);
}
async function schedulerTick() {
  await loadSettings();
  flushMail();
  if (busy || !settings.apiKey) return;
  const now = israelNow();
  if (now.minutes < timeMinutes()) return;
  if (!isWritingDay(now.dateKey, now.weekday, settings).ok) return;
  const st = (await kvGet('autoState')) || {};
  if (st.doneDate === now.dateKey) return;
  if (await hasArticleFor(now.dateKey)) { st.doneDate = now.dateKey; await kvSet('autoState', st); return; }
  if (st.date === now.dateKey && (st.attempts >= 3 || Date.now() < (st.retryAt || 0))) return;
  const run = async () => {
    const st2 = (await kvGet('autoState')) || {};
    if (st2.doneDate === now.dateKey || (await hasArticleFor(now.dateKey))) return;
    const a = await runWrite({ dateKey: now.dateKey, auto: true });
    if (a) await kvSet('autoState', { ...((await kvGet('autoState')) || {}), doneDate: now.dateKey, attempts: 0, lastError: null });
  };
  // מונע כתיבה כפולה אם האפליקציה פתוחה בשני חלונות
  if (navigator.locks) await navigator.locks.request('daily-article', { ifAvailable: true }, (l) => l && run());
  else await run();
}

// ---------- תצוגה ----------
function mdToHtml(md) {
  const inline = (s) => esc(s).replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  let html = '', list = null;
  const close = () => { if (list) { html += `</${list}>`; list = null; } };
  for (const raw of String(md || '').split('\n')) {
    const l = raw.trim(); let m;
    if (!l) { close(); continue; }
    if ((m = l.match(/^###\s+(.*)/))) { close(); html += `<h3>${inline(m[1])}</h3>`; }
    else if ((m = l.match(/^#{1,2}\s+(.*)/))) { close(); html += `<h2>${inline(m[1])}</h2>`; }
    else if ((m = l.match(/^[-*•]\s+(.*)/))) { if (list !== 'ul') { close(); html += '<ul>'; list = 'ul'; } html += `<li>${inline(m[1])}</li>`; }
    else if ((m = l.match(/^\d+[.)]\s+(.*)/))) { if (list !== 'ol') { close(); html += '<ol>'; list = 'ol'; } html += `<li>${inline(m[1])}</li>`; }
    else { close(); html += `<p>${inline(l)}</p>`; }
  }
  close();
  return html;
}
const words = (md) => String(md || '').replace(/[#*\-]/g, ' ').split(/\s+/).filter(Boolean).length;
const fmtDate = (k) => { const d = new Date(k + 'T12:00:00Z'); return `יום ${DAY_NAMES[d.getUTCDay()]}, ${d.getUTCDate()}.${d.getUTCMonth() + 1}.${d.getUTCFullYear()}`; };

function updateProgress() {
  const el = $('#progress-text');
  if (el && busy) el.textContent = busy.chars ? `נכתבו כ-${Math.round(busy.chars / 6).toLocaleString('he-IL')} מילים...` : 'חושב על נושא ומתכנן את המאמר...';
}

function busyCard() {
  return `<section class="card busy"><div class="spinner"></div><div><h2>${esc(busy.label)}</h2><p id="progress-text" class="muted"></p></div>
    <button class="btn ghost" id="cancel">ביטול</button></section>`;
}

async function viewHome() {
  await loadSettings();
  const now = israelNow();
  const list = await allArticles();
  const today = list.find((a) => a.date === now.dateKey);
  const day = isWritingDay(now.dateKey, now.weekday, settings);
  const slot = nextWritingSlot(settings, !!today);
  const st = (await kvGet('autoState')) || {};
  let status = '';
  if (!settings.apiKey) status = `<div class="alert">כדי שהאפליקציה תכתוב לבד, צריך להזין מפתח API. <a href="#/settings">להגדרות</a></div>`;
  else if (!('Notification' in window) || Notification.permission !== 'granted') status = `<div class="alert soft">ההתראות כבויות. <button class="link" id="perm">לאפשר התראות</button> כדי לקבל בועה כשהמאמר מוכן.</div>`;
  if (st.date === now.dateKey && st.lastError && !today) status += `<div class="alert">ניסיון הכתיבה האחרון נכשל: ${esc(st.lastError)}</div>`;

  const backup = (await kvGet('backupState')) || {};
  if (!(await folderHandle())) status += `<div class="alert soft">אין גיבוי אוטומטי, כי לא נבחרה תיקייה. אם נתוני Chrome יימחקו, המאמרים יאבדו. <a href="#/settings">לבחירת תיקייה</a></div>`;
  else if (backup.error) status += `<div class="alert">הגיבוי האחרון לא נשמר: ${esc(backup.error)} <button class="link" id="backup-now">גיבוי עכשיו</button></div>`;

  if (settings.autoSend && settings.mailUrl) {
    const failed = (await waitingMail()).filter((w) => w.st.error);
    if (failed.length) status += `<div class="alert">המאמר "${esc(failed[0].a.title)}" לא נשלח למייל: ${esc(failed[0].st.error)} ננסה שוב לבד. <a href="#/settings">להגדרות</a></div>`;
  }

  let next = '';
  if (slot) next = slot.today ? `היום ב-${settings.time}` : slot.tomorrow ? `מחר ב-${settings.time}` : `${fmtDate(slot.dateKey)} ב-${settings.time}`;
  const holidayNote = day.holiday ? `<p class="muted">היום ${esc(day.holiday)}, אין כתיבה אוטומטית.</p>` : '';

  return `
    ${status}
    ${busy ? busyCard() : ''}
    <section class="card hero">
      <div>
        <p class="muted">${fmtDate(now.dateKey)} · ${esc(hebrewDateLabel(now.dateKey))}</p>
        <h2>${today ? 'המאמר של היום מוכן' : 'המאמר של היום עוד לא נכתב'}</h2>
        ${holidayNote}
        <p class="muted">המאמר האוטומטי הבא: <strong>${esc(next || 'לא מתוכנן')}</strong></p>
        <p class="muted">הנושא הבא: <strong>${esc(nextTopic() || 'האפליקציה תבחר לבד')}</strong> · <a href="#/settings">לרשימת הנושאים</a></p>
      </div>
      <div class="actions">
        ${today ? `<a class="btn" href="#/article/${today.id}">לקריאת המאמר</a>` : ''}
        <button class="btn ${today ? 'ghost' : ''}" id="write-now" ${busy ? 'disabled' : ''}>כתוב מאמר עכשיו</button>
      </div>
    </section>
    <section class="card">
      <div class="row-between"><h2>מאמרים אחרונים</h2><a href="#/archive">לכל הארכיון</a></div>
      ${list.length ? `<ul class="items">${list.slice(0, 5).map(itemHtml).join('')}</ul>` : '<p class="muted">עדיין אין מאמרים. המאמר הראשון ייכתב במועד הבא, או בלחיצה על "כתוב מאמר עכשיו".</p>'}
    </section>`;
}

const itemHtml = (a) => `<li><a href="#/article/${a.id}"><span class="t">${esc(a.title)}</span><span class="muted small">${fmtDate(a.date)} · ${words(a.body_markdown).toLocaleString('he-IL')} מילים${a.versions?.length ? ` · ${a.versions.length + 1} גרסאות` : ''}</span></a></li>`;

let searchQ = '';
async function viewArchive() {
  const list = await allArticles();
  const q = searchQ.trim().toLowerCase();
  const res = q ? list.filter((a) => [a.title, a.topic, a.main_keyword, a.meta_description, (a.tags || []).join(' '), a.body_markdown].join(' ').toLowerCase().includes(q)) : list;
  return `${busy ? busyCard() : ''}<section class="card">
    <h2>ארכיון המאמרים <span class="muted small">(${list.length})</span></h2>
    <input id="search" type="search" placeholder="חיפוש לפי כותרת, מילת מפתח, תגית או טקסט..." value="${esc(searchQ)}" autocomplete="off">
    ${res.length ? `<ul class="items">${res.map(itemHtml).join('')}</ul>` : `<p class="muted">${q ? 'לא נמצאו מאמרים.' : 'הארכיון ריק.'}</p>`}
  </section>`;
}

async function viewArticle(id, mode) {
  const a = await getArticle(id);
  if (!a) return `<section class="card"><p>המאמר לא נמצא.</p><a href="#/archive">לארכיון</a></section>`;
  if (mode === 'edit') {
    return `<section class="card edit">
      <h2>עריכת מאמר</h2>
      <label>כותרת<input id="e-title" value="${esc(a.title)}"></label>
      <label>מילת מפתח ראשית<input id="e-kw" value="${esc(a.main_keyword)}"></label>
      <label>תיאור מטא <span class="muted small" id="meta-count"></span><textarea id="e-meta" rows="2">${esc(a.meta_description)}</textarea></label>
      <label>תגיות (מופרדות בפסיק)<input id="e-tags" value="${esc((a.tags || []).join(', '))}"></label>
      <label>מילות מפתח זנב ארוך (שורה לכל אחת)<textarea id="e-lt" rows="4">${esc((a.long_tail_keywords || []).join('\n'))}</textarea></label>
      <label>תיאור תמונה ל-Gemini<textarea id="e-img" rows="4" dir="ltr">${esc(a.image_prompt || '')}</textarea></label>
      <label>גוף המאמר <span class="muted small">(## כותרת H2, ### כותרת H3, - בולט, **מודגש**)</span><textarea id="e-body" rows="24">${esc(a.body_markdown)}</textarea></label>
      <div class="actions"><button class="btn" id="save-edit">שמירה</button><a class="btn ghost" href="#/article/${a.id}">ביטול</a></div>
    </section>`;
  }
  return `${busy ? busyCard() : ''}
  <article class="card article">
    <p class="muted small">${fmtDate(a.date)} · ${words(a.body_markdown).toLocaleString('he-IL')} מילים${a.savedFile ? ` · נשמר בתיקייה: ${esc(a.savedFile)}` : ''}</p>
    <p class="muted small" id="mail-line" data-id="${a.id}">${esc(mailLine(await mailState(a.id)))}</p>
    <h1>${esc(a.title)}</h1>
    <div class="toolbar">
      <button class="btn" id="dl">הורדת Word</button>
      <button class="btn ghost" id="copy">העתקת הטקסט</button>
      <a class="btn ghost" href="#/instagram/${a.id}">${a.ig?.publishedAt ? 'פורסם באינסטגרם ✓' : 'פרסום באינסטגרם'}</a>
      ${settings.mailUrl ? '<button class="btn ghost" id="send-mail">שליחה למייל</button>' : ''}
      <a class="btn ghost" href="#/article/${a.id}/edit">עריכה</a>
      <button class="btn ghost" id="rewrite" ${busy ? 'disabled' : ''}>כתוב מחדש</button>
      <button class="btn ghost danger" id="del">מחיקה</button>
    </div>
    <div id="rewrite-box" class="rewrite" hidden>
      <label>מה לשפר? (לא חובה)<textarea id="feedback" rows="3" placeholder="לדוגמה: יותר הומור, פחות מונחים מקצועיים, להוסיף מתכון, נושא אחר לגמרי..."></textarea></label>
      <div class="actions"><button class="btn" id="do-rewrite">כתוב גרסה חדשה</button><button class="btn ghost" id="cancel-rewrite">ביטול</button></div>
    </div>
    <details class="seo" open>
      <summary>פרטי SEO</summary>
      <dl>
        ${seoRow('מילת מפתח ראשית', a.main_keyword)}
        ${seoRow(`תיאור מטא (${(a.meta_description || '').length} תווים)`, a.meta_description)}
        ${seoRow('תגיות', (a.tags || []).join(', '))}
        ${seoRow('זנב ארוך', (a.long_tail_keywords || []).join(' · '))}
      </dl>
    </details>
    <details class="seo img" open>
      <summary>תיאור תמונה ל-Gemini</summary>
      ${a.image_prompt
        ? `<p class="prompt" dir="ltr">${esc(a.image_prompt)}</p>
      <div class="actions"><button class="btn small" id="img-gemini">העתקה ופתיחת Gemini</button><button class="btn small ghost" data-copy="${esc(a.image_prompt)}">העתקה בלבד</button><button class="link" id="img-new">תיאור אחר</button></div>`
        : `<p class="muted small">למאמר הזה עוד אין תיאור תמונה.</p><div class="actions"><button class="btn small" id="img-new">יצירת תיאור תמונה</button></div>`}
    </details>
    <div class="body">${mdToHtml(a.body_markdown)}</div>
    ${a.versions?.length ? `<details class="versions"><summary>גרסאות קודמות (${a.versions.length})</summary><ul>${a.versions.map((v, i) => `<li><span>${esc(v.title)}</span> <button class="link" data-restore="${i}">שחזור גרסה זו</button></li>`).join('')}</ul></details>` : ''}
  </article>`;
}
const seoRow = (k, v) => `<div><dt>${k}</dt><dd><span>${esc(v)}</span><button class="link copy" data-copy="${esc(v)}">העתקה</button></dd></div>`;

async function viewSettings() {
  if (!settings.mailToken) { settings.mailToken = crypto.randomUUID(); await saveSettings(); }
  const folder = await folderHandle();
  const backup = (await kvGet('backupState')) || {};
  const notif = !('Notification' in window) ? 'לא נתמך' : Notification.permission === 'granted' ? 'פעילות ✓' : Notification.permission === 'denied' ? 'חסומות (יש לאפשר בהגדרות Chrome)' : 'כבויות';
  return `<section class="card settings">
    <h2>הגדרות</h2>
    <label>מפתח API של Claude
      <input id="s-key" class="secret" type="text" value="${esc(settings.apiKey)}" placeholder="sk-ant-..." autocomplete="off" spellcheck="false">
      <span class="small err" id="s-key-err" hidden>הערך לא נשמר. מפתח תקין מתחיל ב-sk-ant-. המפתח הקודם נשאר.</span>
      <span class="muted small">נשמר רק במחשב הזה. יוצרים מפתח ב-<a href="https://platform.claude.com/keys/api-keys" target="_blank" rel="noopener">platform.claude.com</a>. כשיוצרים מפתח, בחרו בתוקף (Expiration) "Never", אחרת הוא יפסיק לעבוד אחרי כמה ימים.</span>
    </label>
    <div class="key-test"><button type="button" class="btn ghost small" id="s-test">בדיקת מפתח</button> <span id="s-test-out" class="small"></span></div>
    <label>מזהה סביבת עבודה (Workspace ID), לא חובה
      <input id="s-ws" value="${esc(settings.workspaceId || '')}" placeholder="wrkspc_..." autocomplete="off" spellcheck="false" dir="ltr">
      <span class="small err" id="s-ws-err" hidden>הערך לא נשמר. מזהה תקין מתחיל ב-wrkspc_, ואם אין לכם כזה, השאירו את השדה ריק.</span>
      <span class="muted small">צריך רק אם השרת מבקש אותו (מפתח שמוגדר לכל הארגון). נמצא בעמוד Workspaces ב-Console.</span>
    </label>
    <div class="grid2">
      <label>שעת כתיבה<input id="s-time" type="time" value="${esc(settings.time)}"></label>
      <label>מודל<select id="s-model">
        ${[['claude-opus-5-5', 'Claude Opus 5.5 (מומלץ, איכות גבוהה)'], ['claude-sonnet-5-5', 'Claude Sonnet 5.5 (זול יותר)']].map(([v, l]) => `<option value="${v}" ${settings.model === v ? 'selected' : ''}>${l}</option>`).join('')}
      </select></label>
    </div>
    <fieldset><legend>ימי כתיבה</legend>
      <div class="days">${DAY_NAMES.map((n, i) => `<label class="chip"><input type="checkbox" data-day="${i}" ${settings.days.includes(i) ? 'checked' : ''}>${n}</label>`).join('')}</div>
    </fieldset>
    <label class="check"><input type="checkbox" id="s-hol" ${settings.skipHolidays ? 'checked' : ''}> לדלג על חגי ישראל (ראש השנה, יום כיפור, סוכות, שמחת תורה, פסח, שבועות, יום העצמאות)</label>
    <label class="check"><input type="checkbox" id="s-erev" ${settings.skipErev ? 'checked' : ''}> לדלג גם על ערבי חג</label>
    <fieldset><legend>תיקייה לגיבוי ולקובצי Word</legend>
      <p class="muted small">${folder ? `תיקייה נבחרה: <strong>${esc(folder.name)}</strong>` : 'לא נבחרה תיקייה, ולכן אין גיבוי אוטומטי.'}</p>
      <p class="muted small">אחרי כל מאמר נשמר בתיקייה הזו קובץ גיבוי עם כל המאמרים וההגדרות, בלי מפתח ה-API.</p>
      <div class="actions"><button class="btn ghost" id="pick-folder">${folder ? 'החלפת תיקייה' : 'בחירת תיקייה'}</button></div>
      <label class="check"><input type="checkbox" id="s-autosave" ${settings.autoSave ? 'checked' : ''}> לשמור בתיקייה גם קובץ Word של כל מאמר חדש</label>
    </fieldset>
    <fieldset id="mail"><legend>שליחה אוטומטית למייל</legend>
      <p class="muted small">כל מאמר נשלח למייל שלכם מיד אחרי שהוא נכתב, עם קובץ Word מצורף. ההתקנה חד פעמית ובחינם, והמייל נשלח מחשבון Google שלכם אל עצמו.</p>
      <details ${settings.mailUrl ? '' : 'open'}><summary class="small">איך מתקינים</summary><ol class="small">
        <li><button type="button" class="link" id="copy-script">העתקת הקוד</button>, ואז לפתוח <a href="https://script.google.com/home/projects/create" target="_blank" rel="noopener">פרויקט חדש ב-Google Apps Script</a> בחשבון שאליו יגיעו המאמרים.</li>
        <li>למחוק את מה שכתוב שם, להדביק את הקוד וללחוץ על סמל השמירה.</li>
        <li>ללחוץ Deploy (פריסה), אחר כך New deployment, ובגלגל השיניים לבחור Web app.</li>
        <li>בשדה Execute as לבחור Me, ובשדה Who has access לבחור Anyone. ללחוץ Deploy ולאשר את הגישה.</li>
        <li>אם Google מזהיר שהאפליקציה לא מאומתת: זה הקוד שהדבקתם עכשיו. לוחצים Advanced ואז Go to.</li>
        <li>להעתיק את הכתובת שמופיעה תחת Web app (מסתיימת ב-exec) ולהדביק אותה כאן.</li>
      </ol></details>
      <label>כתובת הסקריפט
        <input id="s-mail" value="${esc(settings.mailUrl)}" placeholder="https://script.google.com/macros/s/.../exec" autocomplete="off" spellcheck="false" dir="ltr">
        <span class="small err" id="s-mail-err" hidden>הערך לא נשמר. הכתובת צריכה להתחיל ב-https://script.google.com/macros/s/ ולהסתיים ב-/exec.</span>
      </label>
      <div class="key-test"><button type="button" class="btn ghost small" id="mail-test">שליחת מייל בדיקה</button> <span id="mail-test-out" class="small"></span></div>
      <label class="check"><input type="checkbox" id="s-autosend" ${settings.autoSend ? 'checked' : ''}> לשלוח כל מאמר חדש אוטומטית</label>
    </fieldset>
    <fieldset><legend>התראות</legend>
      <p class="muted small">מצב: ${notif}</p>
      <div class="actions"><button class="btn ghost" id="perm">אפשר התראות</button><button class="btn ghost" id="test-notif">בועת בדיקה</button></div>
    </fieldset>
    <fieldset id="topics"><legend>רשימת נושאים (${(settings.topics || []).length} ממתינים)</legend>
      <p class="muted small">נושא אחד בכל שורה. כל מאמר חדש נכתב על הנושא הראשון ברשימה, ואחרי שהוא נכתב הנושא עובר ל"כבר נכתבו". אפשר להוסיף, למחוק ולשנות סדר. כשהרשימה ריקה, האפליקציה בוחרת נושא לבד.</p>
      <textarea id="s-topics" rows="12">${esc((settings.topics || []).join('\n'))}</textarea>
      <div class="actions"><button type="button" class="btn ghost small" id="reset-topics">החזרת הנושאים המקוריים שעוד לא נכתבו</button></div>
      ${(settings.usedTopics || []).length ? `<details><summary class="small">כבר נכתבו (${settings.usedTopics.length})</summary><ul class="small">${settings.usedTopics.slice().reverse().map((u) => `<li>${esc(u.t)} <span class="muted">(${esc(fmtDate(u.date))})</span></li>`).join('')}</ul></details>` : ''}
    </fieldset>
    <label>פרומפט בסיס לכל המאמרים
      <textarea id="s-prompt" rows="18">${esc(settings.basePrompt)}</textarea>
      <span class="muted small">הסימון "[   ]" יוחלף בנושא שהאפליקציה בוחרת. <button class="link" id="reset-prompt">שחזור הפרומפט המקורי</button></span>
    </label>
    <div class="actions"><button class="btn" id="save-settings">שמירת הגדרות</button></div>
  </section>
  <section class="card">
    <h2>גיבוי</h2>
    <p class="muted small">המאמרים נשמרים בתוך Chrome במחשב הזה, וניקוי של נתוני הדפדפן מוחק אותם. כדי לשחזר, לוחצים "ייבוא גיבוי" ובוחרים את קובץ הגיבוי מהתיקייה.</p>
    ${backup.at ? `<p class="muted small">גיבוי אוטומטי אחרון: ${esc(new Date(backup.at).toLocaleString('he-IL', { dateStyle: 'short', timeStyle: 'short' }))}, ${backup.count} מאמרים, בקובץ <strong>${esc(backup.file)}</strong></p>` : ''}
    ${folder && backup.error ? `<div class="alert">הגיבוי האחרון לא נשמר: ${esc(backup.error)}</div>` : ''}
    <div class="actions">${folder ? '<button class="btn ghost" id="backup-now">גיבוי עכשיו</button>' : ''}<button class="btn ghost" id="export">ייצוא גיבוי</button><label class="btn ghost file">ייבוא גיבוי<input type="file" id="import" accept=".json" hidden></label></div>
  </section>`;
}

// ---------- ניתוב ----------
async function render() {
  const h = location.hash || '#/';
  const [, page, id, mode] = h.split('/');
  document.querySelectorAll('nav a').forEach((a) => a.classList.toggle('active', a.getAttribute('href') === '#/' + (page || '') || (page === 'article' && a.getAttribute('href') === '#/archive')));
  let html;
  if (page === 'archive') html = await viewArchive();
  else if (page === 'article') html = await viewArticle(id, mode);
  else if (page === 'instagram') html = await viewInstagram(id);
  else if (page === 'settings') html = (await viewSettings()) + (await viewIgSettings());
  else html = await viewHome();
  const main = $('#main');
  const focusSearch = document.activeElement?.id === 'search';
  main.innerHTML = html;
  updateProgress();
  bind(page, id, mode);
  if (focusSearch) { const s = $('#search'); if (s) { s.focus(); s.setSelectionRange(s.value.length, s.value.length); } }
}

function bind(page, id, mode) {
  $('#cancel')?.addEventListener('click', () => busy?.abort.abort());
  $('#write-now')?.addEventListener('click', () => runWrite({ dateKey: israelNow().dateKey, auto: false }));
  document.querySelectorAll('#perm').forEach((b) => b.addEventListener('click', async () => { await Notification.requestPermission(); render(); }));
  $('#backup-now')?.addEventListener('click', backupNow);
  $('#search')?.addEventListener('input', (e) => { searchQ = e.target.value; render(); });

  if (page === 'instagram') bindInstagram(id, { toast, render, autoBackup });
  if (page === 'settings') bindIgSettings({ toast, render });

  if (page === 'article' && mode === 'edit') {
    const meta = $('#e-meta'); const cnt = () => ($('#meta-count').textContent = `(${meta.value.length} תווים)`); cnt(); meta.addEventListener('input', cnt);
    $('#save-edit').addEventListener('click', async () => {
      const a = await getArticle(id);
      Object.assign(a, {
        title: $('#e-title').value.trim(), main_keyword: $('#e-kw').value.trim(), meta_description: meta.value.trim(),
        tags: $('#e-tags').value.split(',').map((s) => s.trim()).filter(Boolean),
        long_tail_keywords: $('#e-lt').value.split('\n').map((s) => s.trim()).filter(Boolean),
        body_markdown: $('#e-body').value, image_prompt: $('#e-img').value.trim(), updatedAt: Date.now(),
      });
      await putArticle(a);
      await autoBackup();
      toast('נשמר', 'ok');
      location.hash = '#/article/' + id;
    });
  } else if (page === 'article') {
    $('#dl')?.addEventListener('click', async () => {
      const a = await getArticle(id);
      if (await folderHandle()) { try { if (await saveToFolder(a, true)) { toast('נשמר בתיקייה: ' + a.savedFile, 'ok'); render(); return; } } catch (e) { console.warn(e); } }
      download(a);
    });
    $('#copy')?.addEventListener('click', async () => {
      const a = await getArticle(id);
      const tmp = document.createElement('div'); tmp.innerHTML = `<h1>${esc(a.title)}</h1>` + mdToHtml(a.body_markdown);
      const html = tmp.innerHTML; const text = a.title + '\n\n' + a.body_markdown.replace(/\*\*/g, '').replace(/^#+\s*/gm, '');
      try { await navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob([html], { type: 'text/html' }), 'text/plain': new Blob([text], { type: 'text/plain' }) })]); }
      catch { await navigator.clipboard.writeText(text); }
      toast('הטקסט הועתק', 'ok');
    });
    $('#send-mail')?.addEventListener('click', async () => {
      const b = $('#send-mail'); b.disabled = true; b.textContent = 'שולח...';
      await queueMail(id);
      const error = await sendQueued(id);
      toast(error ? 'המאמר לא נשלח: ' + error : 'המאמר נשלח למייל', error ? 'err' : 'ok');
      if (b.isConnected) { b.disabled = false; b.textContent = 'שליחה למייל'; }
      refreshMailLine(id);
    });
    $('#rewrite')?.addEventListener('click', () => { $('#rewrite-box').hidden = false; $('#feedback').focus(); });
    $('#cancel-rewrite')?.addEventListener('click', () => ($('#rewrite-box').hidden = true));
    $('#do-rewrite')?.addEventListener('click', () => runWrite({ rewriteOf: id, feedback: $('#feedback').value }));
    $('#del')?.addEventListener('click', async () => {
      const b = $('#del');
      if (b.dataset.sure) { await deleteArticle(id); toast('המאמר נמחק'); location.hash = '#/archive'; }
      else { b.dataset.sure = '1'; b.textContent = 'בטוח? לחץ שוב למחיקה'; setTimeout(() => { if (b.isConnected) { delete b.dataset.sure; b.textContent = 'מחיקה'; } }, 4000); }
    });
    $('#img-gemini')?.addEventListener('click', async () => {
      const a = await getArticle(id);
      try { await navigator.clipboard.writeText(a.image_prompt); toast('התיאור הועתק. הדביקו אותו ב-Gemini (Ctrl+V)', 'ok'); } catch {}
      window.open('https://gemini.google.com/app', '_blank', 'noopener');
    });
    $('#img-new')?.addEventListener('click', async () => {
      if (!settings.apiKey) { toast('צריך להזין מפתח API בהגדרות', 'err'); return; }
      const b = $('#img-new'); b.disabled = true; b.textContent = 'כותב תיאור...';
      try {
        const a = await getArticle(id);
        a.image_prompt = await writeImagePrompt({ apiKey: settings.apiKey, workspaceId: settings.workspaceId, model: settings.model, article: a });
        a.updatedAt = Date.now();
        await putArticle(a); await autoBackup(); toast('תיאור התמונה מוכן', 'ok');
      } catch (e) { console.error(e); toast(friendlyError(e), 'err'); }
      render();
    });
    document.querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', async () => { await navigator.clipboard.writeText(b.dataset.copy); toast('הועתק', 'ok'); }));
    document.querySelectorAll('[data-restore]').forEach((b) => b.addEventListener('click', async () => {
      const a = await getArticle(id); const i = Number(b.dataset.restore); const v = a.versions[i];
      a.versions.splice(i, 1, { ...pick(a), at: a.updatedAt || a.createdAt });
      Object.assign(a, pick(v), { updatedAt: Date.now() });
      await putArticle(a); await autoBackup(); toast('הגרסה שוחזרה', 'ok'); render();
    }));
  }

  if (page === 'settings') {
    // ערך לא תקין בשדה Workspace ID לא נשמר, והערך התקין הקודם נשאר
    const readWorkspace = () => {
      const raw = $('#s-ws').value.trim(); const id = cleanWorkspaceId(raw); const ok = !raw || !!id;
      $('#s-ws-err').hidden = ok;
      return { ok, id: ok ? id : settings.workspaceId };
    };
    // השדה הוא טקסט מוסתר ולא type="password", כדי שמנהל הסיסמאות של Chrome לא ימלא אותו. ערך שאינו מפתח לא מחליף מפתח שמור.
    const readKey = () => {
      const key = cleanKey($('#s-key').value); const ok = !key || isApiKey(key);
      $('#s-key-err').hidden = ok;
      return { ok, key: ok ? key : settings.apiKey };
    };
    const readMail = () => {
      const raw = $('#s-mail').value.trim(); const url = cleanMailUrl(raw); const ok = !raw || !!url;
      $('#s-mail-err').hidden = ok;
      return { ok, url: ok ? url : settings.mailUrl };
    };
    const collect = async (showToast) => {
      const ws = readWorkspace(); const k = readKey(); const mail = readMail();
      settings.mailUrl = mail.url; settings.autoSend = $('#s-autosend').checked;
      settings.apiKey = k.key; settings.workspaceId = ws.id;
      settings.time = $('#s-time').value || '10:00';
      settings.model = $('#s-model').value;
      settings.days = [...document.querySelectorAll('[data-day]')].filter((c) => c.checked).map((c) => Number(c.dataset.day));
      settings.skipHolidays = $('#s-hol').checked; settings.skipErev = $('#s-erev').checked;
      settings.autoSave = $('#s-autosave').checked;
      settings.basePrompt = $('#s-prompt').value.trim() || DEFAULT_PROMPT;
      settings.topics = parseTopics($('#s-topics').value);
      await saveSettings();
      if (!k.ok) toast('מפתח ה-API לא תקין ולא נשמר', 'err');
      else if (!ws.ok) toast('מזהה סביבת העבודה לא תקין ולא נשמר', 'err');
      else if (!mail.ok) toast('כתובת הסקריפט לא תקינה ולא נשמרה', 'err');
      else if (showToast) toast(showToast, 'ok');
      return ws.ok && k.ok && mail.ok;
    };
    // שמירה אוטומטית של כל שינוי, בלי צורך ללחוץ על כפתור
    $('#s-test').addEventListener('click', async () => {
      const out = $('#s-test-out');
      const { ok, key } = readKey();
      if (!ok) { out.textContent = ''; return; }
      if (!key) { out.textContent = 'צריך להזין מפתח'; return; }
      out.textContent = 'בודק...'; out.className = 'small muted';
      try {
        await testKey({ apiKey: key, workspaceId: readWorkspace().id });
        out.textContent = 'המפתח עובד ✓'; out.className = 'small ok';
      } catch (e) { console.error(e); out.textContent = friendlyError(e); out.className = 'small err'; }
    });
    $('#copy-script').addEventListener('click', async () => { await navigator.clipboard.writeText(mailScript(settings.mailToken)); toast('הקוד הועתק', 'ok'); });
    $('#mail-test').addEventListener('click', async () => {
      const out = $('#mail-test-out'); const { ok, url } = readMail();
      if (!ok) { out.textContent = ''; return; }
      if (!url) { out.textContent = 'צריך להדביק את כתובת הסקריפט'; return; }
      out.textContent = 'שולח...'; out.className = 'small muted';
      try {
        await sendTest({ url, token: settings.mailToken });
        out.textContent = 'נשלח ✓ בדקו את תיבת המייל'; out.className = 'small ok';
      } catch (e) { out.textContent = e.message; out.className = 'small err'; }
    });
    let keyTimer;
    $('#s-key').addEventListener('input', () => { clearTimeout(keyTimer); keyTimer = setTimeout(() => collect($('#s-key').value.trim() ? 'המפתח נשמר ✓' : null).then(schedulerTick), 600); });
    document.querySelectorAll('.settings input:not(#s-key), .settings select, .settings textarea').forEach((el) => el.addEventListener('change', () => collect('נשמר ✓')));
    $('#save-settings').addEventListener('click', async () => {
      if (!(await collect())) return;
      toast('ההגדרות נשמרו', 'ok');
      render();
    });
    $('#reset-topics').addEventListener('click', async () => {
      const used = new Set((settings.usedTopics || []).map((u) => u.t));
      const cur = parseTopics($('#s-topics').value);
      const add = DEFAULT_TOPICS.filter((t) => !used.has(t) && !cur.includes(t));
      $('#s-topics').value = [...cur, ...add].join('\n');
      settings.topics = [...cur, ...add]; await saveSettings();
      toast(add.length ? `נוספו ${add.length} נושאים` : 'כל הנושאים המקוריים כבר ברשימה', 'ok');
    });
    $('#reset-prompt').addEventListener('click', () => ($('#s-prompt').value = DEFAULT_PROMPT));
    $('#test-notif').addEventListener('click', async () => {
      if (Notification.permission !== 'granted') await Notification.requestPermission();
      notify('המאמר היומי מוכן! ✍️', 'זו בועת בדיקה. כך תיראה ההודעה כשהמאמר מוכן.');
      render();
    });
    $('#pick-folder').addEventListener('click', async () => {
      if (!window.showDirectoryPicker) { toast('הדפדפן לא תומך בבחירת תיקייה', 'err'); return; }
      try { const dir = await window.showDirectoryPicker({ id: 'articles', mode: 'readwrite', startIn: 'documents' }); await kvSet('folder', dir); } catch { return; }
      await backupNow();
    });
    $('#export').addEventListener('click', async () => {
      const data = JSON.stringify(await backupData(), null, 1);
      const url = URL.createObjectURL(new Blob([data], { type: 'application/json' }));
      const l = Object.assign(document.createElement('a'), { href: url, download: `גיבוי-מאמרים-${israelNow().dateKey}.json` }); l.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    });
    $('#import').addEventListener('change', async (e) => {
      try {
        const data = JSON.parse(await e.target.files[0].text());
        for (const a of data.articles || []) if (a.id && a.title) await putArticle(a);
        if (data.app === 'article-writer' && data.settings) { const { autoSend, mailUrl, mailToken } = settings; settings = { ...DEFAULTS, ...data.settings, ...(cleanMailUrl(data.settings.mailUrl) ? {} : { autoSend, mailUrl, mailToken }), apiKey: settings.apiKey || '', workspaceId: cleanWorkspaceId(data.settings.workspaceId) }; await saveSettings(); }
        await autoBackup();
        toast(`יובאו ${(data.articles || []).length} מאמרים`, 'ok'); render();
      } catch { toast('קובץ הגיבוי לא תקין', 'err'); }
    });
  }
}

// ---------- התקנה ----------
let installEvt = null;
const standalone = () => matchMedia('(display-mode: standalone)').matches || matchMedia('(display-mode: window-controls-overlay)').matches;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; if (!standalone()) $('#install').hidden = false; });
window.addEventListener('appinstalled', () => { $('#install').hidden = true; toast('האפליקציה הותקנה', 'ok'); });

const tick = () => schedulerTick().then(() => igTick(settings, notify)).catch((e) => console.warn(e));
async function init() {
  await loadSettings();
  // מבקש מ-Chrome לא למחוק את הארכיון לבד כשחסר מקום בדיסק
  navigator.storage?.persist?.().catch(() => {});
  if ('serviceWorker' in navigator) {
    try { swReg = await navigator.serviceWorker.register('./sw.js'); } catch (e) { console.warn(e); }
    // גרסה חדשה הותקנה: טוען אותה מיד, אבל לא באמצע כתיבה
    const hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController) return;
      const reload = () => (busy ? setTimeout(reload, 10000) : location.reload());
      reload();
    });
    setInterval(() => swReg?.update().catch(() => {}), 30 * 60 * 1000);
    navigator.serviceWorker.addEventListener('message', (e) => { if (e.data?.open) location.hash = `#/${e.data.page || 'article'}/${e.data.open}`; });
  }
  $('#install').addEventListener('click', async () => {
    const help = 'אם לא נפתח חלון התקנה: בתפריט ⋮ של Chrome בוחרים "העברה, שמירה ושיתוף" ואז "התקנת הדף כאפליקציה".';
    if (!installEvt) { toast(help); return; }
    try {
      const evt = installEvt; installEvt = null;
      await evt.prompt();
      const r = await evt.userChoice;
      if (r?.outcome === 'accepted') $('#install').hidden = true;
    } catch (e) { console.warn(e); toast(help); }
  });
  window.addEventListener('hashchange', render);
  window.addEventListener('beforeunload', (e) => { if (busy) { e.preventDefault(); e.returnValue = ''; } });
  const params = new URLSearchParams(location.search);
  if (params.get('open')) location.hash = `#/${params.get('page') === 'instagram' ? 'instagram' : 'article'}/${params.get('open')}`;
  await render();
  tick();
  setInterval(tick, 30 * 1000);
  setInterval(() => { if (!busy && (location.hash || '#/') === '#/') render(); }, 5 * 60 * 1000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
  // כשהחלון חוזר לפעול (אחרי שינה של המחשב, הקפאה של Chrome או פתיחה מהמשימה המתוזמנת) בודקים מיד
  window.addEventListener('focus', () => tick());
  window.addEventListener('pageshow', () => tick());
  document.addEventListener('resume', () => tick());
  if ('launchQueue' in window) window.launchQueue.setConsumer(() => tick());
}
init();
