import { normalizeLabel, suggestFromText, variants } from './catalog.js';

const assets = new URL('./vendor/vision/', import.meta.url);
const ocrAssets = new URL('./vendor/ocr/', import.meta.url);
const frameWidth = 224;
let visionTask;
let ocrTask;
let textWorker;
let textQueue = Promise.resolve();
let barcodeTask;
let wasmBarcodeTask;
const androidReader = window.MonsterTextRecognition;
const pendingText = new Map();
let nextTextRequest = 0;

if (androidReader) {
  androidReader.onmessage = event => {
    try {
      const { id, text } = JSON.parse(event.data);
      pendingText.get(id)?.(typeof text === 'string' ? text : null);
    } catch {
      // Ignore an invalid response and let the timeout settle the request.
    }
  };
}

let ocrWarmed = false;
export function prepareRecognition() {
  if (ocrWarmed) return;
  if (!androidReader && !window.MonsterCamera) {
    getTextWorker().catch(() => {});
    loadBarcodes().catch(() => {});
    loadWasmBarcode().catch(() => {});
    ocrWarmed = true;
    return;
  }
  if (!androidReader) return;
  try {
    androidReader.postMessage('warmup');
    ocrWarmed = true;
  } catch {
    // The capture will still attempt recognition.
  }
}

function readAndroidFrame(frame, timeout = 5000) {
  return new Promise(resolve => {
    const id = ++nextTextRequest;
    const complete = text => {
      clearTimeout(timer);
      pendingText.delete(id);
      resolve(text);
    };
    const timer = setTimeout(() => complete(null), timeout);
    pendingText.set(id, complete);
    try {
      androidReader.postMessage(JSON.stringify({ id, image: frame.toDataURL('image/jpeg', .93) }));
    } catch {
      complete(null);
    }
  });
}

function loadClassicScript(url, name) {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = url.href;
    script.onload = () => window[name] ? resolve(window[name]) : reject(new Error(name));
    script.onerror = () => {
      script.remove();
      reject(new Error(name));
    };
    document.head.append(script);
  });
}

function loadBarcodes() {
  barcodeTask ??= Promise.all([
    window.ZXing ?? loadClassicScript(new URL('./vendor/zxing/zxing.min.js', import.meta.url), 'ZXing'),
    loadBarcodeCatalog(),
  ]).catch(error => { barcodeTask = null; throw error; });
  return barcodeTask;
}

export async function lookupBarcode(code) {
  return barcodeVariant(await loadBarcodeCatalog(), code);
}

let barcodeCatalog;
function loadBarcodeCatalog() {
  barcodeCatalog ??= fetch(new URL('./barcodes.json', import.meta.url)).then(response => {
    if (!response.ok) throw new Error('Códigos de barras indisponíveis.');
    return response.json();
  }).catch(error => { barcodeCatalog = null; throw error; });
  return barcodeCatalog;
}

function barcodeVariant(catalog, code) {
  const id = catalog[code.padStart(13, '0')];
  return Object.hasOwn(variants, id) ? id : '';
}

function loadWasmBarcode() {
  const root = new URL('./vendor/zxing-wasm/', import.meta.url);
  wasmBarcodeTask ??= (async () => {
    const reader = window.ZXingWASM ?? await loadClassicScript(new URL('reader.js', root), 'ZXingWASM');
    await reader.prepareZXingModule({
      overrides: { locateFile: name => new URL(name, root).href },
      fireImmediately: true,
    });
    return reader;
  })().catch(error => { wasmBarcodeTask = null; throw error; });
  return wasmBarcodeTask;
}

async function readWasmBarcode(frames) {
  const [reader, catalog] = await Promise.all([loadWasmBarcode(), loadBarcodeCatalog()]);
  const options = { formats: ['EAN13', 'UPCA'], minLineCount: 1, maxNumberOfSymbols: 4 };
  const matches = new Set();
  for (const frame of frames) {
    const pixels = frame.getContext('2d').getImageData(0, 0, frame.width, frame.height);
    const codes = await reader.readBarcodes(pixels, options);
    for (const code of codes) {
      const variant = barcodeVariant(catalog, code.text);
      if (variant) matches.add(variant);
    }
    if (matches.size) return matches.size === 1 ? matches.values().next().value : '';
  }
  return '';
}

export async function identifyBarcode(frame, ...alternateFrames) {
  const decoded = await readWasmBarcode([frame, ...alternateFrames]).catch(() => '');
  if (decoded) return decoded;
  const [zxing, catalog] = await loadBarcodes();
  const reader = new zxing.MultiFormatReader();
  const hints = new Map([
    [zxing.DecodeHintType.POSSIBLE_FORMATS, [zxing.BarcodeFormat.EAN_13, zxing.BarcodeFormat.UPC_A]],
    [zxing.DecodeHintType.TRY_HARDER, true],
  ]);
  reader.setHints(hints);
  const sample = document.createElement('canvas');
  const scale = Math.min(1, 1100 / Math.max(frame.width, frame.height));
  const width = Math.max(1, Math.round(frame.width * scale));
  const height = Math.max(1, Math.round(frame.height * scale));
  for (const [quarterTurn, tilt] of [[false, 0], [true, 0], [true, -.12], [true, .12], [false, -.12], [false, .12]]) {
    sample.width = quarterTurn ? height : width;
    sample.height = quarterTurn ? width : height;
    const context = sample.getContext('2d', { willReadFrequently: true });
    context.fillStyle = '#fff';
    context.fillRect(0, 0, sample.width, sample.height);
    context.translate(sample.width / 2, sample.height / 2);
    context.rotate((quarterTurn ? Math.PI / 2 : 0) + tilt);
    context.drawImage(frame, -width / 2, -height / 2, width, height);
    const { data } = context.getImageData(0, 0, sample.width, sample.height);
    const gray = new Uint8ClampedArray(data.length / 4);
    for (let index = 0; index < gray.length; index++) {
      const pixel = index * 4;
      gray[index] = (data[pixel] + 2 * data[pixel + 1] + data[pixel + 2]) / 4;
    }
    const source = new zxing.RGBLuminanceSource(gray, sample.width, sample.height);
    try {
      const code = reader.decodeWithState(new zxing.BinaryBitmap(new zxing.HybridBinarizer(source))).getText();
      const variant = barcodeVariant(catalog, code);
      if (variant) return variant;
    } catch {
      // Try the other orientation if the decoder did not find a barcode.
    }
  }
  return '';
}

async function loadVision() {
  const tf = window.tf ?? await loadClassicScript(new URL('tf.min.js', assets), 'tf');
  await tf.ready();
  const model = await tf.loadLayersModel(new URL('model.json', assets).href);
  const extractor = tf.model({ inputs: model.inputs, outputs: model.getLayer('global_average_pooling2d_1').output });
  return { tf, extractor };
}

async function embedding(source) {
  visionTask ??= loadVision().catch(error => { visionTask = null; throw error; });
  const { tf, extractor } = await visionTask;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = frameWidth;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#808080';
  ctx.fillRect(0, 0, frameWidth, frameWidth);
  const scale = Math.min(frameWidth / source.width, frameWidth / source.height);
  const width = source.width * scale;
  const height = source.height * scale;
  ctx.drawImage(source, (frameWidth - width) / 2, (frameWidth - height) / 2, width, height);
  const predict = () => tf.tidy(() => {
    const input = tf.browser.fromPixels(canvas).toFloat().div(127.5).sub(1).expandDims();
    const features = extractor.predict(input);
    return features.div(features.norm().maximum(1e-9));
  });
  let vector;
  try {
    vector = predict();
    return await vector.data();
  } catch (error) {
    if (tf.getBackend() !== 'webgl') throw error;
    vector?.dispose();
    vector = null;
    await tf.setBackend('cpu');
    vector = predict();
    return await vector.data();
  } finally {
    vector?.dispose();
  }
}

export async function referenceEmbedding(image, background, filling) {
  const frame = document.createElement('canvas');
  frame.width = 220;
  frame.height = 408;
  const ctx = frame.getContext('2d');
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, frame.width, frame.height);
  const scale = Math.min(frame.width * .88 / image.width, frame.height * filling / image.height);
  const width = image.width * scale;
  const height = image.height * scale;
  ctx.drawImage(image, (frame.width - width) / 2, (frame.height - height) / 2, width, height);
  const values = await embedding(frame);
  return Array.from(values, value => Number(value.toFixed(5)));
}

function cosine(a, b) {
  let similarity = 0;
  for (let i = 0; i < a.length; i++) similarity += a[i] * b[i];
  return similarity;
}

async function readCatalogEmbeddings() {
  const response = await fetch(new URL('references.json', assets));
  if (!response.ok) throw new Error('Catálogo indisponível.');
  return response.json();
}

let referencesTask;
export async function visualMatches(frame) {
  referencesTask ??= readCatalogEmbeddings().catch(error => { referencesTask = null; throw error; });
  const [vector, references] = await Promise.all([embedding(frame), referencesTask]);
  return Object.entries(references).map(([id, vectors]) => ({
    id, score: Math.max(...vectors.map(reference => cosine(reference, vector))),
  })).sort((a, b) => b.score - a.score);
}

function labelCrop(frame, start, end, angle = 0, filter = 'grayscale(1) contrast(1.55)') {
  const top = Math.round(frame.height * start);
  const height = Math.round(frame.height * end) - top;
  const scale = Math.min(900 / frame.width, 1400 / height, Math.max(1, 720 / frame.width));
  const crop = document.createElement('canvas');
  crop.width = Math.round(frame.width * scale);
  crop.height = Math.round(height * scale);
  const context = crop.getContext('2d');
  context.fillStyle = '#ddd';
  context.fillRect(0, 0, crop.width, crop.height);
  context.translate(crop.width / 2, crop.height / 2);
  context.rotate(angle);
  context.filter = filter;
  context.drawImage(frame, 0, top, frame.width, height, -crop.width / 2, -crop.height / 2, crop.width, crop.height);
  return crop;
}

async function createTextWorker() {
  ocrTask ??= (window.Tesseract
    ? Promise.resolve(window.Tesseract)
    : loadClassicScript(new URL('tesseract.min.js', ocrAssets), 'Tesseract'))
    .catch(error => { ocrTask = null; throw error; });
  const tesseract = await ocrTask;
  const worker = await tesseract.createWorker('eng', 1, {
    workerPath: new URL('worker.min.js', ocrAssets).href,
    corePath: new URL('tesseract-core-lstm.wasm.js', ocrAssets).href,
    langPath: ocrAssets.href,
    workerBlobURL: false,
  });
  await worker.setParameters({ tessedit_pageseg_mode: '11' });
  return worker;
}

function getTextWorker() {
  textWorker ??= createTextWorker().catch(error => { textWorker = null; throw error; });
  return textWorker;
}

function useTextWorker(action) {
  const read = textQueue.then(async () => {
    const worker = await getTextWorker();
    try {
      return await action(worker);
    } catch (error) {
      textWorker = null;
      await worker.terminate().catch(() => {});
      throw error;
    }
  });
  textQueue = read.catch(() => {});
  return read;
}

function readBrowserText(frame, existingText) {
  return useTextWorker(async worker => {
    const readings = [existingText];
    for (const image of [frame, [0, .55, 0], [.40, 1, 0, 'grayscale(1) brightness(1.30) contrast(1.3)'], [0, .52, .11]]) {
      const { data } = await worker.recognize(Array.isArray(image) ? labelCrop(frame, ...image) : image);
      readings.push(data.text);
      const text = readings.join('\n');
      const variant = suggestFromText(text);
      if (variant && variant !== 'zero-sugar') return text;
    }
    return readings.join('\n');
  });
}

function printedCodeVariant(catalog, text) {
  for (const line of text.split(/\n/)) {
    const digits = line.replace(/\s/g, '');
    if (!/^\d{12,13}$/.test(digits)) continue;
    const sum = [...digits].reverse().reduce((total, digit, index) => total + Number(digit) * (index % 2 ? 3 : 1), 0);
    if (sum % 10 === 0) {
      const variant = barcodeVariant(catalog, digits);
      if (variant) return variant;
    }
  }
  return '';
}

function codeStrip(frame, edge, angle, tight) {
  const vertical = edge === 'left' || edge === 'right';
  const width = Math.round(frame.width * (vertical ? (tight ? .30 : .48) : 1));
  const height = Math.round(frame.height * (vertical ? 1 : .40));
  const x = edge === 'right' ? frame.width - width : 0;
  const y = edge === 'bottom' ? frame.height - height : 0;
  const scale = Math.min(2.5, 1150 / (vertical ? height : width));
  const sample = document.createElement('canvas');
  sample.width = Math.round((vertical ? height : width) * scale);
  sample.height = Math.round((vertical ? width : height) * scale);
  const context = sample.getContext('2d');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, sample.width, sample.height);
  context.translate(sample.width / 2, sample.height / 2);
  context.rotate(angle);
  context.filter = 'grayscale(1) contrast(1.75)';
  context.drawImage(frame, x, y, width, height, -width * scale / 2, -height * scale / 2, width * scale, height * scale);
  return sample;
}

export async function readPrintedBarcode(frame) {
  const catalog = await loadBarcodeCatalog();
  return useTextWorker(async worker => {
    await worker.setParameters({ tessedit_char_whitelist: '0123456789' });
    try {
      const quarter = Math.PI / 2;
      const cutoff = performance.now() + 5000;
      for (const [edge, angle] of [['right', quarter], ['right', -quarter], ['left', -quarter],
        ['left', quarter], ['bottom', 0], ['right', quarter - .12], ['left', -quarter + .12]]) {
        const { data } = await worker.recognize(codeStrip(frame, edge, angle, false));
        const variant = printedCodeVariant(catalog, data.text);
        if (variant) return variant;
        if (performance.now() >= cutoff) return '';
      }
      await worker.setParameters({ tessedit_pageseg_mode: '7' });
      for (const [edge, angle] of [['right', quarter], ['right', -quarter], ['left', -quarter], ['left', quarter]]) {
        const { data } = await worker.recognize(codeStrip(frame, edge, angle, true));
        const variant = printedCodeVariant(catalog, data.text);
        if (variant) return variant;
        if (performance.now() >= cutoff) return '';
      }
      return '';
    } finally {
      await worker.setParameters({ tessedit_char_whitelist: '', tessedit_pageseg_mode: '11' });
    }
  });
}

function hasSilverLabel(frame, minimumLight, minimumFraction) {
  const sample = document.createElement('canvas');
  sample.width = sample.height = 24;
  const context = sample.getContext('2d');
  context.drawImage(frame, frame.width * .28, frame.height * .30, frame.width * .44, frame.height * .46,
    0, 0, sample.width, sample.height);
  const { data } = context.getImageData(0, 0, sample.width, sample.height);
  let light = 0;
  for (let i = 0; i < data.length; i += 4) {
    const hi = Math.max(data[i], data[i + 1], data[i + 2]);
    const lo = Math.min(data[i], data[i + 1], data[i + 2]);
    if (lo >= minimumLight && hi - lo <= 44) light++;
  }
  return light >= sample.width * sample.height * minimumFraction;
}

export async function identifyVariant(frame, capturedText) {
  const fromNativeCamera = capturedText !== undefined;
  let text = capturedText ?? '';
  let label = suggestFromText(text);
  if (label && label !== 'zero-sugar') return label;
  if (androidReader && !fromNativeCamera) {
    text = await readAndroidFrame(frame) ?? '';
    label = suggestFromText(text);
    if (label && label !== 'zero-sugar') return label;
  }
  text = await readBrowserText(frame, text).catch(() => text);
  label = suggestFromText(text);
  if (label && label !== 'zero-sugar') return label;
  const normalized = normalizeLabel(text);
  const whiteLabel = /\b(?:m[o0]nst[e3]r|energy)\b/.test(normalized) && /\bultra\b/.test(normalized)
    && !/\b(?:paradise|sunrise|gold|black|blue|red|fantasy|ruby|rosa|violet|watermelon|fiesta|peachy|strawberry|vice|guava)\b/.test(normalized);
  if (whiteLabel && hasSilverLabel(frame, 112, .68)) return 'ultra-white';

  const matches = await visualMatches(frame).catch(() => []);
  const [best, next] = matches;
  const regular = id => id === 'original' || id === 'energy-269ml';
  const visual = best && next && best.score >= .90 && best.score - next.score >= .030 ? best.id : '';
  if (visual && !regular(visual)) return visual;
  if (best?.id === 'ultra-white' && next && best.score >= .86 && best.score - next.score >= .018
      && /\b(?:monster|ultra)\b/.test(normalized) && hasSilverLabel(frame, 135, .58)) return best.id;

  // Reduce background around the guided capture. Accept only an agreeing result.
  if (best && next && !regular(best.id) && best.score >= .865 && best.score - next.score >= .012) {
    const width = Math.round(frame.width * .84);
    const height = Math.round(frame.height * .86);
    const focused = document.createElement('canvas');
    focused.width = width;
    focused.height = height;
    focused.getContext('2d').drawImage(frame, (frame.width - width) / 2, (frame.height - height) / 2,
      width, height, 0, 0, width, height);
    const [first, second] = await visualMatches(focused).catch(() => []);
    if (first?.id === best.id && second && first.score >= .90 && first.score - second.score >= .027) {
      return first.id;
    }
  }

  // Pipeline's pink artwork can be close to another match in a wide crop.
  // Require the same result with less background before accepting a smaller margin.
  if (best?.id === 'pipeline' && next && best.score >= .92 && best.score - next.score >= .012) {
    const center = document.createElement('canvas');
    center.width = Math.round(frame.width * .82);
    center.height = frame.height;
    center.getContext('2d').drawImage(frame, (frame.width - center.width) / 2, 0,
      center.width, center.height, 0, 0, center.width, center.height);
    const [first, second] = await visualMatches(center).catch(() => []);
    if (first?.id === 'pipeline' && second && first.score >= .90 && first.score - second.score >= .010) {
      return first.id;
    }
  }

  return label === 'zero-sugar' && best?.id === label && best.score >= .88 ? label : '';
}
