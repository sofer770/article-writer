import { Document, Packer, Paragraph, TextRun, HeadingLevel, AlignmentType, LevelFormat } from 'docx';

const FONT = { ascii: 'Arial', hAnsi: 'Arial', cs: 'Arial' };
const LANG = { value: 'he-IL', bidirectional: 'he-IL' };

// "טקסט **מודגש** טקסט" -> runs
function runs(text, opts = {}) {
  const out = [];
  const parts = String(text).split(/(\*\*[^*]+\*\*)/g).filter(Boolean);
  for (const p of parts) {
    const bold = p.startsWith('**') && p.endsWith('**');
    out.push(new TextRun({
      text: bold ? p.slice(2, -2) : p,
      bold: bold || opts.bold, boldComplexScript: bold || opts.bold,
      rightToLeft: true, font: FONT, language: LANG,
      size: opts.size, sizeComplexScript: opts.size, color: opts.color,
    }));
  }
  return out;
}

const para = (children, extra = {}) => new Paragraph({ bidirectional: true, alignment: AlignmentType.RIGHT, children, ...extra });

function mdToParagraphs(md) {
  const out = [];
  const lines = String(md).replace(/\r/g, '').split('\n');
  for (let raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    let m;
    if ((m = line.match(/^###\s+(.*)/))) out.push(para(runs(m[1].replace(/\*\*/g, '')), { heading: HeadingLevel.HEADING_3 }));
    else if ((m = line.match(/^##\s+(.*)/))) out.push(para(runs(m[1].replace(/\*\*/g, '')), { heading: HeadingLevel.HEADING_2 }));
    else if ((m = line.match(/^#\s+(.*)/))) out.push(para(runs(m[1].replace(/\*\*/g, '')), { heading: HeadingLevel.HEADING_2 }));
    else if ((m = line.match(/^[-*•]\s+(.*)/))) out.push(para(runs(m[1]), { numbering: { reference: 'bul', level: 0 } }));
    else if ((m = line.match(/^\d+[.)]\s+(.*)/))) out.push(para(runs(m[1]), { numbering: { reference: 'num', level: 0 } }));
    else out.push(para(runs(line), { alignment: AlignmentType.BOTH }));
  }
  return out;
}

export async function articleToDocx(a) {
  const seo = [
    para(runs('פרטי SEO'), { heading: HeadingLevel.HEADING_2, pageBreakBefore: true }),
    para([...runs('מילת מפתח ראשית: ', { bold: true }), ...runs(a.main_keyword || '')]),
    para([...runs('תיאור מטא: ', { bold: true }), ...runs(a.meta_description || '')]),
    para([...runs('תגיות: ', { bold: true }), ...runs((a.tags || []).join(', '))]),
    para(runs('מילות מפתח זנב ארוך:', { bold: true })),
    ...(a.long_tail_keywords || []).map((k) => para(runs(k), { numbering: { reference: 'bul', level: 0 } })),
    ...(a.image_prompt ? [
      para(runs('תיאור תמונה ל-Gemini', { bold: true }), { spacing: { before: 240 } }),
      new Paragraph({ alignment: AlignmentType.LEFT, children: [new TextRun({ text: a.image_prompt, font: FONT })] }),
    ] : []),
  ];

  const indent = { left: 0, right: 720, hanging: 360 };
  const doc = new Document({
    creator: 'המרכז לבריאות טבעית',
    title: a.title,
    styles: {
      default: {
        document: { run: { font: FONT, size: 24, sizeComplexScript: 24, rightToLeft: true, language: LANG }, paragraph: { spacing: { after: 160, line: 300 } } },
        heading1: { run: { font: FONT, size: 40, sizeComplexScript: 40, bold: true, boldComplexScript: true, color: '2E5E3E' }, paragraph: { spacing: { after: 240 } } },
        heading2: { run: { font: FONT, size: 32, sizeComplexScript: 32, bold: true, boldComplexScript: true, color: '2E5E3E' }, paragraph: { spacing: { before: 320, after: 120 } } },
        heading3: { run: { font: FONT, size: 27, sizeComplexScript: 27, bold: true, boldComplexScript: true, color: '4A7C59' }, paragraph: { spacing: { before: 200, after: 80 } } },
      },
    },
    numbering: {
      config: [
        { reference: 'bul', levels: [{ level: 0, format: LevelFormat.BULLET, text: '•', alignment: AlignmentType.RIGHT, style: { paragraph: { indent } } }] },
        { reference: 'num', levels: [{ level: 0, format: LevelFormat.DECIMAL, text: '%1.', alignment: AlignmentType.RIGHT, style: { paragraph: { indent } } }] },
      ],
    },
    sections: [{
      properties: { page: { margin: { top: 1200, bottom: 1200, left: 1200, right: 1200 } } },
      children: [
        para(runs(a.title), { heading: HeadingLevel.HEADING_1 }),
        ...mdToParagraphs(a.body_markdown),
        ...seo,
      ],
    }],
  });
  return Packer.toBlob(doc);
}

export function docxFileName(a) {
  const safe = String(a.title || 'מאמר').replace(/[\\/:*?"<>|]+/g, '').trim().slice(0, 80);
  return `${a.date} - ${safe}.docx`;
}
