// פרסום המאמר היומי באינסטגרם, רק אחרי אישור של המשתמש.
// ההגדרות (כולל אסימון הגישה) נשמרות בנפרד מ-settings, ולכן לא נכנסות לקובצי הגיבוי.
import { kvGet, kvSet, getArticle, putArticle, allArticles } from './db.js';
import { israelNow, isWritingDay, DAY_NAMES } from './calendar.js';
import { makeReel, reelLines, reelMimeType } from './reel.js';

const GRAPH = 'https://graph.facebook.com';
const SIZE = 1080;
const LINK_PREFIX = 'לקריאת המאמר המלא: ';
const DEFAULT_FOOTER = 'המידע כללי ואינו מחליף ייעוץ רפואי.';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const DEFAULTS = { time: '10:30', footer: DEFAULT_FOOTER, pageId: '', pageName: '', pageToken: '', igId: '', username: '', reelDays: [2, 4] };
export const igConfig = async () => ({ ...DEFAULTS, ...((await kvGet('ig')) || {}) });
const saveConfig = async (patch) => kvSet('ig', { ...(await igConfig()), ...patch });
const connected = (c) => !!(c.pageToken && c.igId && c.pageId);
export const isReelDay = (cfg, dateKey) => cfg.reelDays.includes(new Date(dateKey + 'T12:00:00Z').getUTCDay());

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
async function graph(path, params = {}, { method = 'GET', file, fileName = 'post.jpg' } = {}) {
  const data = method === 'GET' ? new URLSearchParams(params) : new FormData();
  if (method !== 'GET') {
    for (const [k, v] of Object.entries(params)) data.append(k, v);
    if (file) data.append('source', file, fileName);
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
  return release(cfg, box.id, onStep);
}

async function waitReady(boxId, token, tries, what) {
  for (let i = 0; ; i++) {
    const { status_code: s } = await graph(boxId, { fields: 'status_code', access_token: token });
    if (s === 'FINISHED') return;
    if (s === 'ERROR' || s === 'EXPIRED' || i >= tries) throw new Error(`אינסטגרם לא הצליחה לעבד את ${what}.`);
    await sleep(3000);
  }
}

async function release(cfg, creationId, onStep) {
  const token = cfg.pageToken;
  onStep('מפרסם...');
  let post;
  try {
    post = await graph(`${cfg.igId}/media_publish`, { creation_id: creationId, access_token: token }, { method: 'POST' });
  } catch (e) {
    throw new Error(e.message + ' - לפני ניסיון נוסף בדקו באינסטגרם שהפוסט לא עלה.');
  }
  let permalink = '';
  try { ({ permalink = '' } = await graph(post.id, { fields: 'permalink', access_token: token })); } catch {}
  return { mediaId: post.id, permalink };
}

/** העלאה ישירה לאינסטגרם. אם הדפדפן נחסם מול שרת ההעלאה, עוברים דרך סרטון לא מפורסם בדף הפייסבוק. */
async function reelContainer(cfg, video, caption, onStep) {
  const token = cfg.pageToken;
  const base = { media_type: 'REELS', caption, share_to_feed: 'true', access_token: token };
  onStep('מעלה את הסרטון...');
  const direct = await graph(`${cfg.igId}/media`, { ...base, upload_type: 'resumable' }, { method: 'POST' });
  try {
    const res = await fetch(direct.uri, { method: 'POST', headers: { Authorization: `OAuth ${token}`, offset: '0', file_size: String(video.size) }, body: video });
    if (!res.ok || !(await res.json()).success) throw new Error(String(res.status));
    return direct.id;
  } catch (e) {
    console.warn('העלאה ישירה נכשלה', e);
  }
  const up = await graph(`${cfg.pageId}/videos`, { published: 'false', access_token: token }, { method: 'POST', file: video, fileName: 'reel.mp4' });
  let url = '';
  for (let i = 0; i < 40 && !url; i++) {
    const v = await graph(up.id, { fields: 'source,status', access_token: token });
    if (v.status?.video_status === 'ready') url = v.source || '';
    if (v.status?.video_status === 'error') break;
    if (!url) await sleep(3000);
  }
  if (!url) throw new Error('פייסבוק לא הצליחה להכין את הסרטון.');
  return (await graph(`${cfg.igId}/media`, { ...base, video_url: url }, { method: 'POST' })).id;
}

export async function publishReel({ cfg, video, caption, onStep = () => {} }) {
  const id = await reelContainer(cfg, video, caption, onStep);
  onStep('אינסטגרם מעבדת את הסרטון. זה יכול לקחת כמה דקות...');
  await waitReady(id, cfg.pageToken, 100, 'הסרטון');
  return release(cfg, id, onStep);
}

// ---------- תמונה ----------
const bitmap = async (src) => createImageBitmap(src instanceof Blob ? src : await (await fetch(src)).blob());

/** מידות לפוסט: רוחב 1080, ויחס בין 4:5 (לאורך) ל-1.91:1 (לרוחב), לפי הכללים של אינסטגרם */
export function postSize(w, h) {
  const height = Math.round(SIZE / (w / h));
  return { width: SIZE, height: Math.min(1350, Math.max(566, height)) };
}

/** מתאים את תמונת המאמר בלי לחתוך ממנה. אם היחס חורג מהמותר, משלימים ברקע מטושטש של אותה תמונה. */
export async function composeImage(src, withLogo = true) {
  const img = await bitmap(src);
  const { width, height } = postSize(img.width, img.height);
  const canvas = Object.assign(document.createElement('canvas'), { width, height });
  const g = canvas.getContext('2d');
  const draw = (scale) => g.drawImage(img, (width - img.width * scale) / 2, (height - img.height * scale) / 2, img.width * scale, img.height * scale);
  g.fillStyle = '#fff';
  g.fillRect(0, 0, width, height);
  g.filter = 'blur(30px)';
  draw(Math.max(width / img.width, height / img.height) * 1.1);
  g.filter = 'none';
  draw(Math.min(width / img.width, height / img.height));
  if (withLogo) {
    const r = Math.round(height * 0.075), x = 30 + r, y = height - 30 - r;
    g.fillStyle = 'rgba(255,255,255,.88)';
    g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
    const logo = await bitmap('./icons/logo.png');
    g.drawImage(logo, x - r * 0.9, y - r * 0.9, r * 1.8, r * 1.8);
  }
  return new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('לא ניתן ליצור את התמונה'))), 'image/jpeg', 0.92));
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
  notify(isReelDay(cfg, now.dateKey) ? 'סרטון לאינסטגרם: צריך את תמונת המאמר' : 'פוסט לאינסטגרם: צריך את תמונת המאמר', a.title, a.id, 'instagram');
  if (!location.hash || location.hash === '#/') location.hash = '#/instagram/' + a.id;
}

// ---------- מסך התצוגה המקדימה ----------
let draft = {}; // התמונה שהועלתה נשמרת בזיכרון כדי שלא תלך לאיבוד ברענון המסך
let publishing = false;

export async function viewInstagram(id) {
  const a = await getArticle(id);
  if (!a) return '<section class="card"><p>המאמר לא נמצא.</p><a href="#/archive">לארכיון</a></section>';
  const cfg = await igConfig();
  // מאמר שפורסם כתמונה: אפשר לפרסם לו גם סרטון
  const extra = !!a.ig?.publishedAt && a.ig.type !== 'reel';
  if (a.ig?.publishedAt && !(extra && draft.id === id && draft.again)) {
    return `<section class="card"><h2>הפוסט פורסם ✓</h2><p>${esc(a.title)}</p>
      <div class="actions">${a.ig.permalink ? `<a class="btn" href="${esc(a.ig.permalink)}" target="_blank" rel="noopener">לצפייה באינסטגרם</a>` : ''}${extra ? '<button type="button" class="btn" id="ig-again">יצירת סרטון למאמר הזה</button>' : ''}<a class="btn ghost" href="#/article/${a.id}">חזרה למאמר</a></div></section>`;
  }
  if (draft.id !== id || (draft.again && !extra)) draft = { id, file: null, image: null, preview: '', logo: true, mode: isReelDay(cfg, a.date) ? 'reel' : 'photo', video: null, videoUrl: '' };
  const reel = draft.mode === 'reel';
  const hasMusic = !!(await kvGet('igMusic'));
  const caption = a.ig?.caption || buildCaption(a, cfg.footer);
  return `<section class="card ig">
    <h2>תצוגה מקדימה לאינסטגרם</h2>
    <p class="muted small">שום דבר לא מתפרסם בלי לחיצה על "מאשר, לפרסם".</p>
    ${connected(cfg) ? `<p class="muted small">יתפרסם בחשבון <strong dir="ltr">@${esc(cfg.username)}</strong></p>` : '<div class="alert soft">אינסטגרם עוד לא מחובר. <a href="#/settings">לחיבור בהגדרות</a></div>'}
    <div class="days" ${extra ? 'hidden' : ''}>${[['photo', 'פוסט תמונה'], ['reel', 'סרטון (Reel)']].map(([v, l]) => `<label class="chip"><input type="radio" name="ig-mode" value="${v}" ${draft.mode === v ? 'checked' : ''}>${l}</label>`).join('')}</div>
    <h3>1. תמונת המאמר</h3>
    <p>העלו את התמונה של המאמר, כפי שתופיע באתר. אפשר לבחור קובץ, לגרור לכאן או להדביק (Ctrl+V).</p>
    <div id="ig-drop" class="ig-drop">
      <img id="ig-preview" class="ig-preview" alt="התמונה שתתפרסם" ${draft.preview ? `src="${draft.preview}"` : 'hidden'}>
      <label class="btn ghost file">בחירת תמונה<input type="file" id="ig-file" accept="image/*" hidden></label>
    </div>
    <label class="check" ${reel ? 'hidden' : ''}><input type="checkbox" id="ig-logo" ${draft.logo ? 'checked' : ''}> להוסיף את הלוגו בפינה</label>
    <div ${reel ? '' : 'hidden'}>
      <label>כתוביות בסרטון (שורה לכל מסך)<textarea id="ig-lines" rows="7">${esc(a.ig?.reelLines || reelLines(a))}</textarea></label>
      <div class="actions">
        <label class="btn ghost file">${hasMusic ? 'החלפת מוזיקה' : 'בחירת מוזיקה'}<input type="file" id="ig-music" accept="audio/*" hidden></label>
        <span class="muted small">${hasMusic ? 'המוזיקה שמורה ✓ (להחלפה או להאזנה: גם בהגדרות)' : 'בחרו פעם אחת קובץ מוזיקה רגועה (MP3). <a href="https://pixabay.com/music/search/calm%20piano%20harp/" target="_blank" rel="noopener">מוזיקה חינמית ב-Pixabay</a>'}</span>
      </div>
      <div class="actions"><button type="button" class="btn ghost" id="ig-make">יצירת הסרטון (30 שניות)</button></div>
      <video id="ig-video" class="ig-video" controls playsinline ${draft.videoUrl ? `src="${draft.videoUrl}"` : 'hidden'}></video>
    </div>
    <h3>2. קישור למאמר</h3>
    <label>מה הקישור למאמר?<input id="ig-link" type="url" dir="ltr" placeholder="https://el-habriut.co.il/..." value="${esc(a.ig?.link || '')}"></label>
    <h3>3. כיתוב <span class="muted small" id="ig-count"></span></h3>
    <textarea id="ig-caption" rows="14">${esc(caption)}</textarea>
    <div class="actions"><button class="btn" id="ig-publish" ${connected(cfg) && (reel ? draft.video : draft.image) && !publishing ? '' : 'disabled'}>מאשר, לפרסם</button><a class="btn ghost" href="#/article/${a.id}">לא עכשיו</a></div>
    <p id="ig-status" class="small" role="status"></p>
  </section>`;
}

export function bindInstagram(id, { toast, render, autoBackup }) {
  $('#ig-again')?.addEventListener('click', () => {
    draft = { id, again: true, file: null, image: null, preview: '', logo: true, mode: 'reel', video: null, videoUrl: '' };
    render();
  });
  const cap = $('#ig-caption');
  if (!cap) return;
  const status = (t, cls = 'muted') => { const el = $('#ig-status'); if (el) { el.textContent = t; el.className = 'small ' + cls; } };
  const count = () => { $('#ig-count').textContent = `(${cap.value.length} מתוך 2,200 תווים)`; };
  const save = async () => { const a = await getArticle(id); a.ig = { ...a.ig, caption: cap.value, link: $('#ig-link').value.trim(), reelLines: $('#ig-lines').value }; await putArticle(a); };
  const reel = draft.mode === 'reel';
  // שינוי בתמונה, בכתוביות או במוזיקה מבטל את הסרטון שנוצר, כדי שלא יתפרסם סרטון ישן
  const dropVideo = () => {
    if (!draft.video) return;
    URL.revokeObjectURL(draft.videoUrl); draft.video = null; draft.videoUrl = '';
    $('#ig-video').hidden = true;
    if (reel) $('#ig-publish').disabled = true;
  };
  count();
  cap.addEventListener('input', () => { count(); save(); });
  $('#ig-link').addEventListener('input', (e) => { cap.value = withLink(cap.value, e.target.value.trim()); count(); save(); });

  const setImage = async (file) => {
    if (!file?.type.startsWith('image/')) return;
    try {
      status('מתאים את התמונה...');
      const logo = $('#ig-logo').checked;
      const blob = await composeImage(file, logo);
      if (draft.preview) URL.revokeObjectURL(draft.preview);
      dropVideo();
      draft = { ...draft, file, logo, image: blob, preview: URL.createObjectURL(blob) };
      const img = $('#ig-preview'); img.src = draft.preview; img.hidden = false;
      $('#ig-publish').disabled = reel || publishing || !connected(await igConfig());
      const { width, height } = await createImageBitmap(blob);
      status(`התמונה מוכנה: ${width}x${height} פיקסלים`);
    } catch (e) { console.error(e); status('לא הצלחתי לטעון את התמונה: ' + e.message, 'err'); }
  };
  $('#ig-file').addEventListener('change', (e) => setImage(e.target.files[0]));
  $('#ig-logo').addEventListener('change', (e) => { draft.logo = e.target.checked; setImage(draft.file); });
  const drop = $('#ig-drop');
  drop.addEventListener('dragover', (e) => e.preventDefault());
  drop.addEventListener('drop', (e) => { e.preventDefault(); setImage(e.dataTransfer.files[0]); });
  // onpaste ולא addEventListener, כדי שלא יצטברו מאזינים בכל ציור מחדש של המסך
  document.onpaste = (e) => {
    const file = e.clipboardData?.files[0];
    if (file && cap.isConnected) { e.preventDefault(); setImage(file); }
  };

  document.querySelectorAll('[name="ig-mode"]').forEach((r) => r.addEventListener('change', () => { draft.mode = r.value; render(); }));
  $('#ig-lines').addEventListener('input', () => { dropVideo(); save(); });
  $('#ig-music').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    await kvSet('igMusic', file);
    dropVideo(); toast('המוזיקה נשמרה', 'ok'); render();
  });
  $('#ig-make').addEventListener('click', async () => {
    if (!draft.file) { toast('קודם מעלים את תמונת המאמר', 'err'); return; }
    const music = await kvGet('igMusic');
    if (!music) { toast('קודם בוחרים קובץ מוזיקה', 'err'); return; }
    const button = $('#ig-make'), owner = draft;
    dropVideo(); button.disabled = true;
    try {
      const video = await makeReel({ image: owner.file, lines: $('#ig-lines').value, music, mimeType: window.__reelMime || reelMimeType(), seconds: window.__reelSeconds,
        onProgress: (p) => status(`יוצר את הסרטון... ${Math.round(p * 100)}%. השאירו את החלון גלוי.`) });
      if (draft !== owner || !button.isConnected) return; // עברו למסך אחר בזמן ההקלטה
      draft.video = video; draft.videoUrl = URL.createObjectURL(video);
      const v = $('#ig-video'); v.src = draft.videoUrl; v.hidden = false;
      $('#ig-publish').disabled = publishing || !connected(await igConfig());
      status('הסרטון מוכן. צפו בו לפני האישור.');
    } catch (e) { console.error(e); status(e.message, 'err'); }
    button.disabled = false;
  });

  $('#ig-publish').addEventListener('click', async () => {
    if (publishing || !(reel ? draft.video : draft.image)) return;
    if (cap.value.length > 2200) { toast('הכיתוב ארוך מדי לאינסטגרם', 'err'); return; }
    publishing = true; $('#ig-publish').disabled = true;
    const run = async () => {
      const a = await getArticle(id);
      if (a.ig?.publishedAt && !(draft.again && a.ig.type !== 'reel')) return; // כבר פורסם מחלון אחר
      const caption = cap.value, link = $('#ig-link').value.trim();
      const cfg = await igConfig();
      const res = reel
        ? await publishReel({ cfg, video: draft.video, caption, onStep: status })
        : await publish({ cfg, image: draft.image, caption, onStep: status });
      await putArticle({ ...(await getArticle(id)), ig: { ...(await getArticle(id)).ig, caption, link, publishedAt: Date.now(), type: draft.mode, ...res } });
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
  const music = await kvGet('igMusic');
  return `<section class="card ig-settings">
    <h2>אינסטגרם</h2>
    <p class="muted small">${connected(c) ? `מחובר: <strong dir="ltr">@${esc(c.username)}</strong> (דף ${esc(c.pageName)})` : 'לא מחובר.'}</p>
    <label>שעת התצוגה המקדימה<input id="ig-time" type="time" value="${esc(c.time)}"></label>
    <fieldset><legend>מוזיקה לסרטונים</legend>
      ${music ? `<p class="muted small" dir="auto">${esc(music.name || 'קובץ שמור')}</p><audio id="ig-player" controls></audio>` : '<p class="muted small">עוד לא נבחרה מוזיקה.</p>'}
      <div class="actions"><label class="btn ghost file">${music ? 'החלפת מוזיקה' : 'בחירת מוזיקה'}<input type="file" id="ig-music-set" accept="audio/*" hidden></label></div>
    </fieldset>
    <fieldset><legend>ימי סרטון (בשאר ימי הכתיבה: תמונה)</legend>
      <div class="days">${DAY_NAMES.slice(0, 6).map((n, i) => `<label class="chip"><input type="checkbox" data-reel-day="${i}" ${c.reelDays.includes(i) ? 'checked' : ''}>${n}</label>`).join('')}</div>
    </fieldset>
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

let playerUrl = '';
export function bindIgSettings({ toast, render }) {
  if (!$('#ig-time')) return;
  kvGet('igMusic').then((music) => {
    const player = $('#ig-player');
    if (!player || !music) return;
    URL.revokeObjectURL(playerUrl);
    player.src = playerUrl = URL.createObjectURL(music);
  });
  $('#ig-music-set').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    await kvSet('igMusic', file);
    draft = {}; // סרטון שנוצר עם המוזיקה הקודמת לא יתפרסם
    toast('המוזיקה נשמרה', 'ok'); render();
  });
  for (const [sel, key] of [['#ig-time', 'time'], ['#ig-footer', 'footer']]) {
    $(sel).addEventListener('change', async (e) => {
      await saveConfig({ [key]: e.target.value.trim() || DEFAULTS[key] });
      toast('נשמר ✓', 'ok');
    });
  }
  const days = document.querySelectorAll('[data-reel-day]');
  days.forEach((d) => d.addEventListener('change', async () => {
    await saveConfig({ reelDays: [...days].filter((x) => x.checked).map((x) => Number(x.dataset.reelDay)) });
    toast('נשמר ✓', 'ok');
  }));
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
