/* Turns a supplier bill (photo, scan, PDF, Excel, CSV) into text on this computer.
   Used when the server has no AI reader; with AI the file goes to the server as it is. */

export type Progress = (msg: string) => void;

const isImage = (f: File) => /^image\//.test(f.type) || /\.(jpe?g|png|webp|bmp)$/i.test(f.name);
const isPdf = (f: File) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
const isExcel = (f: File) => /\.(xlsx|xlsm)$/i.test(f.name) || f.type.includes('spreadsheetml');
export const kindOf = (f: File) => (isImage(f) ? 'image' : isPdf(f) ? 'pdf' : isExcel(f) ? 'excel' : 'text');

/** Photo: enlarge small images and turn them grey, which OCR reads far better. */
async function prepImage(src: Blob | HTMLCanvasElement): Promise<HTMLCanvasElement> {
  let w: number, h: number, draw: (ctx: CanvasRenderingContext2D, W: number, H: number) => void;
  if (src instanceof HTMLCanvasElement) { w = src.width; h = src.height; draw = (c, W, H) => c.drawImage(src, 0, 0, W, H); }
  else { const bmp = await createImageBitmap(src); w = bmp.width; h = bmp.height; draw = (c, W, H) => c.drawImage(bmp, 0, 0, W, H); }
  const scale = Math.min(3, Math.max(1, 2000 / Math.max(w, h)));
  const cv = document.createElement('canvas');
  cv.width = Math.round(w * scale); cv.height = Math.round(h * scale);
  const ctx = cv.getContext('2d', { willReadFrequently: true })!;
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height);
  ctx.filter = 'grayscale(1)';
  draw(ctx, cv.width, cv.height);
  ctx.filter = 'none';
  cleanForOcr(ctx, cv.width, cv.height);
  return cv;
}

/** Black-and-white, with table borders erased: OCR reads ruled invoice tables badly because the
 *  cell lines touch the letters. Long straight dark runs are lines, never text, so they are removed. */
function cleanForOcr(ctx: CanvasRenderingContext2D, W: number, H: number) {
  const img = ctx.getImageData(0, 0, W, H), d = img.data, n = W * H;
  // threshold from the page's own brightness (a simple Otsu split)
  const hist = new Array(256).fill(0);
  for (let i = 0; i < n; i++) hist[d[i * 4]]++;
  let sumAll = 0; for (let t = 0; t < 256; t++) sumAll += t * hist[t];
  let wB = 0, sumB = 0, best = 0, thr = 160;
  for (let t = 0; t < 256; t++) {
    wB += hist[t]; if (!wB) continue; const wF = n - wB; if (!wF) break;
    sumB += t * hist[t]; const mB = sumB / wB, mF = (sumAll - sumB) / wF, v = wB * wF * (mB - mF) ** 2;
    if (v > best) { best = v; thr = t; }
  }
  const dark = new Uint8Array(n);
  for (let i = 0; i < n; i++) dark[i] = d[i * 4] < thr ? 1 : 0;
  const line = new Uint8Array(n);
  const minH = Math.max(80, W * 0.12), minV = Math.max(50, H * 0.04);
  for (let y = 0; y < H; y++) {
    let run = 0;
    for (let x = 0; x <= W; x++) {
      if (x < W && dark[y * W + x]) { run++; continue; }
      if (run >= minH) for (let k = x - run; k < x; k++) line[y * W + k] = 1;
      run = 0;
    }
  }
  for (let x = 0; x < W; x++) {
    let run = 0;
    for (let y = 0; y <= H; y++) {
      if (y < H && dark[y * W + x]) { run++; continue; }
      if (run >= minV) for (let k = y - run; k < y; k++) line[k * W + x] = 1;
      run = 0;
    }
  }
  for (let i = 0; i < n; i++) { const v = dark[i] && !line[i] ? 0 : 255; d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = v; d[i * 4 + 3] = 255; }
  ctx.putImageData(img, 0, 0);
}

async function ocr(images: (Blob | HTMLCanvasElement)[], progress: Progress) {
  progress('Starting the reader (first time takes a few seconds)…');
  const { createWorker } = await import('tesseract.js');
  const worker = await createWorker('eng', 1, {
    workerPath: '/ocr/worker.min.js', corePath: '/ocr/', langPath: '/ocr/', workerBlobURL: false, gzip: true,
    logger: (m: { status: string; progress: number }) => { if (m.status === 'recognizing text') progress(`Reading the bill… ${Math.round(m.progress * 100)}%`); },
  } as any);
  try {
    // page mode 6 reads the page as one block of rows, which keeps each table row on one line
    await worker.setParameters({ preserve_interword_spaces: '1', tessedit_pageseg_mode: '6' } as any);
    let text = '';
    for (const img of images) {
      const { data } = await worker.recognize(await prepImage(img));
      text += data.text + '\n';
    }
    (window as any).__lastOcr = text;   // read by the automated tests
    return text;
  } finally { await worker.terminate(); }
}

async function pdfText(file: File, progress: Progress) {
  progress('Opening the PDF…');
  const pdfjs = await import('pdfjs-dist');
  const workerUrl = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  const pdf = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise;
  const pages = Math.min(pdf.numPages, 6);
  let text = '';
  for (let i = 1; i <= pages; i++) {
    const page = await pdf.getPage(i);
    const tc = await page.getTextContent();
    // group text pieces into lines by their height on the page, then left to right
    const rows = new Map<number, { x: number; s: string }[]>();
    for (const it of tc.items as any[]) {
      if (!it.str?.trim()) continue;
      const y = Math.round(it.transform[5] / 3);
      (rows.get(y) || rows.set(y, []).get(y)!).push({ x: it.transform[4], s: it.str });
    }
    [...rows.entries()].sort((a, b) => b[0] - a[0]).forEach(([, r]) => { text += r.sort((a, b) => a.x - b.x).map((p) => p.s.trim()).join('  ') + '\n'; });
  }
  if (text.replace(/\s/g, '').length > 80) return text;
  // a scanned PDF has no text inside: draw each page and read it like a photo
  const canvases: HTMLCanvasElement[] = [];
  for (let i = 1; i <= Math.min(pages, 3); i++) {
    const page = await pdf.getPage(i), vp = page.getViewport({ scale: 2 });
    const cv = document.createElement('canvas'); cv.width = vp.width; cv.height = vp.height;
    await page.render({ canvasContext: cv.getContext('2d')!, viewport: vp, canvas: cv } as any).promise;
    canvases.push(cv);
  }
  return ocr(canvases, progress);
}

async function excelText(file: File) {
  const { readSheet } = await import('read-excel-file/browser');
  const rows = (await readSheet(file)) as unknown as unknown[][];
  return (Array.isArray(rows) ? rows : []).map((r) => (r || []).map((c) => (c == null ? '' : String(c))).join('\t')).join('\n');
}

/** Text of any supported bill file, read here in the browser. */
export async function fileToText(file: File, progress: Progress): Promise<string> {
  const k = kindOf(file);
  if (k === 'image') return ocr([file], progress);
  if (k === 'pdf') return pdfText(file, progress);
  if (k === 'excel') { progress('Reading the sheet…'); return excelText(file); }
  return file.text();
}
