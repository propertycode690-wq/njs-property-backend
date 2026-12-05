import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import mammoth from 'mammoth';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, '../..');
const outDir = path.resolve(__dirname, '../src/templates/terms');
fs.mkdirSync(outDir, { recursive: true });

const docs = [
  { key: 'level_2_with_valuation', file: 'client_requirements/NJS_Level_2_With_Valuation_Terms.docx' },
  { key: 'level_3_with_valuation', file: 'client_requirements/NJS_Level_3_With_Valuation_Terms.docx' },
  { key: 'level_2_and_valuation_07', file: 'client_requirements/07_Level_2_and_Valuation.docx' },
  { key: 'terms_l2_l3_nov_2024', file: 'client_requirements/TERMS OF ENGAGEMENT - L2_ L3 - NOV 2024.docx' },
  { key: 'rics_standard_valuation', file: 'client_requirements/RICS Standard Valuation Terms and Conditions.docx' },
  { key: 'damp_and_timber', file: 'client_requirements/Damp And Timber Survey T_Cs (1).docx' },
  { key: 'cpr_part_35_expert_witness', file: 'client_requirements/NJS_CPR_Part_35_Expert_Witness_Mandate.docx' },
];

const decodeEntities = (str) =>
  str
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");

const summarize = (key, text) => {
  const phones = [...new Set(text.match(/(?:\+44\s?|0)\d[\d\s-]{8,12}\d/g) || [])];
  const vat = [...new Set(text.match(/VAT[^\n]{0,60}/gi) || [])];
  const emails = [...new Set(text.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) || [])];
  console.log(key, '-> chars:', text.length, 'phones:', phones, 'emails:', emails, 'vat:', vat.slice(0, 4));
};

async function main() {
  for (const d of docs) {
    const abs = path.join(root, d.file);
    const res = await mammoth.extractRawText({ path: abs });
    const text = res.value.replace(/\r\n/g, '\n').trim();
    fs.writeFileSync(path.join(outDir, `${d.key}.md`), text + '\n', 'utf8');
    summarize(d.key, text);
  }

  const htmlPath = path.join(root, 'client_requirements/natasha2798-attachments/Defect Report Terms - Google Docs.html');
  const rawHtml = fs.readFileSync(htmlPath, 'utf8');
  const chunks = [...rawHtml.matchAll(/DOCS_modelChunk\s*=\s*(\{[\s\S]*?\});/g)];
  let plain = '';
  for (const m of chunks) {
    try {
      const obj = JSON.parse(m[1]);
      const arr = Array.isArray(obj?.chunk) ? obj.chunk : [];
      for (const item of arr) {
        if (item && typeof item.s === 'string') plain += item.s;
      }
    } catch {
      // ignore non-JSON chunk
    }
  }
  plain = plain.replace(/[\u0010-\u001f\ue000-\uf8ff]/g, (ch) => (ch === '\n' || ch === '\r' || ch === '\t' ? ch : '')).replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  fs.writeFileSync(path.join(outDir, 'defect_report.md'), plain + '\n', 'utf8');
  summarize('defect_report', plain);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
