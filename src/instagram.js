// פרסום המאמר היומי באינסטגרם, רק אחרי אישור של המשתמש.
// ההגדרות (כולל אסימון הגישה) נשמרות בנפרד מ-settings, ולכן לא נכנסות לקובצי הגיבוי.
import { kvGet, kvSet, getArticle, putArticle, allArticles } from './db.js';
import { israelNow, isWritingDay } from './calendar.js';

const GRAPH = 'https://graph.facebook.com';
const SIZE = 1080;
const LINK_PREFIX = 'לקריאת המאמר המלא: ';
const DEFAULT_FOOTER = 'המידע כללי ואינו מחליף ייעוץ רפואי.';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const DEFAULTS = { time: '10:30', footer: DEFAULT_FOOTER, pexelsKey: '', pageId: '', pageName: '', pageToken: '', igId: '', username: '' };
export const igConfig = async () => ({ ...DEFAULTS, ...((await kvGet('ig')) || {}) });
const saveConfig = async (patch) => kvSet('ig', { ...(await igConfig()), ...patch });
const connected = (c) => !!(c.pageToken && c.igId && c.pageId);

// ---------- כיתוב ----------
const hashtag = (s) => {
  const t = String(s || '').replace(/[^\p{L}\p{M}\p{N}\s_]/gu, ' ').trim().replace(/\s+/g, '_');
  return t ? '#' + t : '';
};

export function buildCaption(a, footer = DEFAULT_FOOTER) {
  // רק הפתיח, עד כותרת הביניים הראשונה
  const intro = String(a.body_markdown || '').split(/^##\s/m)[0].split(/\n\s*\n/).map((p) => p.trim())
    .filter((p) => p && !/^(#|-|\*\s)/.test(p)).map((p) => p.replace(/\*\*/g, ''));
  let text = '';
  for (const p of intro) {
    if (text && text.length + p.length > 600) break;
    text += (text ? '\n\n' : '') + p;
  }
  if (text.length > 900) text = text.slice(0, 900).replace(/\s+\S*$/, '') + '...';
  const tags = [...new Set([a.main_keyword, ...(a.tags || []), 'בריאות טבעית'].map(hashtag).filter(Boolean))].slice(0, 8);
  return [a.title, text, 'המאמר המלא באתר המרכז לבריאות טבעית.', footer, tags.join(' ')].filter(Boolean).join('\n\n');
}

/** מוסיף, מחליף או מסיר את שורת הקישור בתוך הכיתוב, לפני ההאשטגים */
export function withLink(caption, link) {
  const lines = caption.split('\n');
  const i = lines.findIndex((l) => l.startsWith(LINK_PREFIX));
  if (i >= 0) {
    if (link) lines[i] = LINK_PREFIX + link;
    else lines.splice(i, lines[i + 1] === '' ? 2 : 1);
    return lines.join('\n');
  }
  if (!link) return caption;
  const h = lines.findIndex((l) => l.startsWith('#'));
  if (h >= 0) lines.splice(h, 0, LINK_PREFIX + link, '');
  else lines.push('', LINK_PREFIX + link);
  return lines.join('\n');
}

// ---------- Meta Graph API ----------
async function graph(path, params = {}, { method = 'GET', file } = {}) {
  const data = method === 'GET' ? new URLSearchParams(params) : new FormData();
  if (method !== 'GET') {
    for (const [k, v] of Object.entries(params)) data.append(k, v);
    if (file) data.append('source', file, 'post.jpg');
  }
  const res = await fetch(`${GRAPH}/${path}${method === 'GET' ? '?' + data : ''}`, method === 'GET' ? {} : { method, body: data });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.error) throw new Error(`פייסבוק: ${json.error?.error_user_msg || json.error?.message || res.status}`);
  return json;
}

/** מחליף אסימון זמני באסימון דף קבוע, ומאתר את חשבון האינסטגרם המקושר. סוד האפליקציה לא נשמר. */
export async function findAccounts({ appId, appSecret, userToken }) {
  const long = await graph('oauth/access_token', { grant_type: 'fb_exchange_token', client_id: appId, client_secret: appSecret, fb_exchange_token: userToken });
  const pages = await graph('me/accounts', { fields: 'id,name,access_token,instagram_business_account{id,username}', limit: 100, access_token: long.access_token });
  const list = (pages.data || []).filter((p) => p.instagram_business_account).map((p) => ({
    pageId: p.id, pageName: p.name, pageToken: p.access_token,
    igId: p.instagram_business_account.id, username: p.instagram_business_account.username || '',
  }));
  if (!list.length) {
    throw new Error(pages.data?.length
      ? 'נמצא דף פייסבוק, אבל לא מקושר אליו חשבון אינסטגרם עסקי. בדקו את הקישור בהגדרות הדף.'
      : 'לא נמצא אף דף פייסבוק. ודאו שבחרתם את הדף כשיצרתם את האסימון, ושהוספתם את ההרשאה pages_show_list.');
  }
  return list;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function publish({ cfg, image, caption, onStep = () => {} }) {
  const token = cfg.pageToken;
  // אינסטגרם מקבל רק כתובת ציבורית של תמונה, לכן מעלים אותה קודם לדף הפייסבוק בלי לפרסם
  onStep('מעלה את התמונה...');
  const photo = await graph(`${cfg.pageId}/photos`, { published: 'false', access_token: token }, { method: 'POST', file: image });
  const { images } = await graph(photo.id, { fields: 'images', access_token: token });
  const url = images?.[0]?.source;
  if (!url) throw new Error('פייסבוק לא החזירה כתובת לתמונה.');
  onStep('מכין את הפוסט...');
  const box = await graph(`${cfg.igId}/media`, { image_url: url, caption, access_token: token }, { method: 'POST' });
  for (let i = 0; ; i++) {
    const { status_code: s } = await graph(box.id, { fields: 'status_code', access_token: token });
    if (s === 'FINISHED') break;
    if (s === 'ERROR' || s === 'EXPIRED' || i >= 30) throw new Error('אינסטגרם לא הצליחה לעבד את התמונה.');
    await sleep(2000);
  }
  onStep('מפרסם...');
  let post;
  try {
    post = await graph(`${cfg.igId}/media_publish`, { creation_id: box.id, access_token: token }, { method: 'POST' });
  } catch (e) {
    throw new Error(e.message + ' - לפני ניסיון נוסף בדקו באינסטגרם שהפוסט לא עלה.');
  }
  let permalink = '';
  try { ({ permalink = '' } = await graph(post.id, { fields: 'permalink', access_token: token })); } catch {}
  return { mediaId: post.id, permalink };
}

// ---------- תמונה ----------
const bitmap = async (src) => createImageBitmap(src instanceof Blob ? src : await (await fetch(src)).blob());

/** חיתוך לריבוע 1080x1080 והוספת הלוגו בפינה */
export async function composeImage(src) {
  const img = await bitmap(src);
  const canvas = Object.assign(document.createElement('canvas'), { width: SIZE, height: SIZE });
  const g = canvas.getContext('2d');
  const s = Math.min(img.width, img.height);
  g.drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, SIZE, SIZE);
  const r = 90, x = 40 + r, y = SIZE - 40 - r;
  g.fillStyle = 'rgba(255,255,255,.88)';
  g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
  const logo = await bitmap('./icons/logo.png');
  g.drawImage(logo, x - 80, y - 80, 160, 160);
  return new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('לא ניתן ליצור את התמונה'))), 'image/jpeg', 0.92));
}

async function searchPhotos(query, key) {
  const res = await fetch(`https://api.pexels.com/v1/search?${new URLSearchParams({ query, per_page: 9, orientation: 'square' })}`, { headers: { Authorization: key } });
  if (!res.ok) throw new Error(res.status === 401 ? 'מפתח Pexels לא תקין' : `שגיאה מ-Pexels (${res.status})`);
  return (await res.json()).photos || [];
}

// ---------- תזמון ----------
/** אחרי שעת הפרסום, בימי כתיבה: התראה אחת ביום שהתצוגה המקדימה מחכה לאישור */
export async function igTick(settings, notify) {
  const cfg = await igConfig();
  if (!connected(cfg)) return;
  const now = israelNow();
  const [h, m] = cfg.time.split(':').map(Number);
  if (now.minutes < h * 60 + (m || 0) || !isWritingDay(now.dateKey, now.weekday, settings).ok) return;
  if ((await kvGet('igNotified')) === now.dateKey) return;
  const a = (await allArticles()).find((x) => x.date === now.dateKey);
  if (!a || a.ig?.publishedAt) return;
  await kvSet('igNotified', now.dateKey);
  notify('פוסט לאינסטגרם מחכה לאישור', a.title, a.id, 'instagram');
  if (!location.hash || location.hash === '#/') location.hash = '#/instagram/' + a.id;
}

// ---------- מסך התצוגה המקדימה ----------
let draft = {}; // התמונה שנבחרה נשמרת בזיכרון כדי שלא תלך לאיבוד ברענון המסך
let publishing = false;

export async function viewInstagram(id) {
  const a = await getArticle(id);
  if (!a) return '<section class="card"><p>המאמר לא נמצא.</p><a href="#/archive">לארכיון</a></section>';
  const cfg = await igConfig();
  if (a.ig?.publishedAt) {
    return `<section class="card"><h2>הפוסט פורסם ✓</h2><p>${esc(a.title)}</p>
      <div class="actions">${a.ig.permalink ? `<a class="btn" href="${esc(a.ig.permalink)}" target="_blank" rel="noopener">לצפייה באינסטגרם</a>` : ''}<a class="btn ghost" href="#/article/${a.id}">חזרה למאמר</a></div></section>`;
  }
  if (draft.id !== id) draft = { id, image: null, preview: '' };
  const caption = a.ig?.caption || buildCaption(a, cfg.footer);
  return `<section class="card ig">
    <h2>תצוגה מקדימה לאינסטגרם</h2>
    <p class="muted small">שום דבר לא מתפרסם בלי לחיצה על "מאשר, לפרסם".</p>
    ${connected(cfg) ? `<p class="muted small">יתפרסם בחשבון <strong dir="ltr">@${esc(cfg.username)}</strong></p>` : '<div class="alert soft">אינסטגרם עוד לא מחובר. <a href="#/settings">לחיבור בהגדרות</a></div>'}
    <h3>1. תמונה</h3>
    <img id="ig-preview" class="ig-preview" alt="התמונה שתתפרסם" ${draft.preview ? `src="${draft.preview}"` : 'hidden'}>
    <div class="actions">
      <label class="btn ghost file">העלאת תמונה מהמחשב<input type="file" id="ig-file" accept="image/*" hidden></label>
      ${a.image_prompt ? '<button class="btn ghost" id="ig-gemini">העתקת התיאור ופתיחת Gemini</button>' : ''}
    </div>
    ${cfg.pexelsKey ? `<div class="key-test"><input id="ig-q" dir="ltr" value="${esc(a.photo_query || '')}" placeholder="search in English, e.g. herbal tea"><button class="btn ghost small" id="ig-search">חיפוש צילום</button></div><div id="ig-photos" class="ig-photos"></div>` : '<p class="muted small">לצילומים אמיתיים בחינם ישירות מכאן, הוסיפו מפתח Pexels בהגדרות.</p>'}
    <h3>2. קישור למאמר</h3>
    <label>מה הקישור למאמר?<input id="ig-link" type="url" dir="ltr" placeholder="https://el-habriut.co.il/..." value="${esc(a.ig?.link || '')}"></label>
    <h3>3. כיתוב <span class="muted small" id="ig-count"></span></h3>
    <textarea id="ig-caption" rows="14">${esc(caption)}</textarea>
    <div class="actions"><button class="btn" id="ig-publish" ${connected(cfg) && draft.image && !publishing ? '' : 'disabled'}>מאשר, לפרסם</button><a class="btn ghost" href="#/article/${a.id}">לא עכשיו</a></div>
    <p id="ig-status" class="small" role="status"></p>
  </section>`;
}

export function bindInstagram(id, { toast, render, autoBackup }) {
  const cap = $('#ig-caption');
  if (!cap) return;
  const status = (t, cls = 'muted') => { const el = $('#ig-status'); if (el) { el.textContent = t; el.className = 'small ' + cls; } };
  const count = () => { $('#ig-count').textContent = `(${cap.value.length} מתוך 2,200 תווים)`; };
  const save = async () => { const a = await getArticle(id); a.ig = { ...a.ig, caption: cap.value, link: $('#ig-link').value.trim() }; await putArticle(a); };
  count();
  cap.addEventListener('input', () => { count(); save(); });
  $('#ig-link').addEventListener('input', (e) => { cap.value = withLink(cap.value, e.target.value.trim()); count(); save(); });

  const setImage = async (src, credit) => {
    try {
      status('מכין את התמונה...');
      const blob = await composeImage(src);
      if (draft.preview) URL.revokeObjectURL(draft.preview);
      draft = { id, image: blob, preview: URL.createObjectURL(blob) };
      const img = $('#ig-preview'); img.src = draft.preview; img.hidden = false;
      $('#ig-publish').disabled = publishing || !connected(await igConfig());
      status(credit || '');
    } catch (e) { console.error(e); status('לא הצלחתי לטעון את התמונה: ' + e.message, 'err'); }
  };
  $('#ig-file').addEventListener('change', (e) => e.target.files[0] && setImage(e.target.files[0]));
  $('#ig-gemini')?.addEventListener('click', async () => {
    const a = await getArticle(id);
    try { await navigator.clipboard.writeText(a.image_prompt); toast('התיאור הועתק. הדביקו אותו ב-Gemini (Ctrl+V)', 'ok'); } catch {}
    window.open('https://gemini.google.com/app', '_blank', 'noopener');
  });
  const search = async () => {
    const q = $('#ig-q').value.trim();
    if (!q) return;
    try {
      status('מחפש...');
      const photos = await searchPhotos(q, (await igConfig()).pexelsKey);
      $('#ig-photos').innerHTML = photos.map((p, i) => `<button type="button" data-i="${i}"><img src="${esc(p.src.tiny)}" alt="${esc(p.alt)}"></button>`).join('');
      status(photos.length ? 'בחרו צילום. מקור: Pexels' : 'לא נמצאו צילומים, נסו מילים אחרות.');
      $('#ig-photos').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => {
        const p = photos[Number(b.dataset.i)];
        setImage(p.src.large2x, `צילום: ${p.photographer} / Pexels`);
      }));
    } catch (e) { console.error(e); status(e.message, 'err'); }
  };
  $('#ig-search')?.addEventListener('click', search);
  if ($('#ig-q')?.value && !draft.image) search();

  $('#ig-publish').addEventListener('click', async () => {
    if (publishing || !draft.image) return;
    if (cap.value.length > 2200) { toast('הכיתוב ארוך מדי לאינסטגרם', 'err'); return; }
    publishing = true; $('#ig-publish').disabled = true;
    const run = async () => {
      const a = await getArticle(id);
      if (a.ig?.publishedAt) return; // כבר פורסם מחלון אחר
      const caption = cap.value, link = $('#ig-link').value.trim();
      const res = await publish({ cfg: await igConfig(), image: draft.image, caption, onStep: status });
      await putArticle({ ...(await getArticle(id)), ig: { caption, link, publishedAt: Date.now(), ...res } });
      await autoBackup();
      toast('הפוסט פורסם באינסטגרם', 'ok');
    };
    try {
      if (navigator.locks) await navigator.locks.request('ig-publish', run); else await run();
      publishing = false; render();
    } catch (e) {
      console.error(e); publishing = false;
      status(e.message, 'err');
      const b = $('#ig-publish'); if (b) b.disabled = false;
    }
  });
}

// ---------- הגדרות ----------
export async function viewIgSettings() {
  const c = await igConfig();
  return `<section class="card ig-settings">
    <h2>אינסטגרם</h2>
    <p class="muted small">${connected(c) ? `מחובר: <strong dir="ltr">@${esc(c.username)}</strong> (דף ${esc(c.pageName)})` : 'לא מחובר.'}</p>
    <div class="grid2">
      <label>שעת התצוגה המקדימה<input id="ig-time" type="time" value="${esc(c.time)}"></label>
      <label>מפתח Pexels (חינם, לא חובה)<input id="ig-pexels" class="secret" dir="ltr" autocomplete="off" spellcheck="false" value="${esc(c.pexelsKey)}"></label>
    </div>
    <label>משפט קבוע בסוף הכיתוב<input id="ig-footer" value="${esc(c.footer)}"></label>
    <details ${connected(c) ? '' : 'open'}><summary>${connected(c) ? 'חיבור מחדש' : 'חיבור החשבון (פעם אחת)'}</summary>
      <ol class="small muted">
        <li>ב-<a href="https://developers.facebook.com/apps" target="_blank" rel="noopener">developers.facebook.com</a> יוצרים אפליקציה מסוג Business (נשארת במצב Development, בחינם).</li>
        <li>App settings ואז Basic: מעתיקים App ID ו-App Secret.</li>
        <li>ב-<a href="https://developers.facebook.com/tools/explorer" target="_blank" rel="noopener">Graph API Explorer</a> בוחרים את האפליקציה, מוסיפים את ההרשאות pages_show_list, pages_read_engagement, pages_manage_posts, instagram_basic, instagram_content_publish, business_management, לוחצים Generate Access Token ובוחרים את הדף.</li>
        <li>מדביקים כאן את שלושת הערכים ולוחצים "חיבור".</li>
      </ol>
      <label>App ID<input id="ig-appid" dir="ltr" autocomplete="off"></label>
      <label>App Secret <span class="muted small">(משמש פעם אחת ולא נשמר)</span><input id="ig-secret" class="secret" dir="ltr" autocomplete="off"></label>
      <label>Access Token מ-Graph API Explorer<input id="ig-token" class="secret" dir="ltr" autocomplete="off"></label>
      <div class="actions"><button type="button" class="btn ghost" id="ig-connect">חיבור</button></div>
      <div id="ig-choose" class="actions"></div>
    </details>
    <p id="ig-out" class="small" role="status"></p>
    ${connected(c) ? '<div class="actions"><button type="button" class="btn ghost danger" id="ig-disconnect">ניתוק</button></div>' : ''}
  </section>`;
}

export function bindIgSettings({ toast, render }) {
  if (!$('#ig-time')) return;
  for (const [sel, key] of [['#ig-time', 'time'], ['#ig-pexels', 'pexelsKey'], ['#ig-footer', 'footer']]) {
    $(sel).addEventListener('change', async (e) => {
      await saveConfig({ [key]: e.target.value.trim() || DEFAULTS[key] });
      toast('נשמר ✓', 'ok');
    });
  }
  const use = async (acc) => { await saveConfig(acc); toast('אינסטגרם חובר: @' + acc.username, 'ok'); render(); };
  $('#ig-connect').addEventListener('click', async () => {
    const out = $('#ig-out');
    const [appId, appSecret, userToken] = ['#ig-appid', '#ig-secret', '#ig-token'].map((s) => $(s).value.trim());
    if (!appId || !appSecret || !userToken) { out.textContent = 'צריך למלא את שלושת השדות'; return; }
    out.textContent = 'מתחבר...'; out.className = 'small muted';
    try {
      const list = await findAccounts({ appId, appSecret, userToken });
      if (list.length === 1) return use(list[0]);
      out.textContent = 'בחרו חשבון:';
      $('#ig-choose').innerHTML = list.map((a, i) => `<button type="button" class="btn small" data-i="${i}">@${esc(a.username)}</button>`).join('');
      $('#ig-choose').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => use(list[Number(b.dataset.i)])));
    } catch (e) { console.error(e); out.textContent = e.message; out.className = 'small err'; }
  });
  $('#ig-disconnect')?.addEventListener('click', async () => {
    await saveConfig({ pageId: '', pageName: '', pageToken: '', igId: '', username: '' });
    toast('אינסטגרם נותק'); render();
  });
}
