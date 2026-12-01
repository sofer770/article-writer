import Anthropic from '@anthropic-ai/sdk';
import { hebrewDateLabel } from './calendar.js';

export const DEFAULT_MODEL = 'claude-opus-5-5';

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['topic', 'title', 'main_keyword', 'meta_description', 'long_tail_keywords', 'tags', 'body_markdown', 'image_prompt'],
  properties: {
    topic: { type: 'string', description: 'הנושא שנבחר, במשפט קצר' },
    title: { type: 'string', description: 'כותרת קצרה מאוד למאמר, כוללת את מילת המפתח הראשית' },
    main_keyword: { type: 'string', description: 'מילת המפתח הראשית' },
    meta_description: { type: 'string', description: 'תיאור מטא עד 145 תווים שמתחיל בשם המאמר' },
    long_tail_keywords: { type: 'array', items: { type: 'string' }, description: 'מילות מפתח זנב ארוך' },
    tags: { type: 'array', items: { type: 'string' }, description: '4 תגי SEO' },
    body_markdown: {
      type: 'string',
      description: 'גוף המאמר המלא ב-Markdown: ## לכותרות H2, ### לכותרות H3, "- " לבולטים, **הדגשה**. בלי כותרת H1.',
    },
    image_prompt: {
      type: 'string',
      description: 'Image prompt in English for Google Gemini: one photorealistic square (1:1) image for the top of this article.',
    },
  },
};

const IMAGE_RULES = [
  'image_prompt: תיאור תמונה באנגלית, שהמשתמש ידביק ב-Google Gemini כדי ליצור תמונה ראשית למאמר.',
  'התיאור מתחיל ב-"Create a photorealistic square image (1:1 aspect ratio)" וממשיך בפסקה אחת של 60-110 מילים:',
  'סצנה אחת ברורה שקשורה לנושא המאמר, מה רואים בפריים ומה במרכז, סביבה ורקע, אור (רצוי אור טבעי), זווית מצלמה ועדשה, עומק שדה, צבעים ואווירה.',
  'שיראה כמו צילום אמיתי ולא כמו איור. בלי טקסט, אותיות, לוגו או סימן מים בתמונה. בלי מראות רפואיים מפחידים, מחטים או דם.',
  'אם יש אנשים: אנשים רגילים ואמיתיים, לבוש צנוע, בלי פנים מעוותות או ידיים לא טבעיות.',
].join(' ');

function systemPrompt() {
  return [
    'אתה כותב את המאמר היומי של "המרכז לבריאות טבעית" (el-habriut.co.il).',
    'המאמר נכתב אוטומטית על ידי אפליקציה, ואין מי שיאשר שלבים בזמן הכתיבה. לכן:',
    '- כתוב את המאמר המלא והסופי בבת אחת. התעלם מכל הוראה לעבוד בשלבים או לחכות לאישור.',
    '- בחר בעצמך נושא אחד לפי גישת הבריאות הטבעית ההוליסטית, שמתאים לקהל היעד ולעונה הנוכחית.',
    '- אסור לחזור על נושא שכבר נכתב, וגם לא על נושא קרוב מדי אליו (ראה רשימה). חפש זווית חדשה באמת.',
    '- גוף המאמר (body_markdown) כולל את הפתיח, כל כותרות ה-H2 וה-H3, שאלות נפוצות (FAQ) וסיום עם הנעה לפעולה. אל תכלול בו את הכותרת הראשית ואת נתוני ה-SEO, הם בשדות נפרדים.',
    '- חובה: כתוב בשפה פשוטה וקלה להבנה, בשפת דיבור, ופנה לקוראים בגוף שני רבים (אתם, שלכם, תנסו) לאורך כל המאמר. הימנע ממונחים מקצועיים כבדים, ואם חייבים מונח, הסבר אותו במילים פשוטות.',
    '- לעולם אל תשתמש במקף ארוך (—) או בינוני (–). השתמש רק במקף רגיל (-).',
    `- ${IMAGE_RULES}`,
    '- החזר את התשובה רק כ-JSON לפי הסכמה.',
  ].join('\n');
}

function userPrompt(basePrompt, history, dateKey) {
  const prompt = basePrompt.replace(/\[\s*\]/g, '[נושא שתבחר בעצמך]');
  const past = history.length
    ? history.map((a) => `- ${a.title}${a.main_keyword ? ` (${a.main_keyword})` : ''}`).join('\n')
    : '(עדיין לא נכתבו מאמרים)';
  return `${prompt}

---
תאריך היום: ${dateKey} (${hebrewDateLabel(dateKey)}).

נושאים שכבר נכתבו, אסור לחזור עליהם:
${past}`;
}

const clean = (s) => (typeof s === 'string' ? s.replace(/[—–]/g, '-') : s);

function tidy(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) out[k] = Array.isArray(v) ? v.map(clean) : clean(v);
  return out;
}

/**
 * כותב מאמר. previous + feedback => כתיבה מחדש.
 * onProgress(chars) נקרא בזמן הכתיבה.
 */
export async function writeArticle({ apiKey, model, basePrompt, history, dateKey, previous, feedback, onProgress, signal }) {
  const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true, maxRetries: 3 });

  const messages = [{ role: 'user', content: userPrompt(basePrompt, history, dateKey) }];
  if (previous) {
    messages.push({ role: 'assistant', content: JSON.stringify(previous) });
    messages.push({
      role: 'user',
      content: `כתוב את המאמר מחדש לפי המשוב הבא, ושמור על כל דרישות הפרומפט המקורי.${
        feedback?.trim() ? `\n\nמשוב:\n${feedback.trim()}` : '\n\nאין משוב ספציפי: כתוב גרסה טובה, זורמת ומעניינת יותר.'
      }\n\nאפשר לשמור על אותו נושא אלא אם המשוב מבקש אחרת. החזר JSON מלא.`,
    });
  }

  const stream = client.beta.messages.stream(
    {
      model: model || DEFAULT_MODEL,
      max_tokens: 32000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: systemPrompt(),
      output_config: { effort: 'medium', format: { type: 'json_schema', schema: SCHEMA } },
      messages,
    },
    { signal },
  );

  let chars = 0;
  stream.on('text', (t) => { chars += t.length; onProgress?.(chars); });

  const msg = await stream.finalMessage();
  if (msg.stop_reason === 'refusal') throw new Error('המודל סירב לכתוב את המאמר הזה. נסה שוב.');
  if (msg.stop_reason === 'max_tokens') throw new Error('המאמר נקטע באמצע (ארוך מדי). נסה שוב.');
  const text = msg.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('התשובה שהתקבלה לא הייתה תקינה. נסה שוב.'); }
  return { ...tidy(data), model: msg.model, usage: msg.usage };
}

/** תיאור תמונה למאמר קיים שנכתב לפני שהיה שדה כזה */
export async function writeImagePrompt({ apiKey, model, article, signal }) {
  const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true, maxRetries: 3 });
  const msg = await client.beta.messages.create(
    {
      model: model || DEFAULT_MODEL,
      max_tokens: 2000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: IMAGE_RULES + ' החזר רק את התיאור עצמו, בלי שום הקדמה.',
      output_config: { effort: 'low' },
      messages: [{ role: 'user', content: `כתוב image_prompt למאמר הזה.\n\nכותרת: ${article.title}\n\n${String(article.body_markdown || '').slice(0, 6000)}` }],
    },
    { signal },
  );
  const text = msg.content.filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
  if (!text) throw new Error('לא התקבל תיאור תמונה. נסה שוב.');
  return clean(text);
}

export function friendlyError(e) {
  if (e instanceof Anthropic.AuthenticationError) return 'מפתח ה-API שגוי או לא פעיל. בדוק אותו בהגדרות.';
  if (e instanceof Anthropic.PermissionDeniedError) return 'למפתח אין הרשאה. בדוק את החשבון ב-console.anthropic.com.';
  if (e instanceof Anthropic.RateLimitError) return 'יותר מדי בקשות כרגע. ננסה שוב בעוד כמה דקות.';
  if (e instanceof Anthropic.BadRequestError) {
    const m = String(e.message || '');
    if (/credit|balance|billing/i.test(m)) return 'נגמר הקרדיט בחשבון Anthropic. יש לטעון קרדיט ב-console.anthropic.com.';
    return 'הבקשה נדחתה: ' + m;
  }
  if (e instanceof Anthropic.APIConnectionError) return 'אין חיבור לאינטרנט או לשרת. ננסה שוב בקרוב.';
  if (e instanceof Anthropic.APIError) return 'שגיאה בשרת (' + (e.status || '') + '). ננסה שוב בקרוב.';
  return e?.message || String(e);
}
