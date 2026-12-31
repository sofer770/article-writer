// סרטון Reel של 30 שניות: תמונת המאמר בזום איטי, כתוביות, לוגו ומוזיקה. נוצר כולו בדפדפן, בלי שירות חיצוני.
export const REEL_SECONDS = 30;
const W = 1080, H = 1920;

/** כתוביות אוטומטיות: כותרת, עד ארבע כותרות ביניים, והזמנה לקרוא */
export function reelLines(a) {
  const heads = String(a.body_markdown || '').split('\n')
    .filter((l) => /^##\s/.test(l)).map((l) => l.replace(/^##\s+/, '').replace(/\*\*/g, '').trim())
    .filter((l) => !/שאלות|FAQ|סיכום|לסיום|לסיכום/i.test(l)).slice(0, 4);
  return [a.title, ...heads, 'המאמר המלא באתר המרכז לבריאות טבעית'].join('\n');
}

/** MP4 עם וידאו H.264 ושמע AAC, מה שאינסטגרם דורשת */
export function reelMimeType() {
  return ['video/mp4;codecs=avc1.4d0028,mp4a.40.2', 'video/mp4;codecs=avc1,mp4a.40.2']
    .find((t) => window.MediaRecorder?.isTypeSupported(t)) || '';
}

function wrap(g, text, max) {
  const out = [];
  let line = '';
  for (const word of text.split(/\s+/)) {
    const next = line ? `${line} ${word}` : word;
    if (line && g.measureText(next).width > max) { out.push(line); line = word; } else line = next;
  }
  if (line) out.push(line);
  return out;
}

const canvasOf = (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h });

/** מקליט בזמן אמת. החלון חייב להישאר גלוי, אחרת Chrome עוצר את הציור. */
export async function makeReel({ image, lines, music, mimeType = reelMimeType(), seconds = REEL_SECONDS, onProgress = () => {} }) {
  if (!mimeType) throw new Error('הדפדפן הזה לא יכול להקליט MP4. עדכנו את Chrome.');
  const captions = String(lines).split('\n').map((l) => l.trim()).filter(Boolean);
  if (!captions.length) throw new Error('אין כתוביות.');
  const img = await createImageBitmap(image);
  const logo = await createImageBitmap(await (await fetch('./icons/logo.png')).blob());
  await document.fonts?.load('700 66px Assistant', 'אבג').catch(() => {});

  const bg = canvasOf(W, H);
  const b = bg.getContext('2d');
  const cover = Math.max(W / img.width, H / img.height) * 1.15;
  b.fillStyle = '#2e5e3e'; // רקע לתמונות עם שקיפות
  b.fillRect(0, 0, W, H);
  b.filter = 'blur(40px) brightness(.6)';
  b.drawImage(img, (W - img.width * cover) / 2, (H - img.height * cover) / 2, img.width * cover, img.height * cover);

  const canvas = canvasOf(W, H);
  const g = canvas.getContext('2d');
  // התמונה כולה נכנסת למסגרת שבחלק העליון. הזום האיטי נשאר בתוך המסגרת.
  const fit = Math.min(1000 / img.width, 960 / img.height);
  const bw = img.width * fit, bh = img.height * fit, bx = (W - bw) / 2, by = 260 + (960 - bh) / 2;

  const frame = (t) => {
    g.drawImage(bg, 0, 0);
    const z = 1 + 0.08 * (t / seconds);
    g.save();
    g.beginPath(); g.roundRect(bx, by, bw, bh, 28); g.clip();
    g.drawImage(img, bx - (bw * (z - 1)) / 2, by - (bh * (z - 1)) / 2, bw * z, bh * z);
    g.restore();

    // שורה עליונה: לוגו קטן ולידו שם המרכז (מימין לשמאל)
    g.direction = 'rtl'; g.textAlign = 'right'; g.textBaseline = 'middle';
    g.font = "700 40px Assistant, 'Segoe UI', Arial, sans-serif";
    const name = 'המרכז לבריאות טבעית';
    const tw = g.measureText(name).width, pill = tw + 156, px = (W - pill) / 2;
    g.fillStyle = 'rgba(255,255,255,.94)';
    g.beginPath(); g.roundRect(px, 110, pill, 112, 56); g.fill();
    g.drawImage(logo, px + pill - 108, 118, 96, 96);
    g.fillStyle = '#2e5e3e';
    g.fillText(name, px + pill - 120, 168);

    // כתובת האתר, קבועה בתחתית לכל אורך הסרטון
    g.direction = 'ltr'; g.textAlign = 'center';
    g.font = "700 44px Assistant, 'Segoe UI', Arial, sans-serif";
    const url = 'https://el-habriut.co.il';
    const uw = g.measureText(url).width + 80;
    g.fillStyle = 'rgba(255,255,255,.94)';
    g.beginPath(); g.roundRect((W - uw) / 2, 1650, uw, 92, 46); g.fill();
    g.fillStyle = '#2e5e3e';
    g.fillText(url, W / 2, 1698);

    const part = seconds / captions.length;
    const i = Math.min(captions.length - 1, Math.floor(t / part));
    g.globalAlpha = Math.min(1, (t - i * part) / 0.5);
    g.direction = 'rtl'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.font = "700 62px Assistant, 'Segoe UI', Arial, sans-serif";
    const rows = wrap(g, captions[i], 860).slice(0, 4);
    const boxH = rows.length * 84 + 56;
    g.fillStyle = 'rgba(46,94,62,.9)';
    g.beginPath(); g.roundRect(60, 1245, W - 120, boxH, 28); g.fill();
    g.fillStyle = '#fff';
    rows.forEach((r, n) => g.fillText(r, W / 2, 1245 + 70 + n * 84));
    g.globalAlpha = 1;
  };

  const audio = new AudioContext();
  try {
    await audio.resume();
    const stream = canvas.captureStream(30);
    let source;
    if (music) {
      let buffer;
      try { buffer = await audio.decodeAudioData(await music.arrayBuffer()); } catch { throw new Error('לא הצלחתי לקרוא את קובץ המוזיקה. נסו קובץ MP3 אחר.'); }
      const out = audio.createMediaStreamDestination();
      const gain = audio.createGain();
      const now = audio.currentTime;
      gain.gain.setValueAtTime(0, now);
      gain.gain.linearRampToValueAtTime(1, now + 1.5);
      gain.gain.setValueAtTime(1, now + seconds - 2.5);
      gain.gain.linearRampToValueAtTime(0, now + seconds);
      source = Object.assign(audio.createBufferSource(), { buffer, loop: true });
      source.connect(gain).connect(out);
      stream.addTrack(out.stream.getAudioTracks()[0]);
    }
    frame(0);
    const rec = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 6_000_000, audioBitsPerSecond: 128_000 });
    const chunks = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    const stopped = new Promise((res, rej) => { rec.onstop = res; rec.onerror = (e) => rej(e.error); });
    rec.start(1000);
    source?.start();
    const start = performance.now();
    try {
      await new Promise((resolve, reject) => {
        const tick = () => {
          if (document.hidden) return done(new Error('ההקלטה הופסקה כי החלון הוסתר. לחצו שוב והשאירו אותו גלוי.'));
          const t = (performance.now() - start) / 1000;
          if (t >= seconds) return done();
          frame(t); onProgress(t / seconds); requestAnimationFrame(tick);
        };
        const onHide = () => document.hidden && tick();
        const done = (err) => { document.removeEventListener('visibilitychange', onHide); err ? reject(err) : resolve(); };
        document.addEventListener('visibilitychange', onHide);
        tick();
      });
    } finally {
      source?.stop();
      rec.stop();
      stream.getTracks().forEach((t) => t.stop());
    }
    await stopped;
    return new Blob(chunks, { type: 'video/mp4' });
  } finally {
    await audio.close();
  }
}
