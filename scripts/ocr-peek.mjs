// Dev helper: prints OCR text for an image, using the same engine and model as the browser. Usage: node scripts/ocr-peek.mjs <image>
import { createWorker } from 'tesseract.js';
import { resolve } from 'node:path';

const worker = await createWorker('eng', 1, { langPath: resolve('web/public/ocr'), gzip: true });
await worker.setParameters({ preserve_interword_spaces: '1' });
const { data } = await worker.recognize(process.argv[2]);
console.log(data.text);
await worker.terminate();
