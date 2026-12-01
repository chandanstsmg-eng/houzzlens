// Copies the in-browser OCR engine and its English model into web/public/ocr,
// so bill photos can be read on the counter without any outside service.
import { mkdirSync, copyFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const out = 'web/public/ocr';
mkdirSync(out, { recursive: true });
const copy = (from, to = from.split(/[\\/]/).pop()) => { const dest = join(out, to); if (!existsSync(dest)) copyFileSync(from, dest); };
copy('node_modules/tesseract.js/dist/worker.min.js');
for (const f of readdirSync('node_modules/tesseract.js-core')) if (f.endsWith('.wasm.js')) copy(join('node_modules/tesseract.js-core', f));
copy('node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz', 'eng.traineddata.gz');
console.log('OCR files ready in ' + out);
