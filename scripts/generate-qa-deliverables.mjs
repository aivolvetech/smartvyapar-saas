import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { chromium } from 'playwright';

const root = process.cwd();
const outDir = path.resolve(root, 'docs/deliverables');
fs.mkdirSync(outDir, { recursive: true });

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escapeXml(text) {
  return escapeHtml(text).replace(/'/g, '&apos;');
}

// Minimal pure-Node ZIP builder (STORE + DEFLATE) for valid DOCX & XLSX OOXML archives
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function buildZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const { name, data } of entries) {
    const raw = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');
    const compressed = zlib.deflateRawSync(raw);
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = crc32(raw);

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(8, 8); // DEFLATE
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    nameBuf.copy(local, 30);

    localParts.push(local, compressed);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);

    centralParts.push(central);
    offset += local.length + compressed.length;
  }

  const centralSize = centralParts.reduce((s, b) => s + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

function mdToHtml(md, baseDir) {
  const lines = md.split(/\r?\n/);
  const out = [];
  let inList = false;
  let inTable = false;

  const closeBlocks = () => {
    if (inList) {
      out.push('</ul>');
      inList = false;
    }
    if (inTable) {
      out.push('</tbody></table>');
      inTable = false;
    }
  };

  const inline = (s) =>
    escapeHtml(s)
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/\*([^*]+)\*/g, '<em>$1</em>');

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) {
      closeBlocks();
      continue;
    }
    const imgMatch = line.match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
    if (imgMatch) {
      closeBlocks();
      const imgAbs = path.resolve(baseDir, imgMatch[2]);
      if (fs.existsSync(imgAbs)) {
        const b64 = fs.readFileSync(imgAbs).toString('base64');
        out.push(
          `<figure><img src="data:image/png;base64,${b64}" alt="${escapeHtml(imgMatch[1])}" /><figcaption>${escapeHtml(imgMatch[1])}</figcaption></figure>`
        );
      }
      continue;
    }
    if (line.startsWith('|')) {
      closeBlocks(); // close list if open
      const cells = line.split('|').slice(1, -1).map((c) => c.trim());
      if (cells.every((c) => /^:?-+:?$/.test(c))) continue;
      if (!inTable) {
        out.push('<table><thead><tr>' + cells.map((c) => `<th>${inline(c)}</th>`).join('') + '</tr></thead><tbody>');
        inTable = true;
      } else {
        out.push('<tr>' + cells.map((c) => `<td>${inline(c)}</td>`).join('') + '</tr>');
      }
      continue;
    }
    if (inTable) {
      out.push('</tbody></table>');
      inTable = false;
    }
    if (line.startsWith('# ')) {
      closeBlocks();
      out.push(`<h1>${inline(line.slice(2))}</h1>`);
    } else if (line.startsWith('## ')) {
      closeBlocks();
      out.push(`<h2>${inline(line.slice(3))}</h2>`);
    } else if (line.startsWith('### ')) {
      closeBlocks();
      out.push(`<h3>${inline(line.slice(4))}</h3>`);
    } else if (line.startsWith('> ')) {
      closeBlocks();
      out.push(`<blockquote>${inline(line.slice(2))}</blockquote>`);
    } else if (/^[-*]\s+/.test(line) || /^\d+\.\s+/.test(line)) {
      if (!inList) {
        out.push('<ul>');
        inList = true;
      }
      const item = line.replace(/^([-*]|\d+\.)\s+/, '');
      out.push(`<li>${inline(item)}</li>`);
    } else {
      closeBlocks();
      out.push(`<p>${inline(line)}</p>`);
    }
  }
  closeBlocks();
  return out.join('\n');
}

function wrapDocument(title, subtitle, bodyHtml) {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  body { font-family: 'Segoe UI', Arial, sans-serif; color: #1e293b; font-size: 11px; line-height: 1.55; margin: 0; }
  .cover { page-break-after: always; padding: 80px 40px; border: 2px solid #0f172a; border-radius: 10px; background: #f8fafc; }
  .brand { font-size: 13px; letter-spacing: 1.5px; color: #0369a1; font-weight: 700; text-transform: uppercase; }
  .cover h1 { font-size: 28px; color: #0f172a; margin: 16px 0 8px; border: none; }
  .cover p { font-size: 14px; color: #475569; }
  h1 { font-size: 18px; color: #0f172a; border-bottom: 2px solid #0369a1; padding-bottom: 4px; margin-top: 24px; page-break-after: avoid; }
  h2 { font-size: 14px; color: #0369a1; margin-top: 16px; page-break-after: avoid; }
  h3 { font-size: 12px; color: #334155; margin-top: 12px; }
  p, li { margin: 4px 0; }
  code { background: #f1f5f9; padding: 1px 4px; border-radius: 3px; font-family: Consolas, monospace; font-size: 10px; }
  blockquote { border-left: 3px solid #0369a1; background: #f0f9ff; padding: 8px 12px; margin: 10px 0; }
  table { width: 100%; border-collapse: collapse; margin: 10px 0; font-size: 10px; }
  th, td { border: 1px solid #cbd5e1; padding: 5px 7px; text-align: left; }
  th { background: #e2e8f0; color: #0f172a; }
  figure { margin: 10px 0; page-break-inside: avoid; text-align: center; }
  figure img { max-width: 100%; max-height: 290px; border: 1px solid #cbd5e1; border-radius: 4px; }
  figcaption { font-size: 9px; color: #64748b; margin-top: 3px; }
  .section-break { page-break-before: always; }
</style>
</head>
<body>
  <div class="cover">
    <div class="brand">AIVOLVE Tech — Smart Vyapar RDMS</div>
    <h1>${escapeHtml(title)}</h1>
    <p>${escapeHtml(subtitle)}</p>
    <p><strong>Branch:</strong> feature/enterprise-saas-foundation / qa/full-e2e-validation-user-manual</p>
    <p><strong>Edition:</strong> Phase 1 Web SaaS Release</p>
  </div>
  ${bodyHtml}
</body>
</html>`;
}

async function generatePdfs() {
  const candidates = [
    process.env.CHROMIUM_EXECUTABLE_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
  ].filter(Boolean);
  const executablePath = candidates.find((p) => fs.existsSync(p));
  const browser = await chromium.launch({ headless: true, executablePath });

  try {
    const manualDir = path.resolve(root, 'docs/user-manual');
    const qaDir = path.resolve(root, 'docs/qa');

    const manualFiles = [
      '01-QUICK-START.md',
      '02-FIRST-TIME-LOGIN-AND-MFA.md',
      '03-INITIAL-COMPANY-SETUP.md',
      '04-DATA-IMPORT-GUIDE.md',
      '05-USER-ROLES-AND-PERMISSIONS.md',
      '06-MASTER-DATA-AND-PRICING.md',
      '07-PURCHASE-MANAGEMENT.md',
      '08-INVENTORY-AND-WAREHOUSE.md',
      '09-SALES-GST-BILLING-AND-POS.md',
      '10-ACCOUNTING-AND-BANKING.md',
      '11-DISTRIBUTION-MANAGEMENT.md',
      '12-REPORTS-AND-EXPORTS.md',
      '13-CUSTOMIZATION-AND-WORKFLOWS.md',
      '14-PLATFORM-ADMIN-GUIDE.md'
    ];
    const qaFiles = [
      'FULL-E2E-TEST-REPORT.md',
      'TEST-COVERAGE-MATRIX.md',
      'DEFECT-REGISTER.md',
      'SECURITY-VALIDATION-REPORT.md',
      'FINANCIAL-RECONCILIATION-REPORT.md',
      'PERFORMANCE-REPORT.md',
      'UI-UX-AUDIT.md',
      'RELEASE-READINESS-REPORT.md'
    ];

    const renderPdf = async (outName, title, subtitle, html) => {
      const page = await browser.newPage();
      await page.setContent(html, { waitUntil: 'load' });
      await page.pdf({
        path: path.join(outDir, outName),
        format: 'A4',
        margin: { top: '18mm', bottom: '18mm', left: '14mm', right: '14mm' },
        printBackground: true,
        displayHeaderFooter: true,
        headerTemplate: `<div style="font-size:8px;color:#64748b;width:100%;padding:0 14mm;">Smart Vyapar RDMS — ${escapeHtml(title)}</div>`,
        footerTemplate: `<div style="font-size:8px;color:#64748b;width:100%;text-align:right;padding:0 14mm;">AIVOLVE Tech | Page <span class="pageNumber"></span> of <span class="totalPages"></span></div>`
      });
      await page.close();
    };

    const completeHtml = manualFiles
      .map((f, idx) => `${idx > 0 ? '<div class="section-break"></div>' : ''}${mdToHtml(fs.readFileSync(path.join(manualDir, f), 'utf8'), manualDir)}`)
      .join('\n');
    await renderPdf(
      'Smart-Vyapar-RDMS-Complete-User-Manual.pdf',
      'Complete User Manual',
      'End-to-End Setup, Operations, Accounting & Distribution Guide with Screenshots',
      wrapDocument('Smart Vyapar RDMS — Complete User Manual', 'End-to-End Setup, Operations, Accounting & Distribution Guide', completeHtml)
    );

    const hinglishHtml = mdToHtml(fs.readFileSync(path.join(manualDir, '16-HINGLISH-QUICK-START.md'), 'utf8'), manualDir);
    await renderPdf(
      'Smart-Vyapar-RDMS-Hinglish-Quick-Start.pdf',
      'Hinglish Quick-Start Guide',
      'Easy Hinglish Onboarding & Daily Operations Guide for Indian Distributors',
      wrapDocument('Smart Vyapar RDMS — Hinglish Quick-Start Guide', 'Aasan Hinglish Onboarding & Daily Billing Guide', hinglishHtml)
    );

    const practiceHtml = mdToHtml(fs.readFileSync(path.join(manualDir, '15-BUSINESS-PRACTICE-GUIDE.md'), 'utf8'), manualDir);
    await renderPdf(
      'Smart-Vyapar-RDMS-Business-Practice-Guide.pdf',
      'Business Practice Guide',
      'End-of-Day, Month-End, Year-End Closing & Troubleshooting Playbook',
      wrapDocument('Smart Vyapar RDMS — Business Practice Guide', 'Operational Checklists & Troubleshooting Playbook', practiceHtml)
    );

    const qaHtml = qaFiles
      .map((f, idx) => `${idx > 0 ? '<div class="section-break"></div>' : ''}${mdToHtml(fs.readFileSync(path.join(qaDir, f), 'utf8'), qaDir)}`)
      .join('\n');
    await renderPdf(
      'Smart-Vyapar-RDMS-QA-Report.pdf',
      'QA & Release Readiness Report',
      'E2E Validation, Security, Financial Reconciliation, Performance & UI/UX Audit',
      wrapDocument('Smart Vyapar RDMS — QA & Release Readiness Report', 'Phase 1 Enterprise SaaS Validation Evidence', qaHtml)
    );
  } finally {
    await browser.close();
  }
}

function generateDocx() {
  const manualDir = path.resolve(root, 'docs/user-manual');
  const files = fs.readdirSync(manualDir).filter((f) => f.endsWith('.md')).sort();
  const paragraphs = [];
  for (const f of files) {
    const lines = fs.readFileSync(path.join(manualDir, f), 'utf8').split(/\r?\n/);
    for (const raw of lines) {
      const line = raw.trim();
      if (!line || line.startsWith('![')) continue;
      const isHeading = line.startsWith('#');
      const clean = line.replace(/^#+\s*/, '');
      if (isHeading) {
        paragraphs.push(
          `<w:p><w:pPr><w:spacing w:before="160" w:after="80"/></w:pPr><w:r><w:rPr><w:b/><w:sz w:val="28"/></w:rPr><w:t xml:space="preserve">${escapeXml(clean)}</w:t></w:r></w:p>`
        );
      } else {
        paragraphs.push(
          `<w:p><w:r><w:t xml:space="preserve">${escapeXml(clean)}</w:t></w:r></w:p>`
        );
      }
    }
  }

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>${paragraphs.join('')}<w:sectPr/></w:body>
</w:document>`;

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;

  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

  const zipBuf = buildZip([
    { name: '[Content_Types].xml', data: contentTypes },
    { name: '_rels/.rels', data: rels },
    { name: 'word/document.xml', data: documentXml }
  ]);
  fs.writeFileSync(path.join(outDir, 'Smart-Vyapar-RDMS-Complete-User-Manual.docx'), zipBuf);
}

function generateXlsx() {
  const checklistMd = fs.readFileSync(path.resolve(root, 'docs/qa/MANUAL-UAT-CHECKLIST.md'), 'utf8');
  const rows = [];
  for (const raw of checklistMd.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line.startsWith('|')) continue;
    const cells = line.split('|').slice(1, -1).map((c) => c.trim());
    if (cells.every((c) => /^:?-+:?$/.test(c))) continue;
    rows.push(cells);
  }

  const colRef = (idx) => String.fromCharCode(65 + idx);
  const sheetRows = rows
    .map((cells, rIdx) => {
      const rNum = rIdx + 1;
      const cXml = cells
        .map(
          (val, cIdx) =>
            `<c r="${colRef(cIdx)}${rNum}" t="inlineStr"><is><t>${escapeXml(val)}</t></is></c>`
        )
        .join('');
      return `<row r="${rNum}">${cXml}</row>`;
    })
    .join('');

  const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>${sheetRows}</sheetData>
</worksheet>`;

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="UAT Checklist" sheetId="1" r:id="rId1"/></sheets>
</workbook>`;

  const workbookRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
</Relationships>`;

  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>`;

  const zipBuf = buildZip([
    { name: '[Content_Types].xml', data: contentTypes },
    { name: '_rels/.rels', data: rootRels },
    { name: 'xl/workbook.xml', data: workbookXml },
    { name: 'xl/_rels/workbook.xml.rels', data: workbookRels },
    { name: 'xl/worksheets/sheet1.xml', data: sheetXml }
  ]);
  fs.writeFileSync(path.join(outDir, 'Smart-Vyapar-RDMS-UAT-Checklist.xlsx'), zipBuf);
}

await generatePdfs();
generateDocx();
generateXlsx();
console.info('Generated QA deliverables in', outDir);
