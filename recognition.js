import { suggestFromText } from './catalog.js';

const assets = new URL('./vendor/vision/', import.meta.url);
const ocrAssets = new URL('./vendor/ocr/', import.meta.url);
const frameWidth = 224;
let visionTask;
let ocrTask;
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
  if (!androidReader || ocrWarmed) return;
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

function labelCrop(frame, start, end, angle = 0) {
  const top = Math.round(frame.height * start);
  const height = Math.round(frame.height * end) - top;
  const scale = Math.max(1, 640 / frame.width);
  const crop = document.createElement('canvas');
  crop.width = Math.round(frame.width * scale);
  crop.height = Math.round(height * scale);
  const context = crop.getContext('2d');
  context.fillStyle = '#ddd';
  context.fillRect(0, 0, crop.width, crop.height);
  context.translate(crop.width / 2, crop.height / 2);
  context.rotate(angle);
  context.filter = 'grayscale(1) contrast(1.55)';
  context.drawImage(frame, 0, top, frame.width, height, -crop.width / 2, -crop.height / 2, crop.width, crop.height);
  return crop;
}

async function readBrowserText(frame) {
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
  try {
    await worker.setParameters({ tessedit_pageseg_mode: '11' });
    const { data } = await worker.recognize(frame);
    const label = suggestFromText(data.text);
    if (label) return label;
    // Read the text near the lid independently of the large lettering on the body.
    for (const [start, end, angle] of [[.03, .48, 0], [.06, .52, .10], [.4, 1, 0]]) {
      const result = await worker.recognize(labelCrop(frame, start, end, angle));
      const variant = suggestFromText(result.data.text);
      if (variant) return variant;
    }
    return '';
  } finally {
    await worker.terminate().catch(() => {});
  }
}

export async function identifyVariant(frame, capturedText) {
  const fromNativeCamera = capturedText !== undefined;
  let nativeLabel = fromNativeCamera && capturedText ? suggestFromText(capturedText) : '';
  if (nativeLabel && nativeLabel !== 'zero-sugar') return nativeLabel;
  if (androidReader && !fromNativeCamera) {
    const first = await readAndroidFrame(frame);
    const label = first && suggestFromText(first);
    if (label && label !== 'zero-sugar') return label;
    nativeLabel = label || '';
    if (first !== null) {
      const upper = await readAndroidFrame(labelCrop(frame, .02, .62), 2200);
      const specific = upper && suggestFromText(upper);
      if (specific && specific !== 'zero-sugar') return specific;
    }
  }

  const matches = await visualMatches(frame).catch(() => []);
  const [best, next] = matches;
  const regular = id => id === 'original' || id === 'energy-269ml';
  const visual = best && next && best.score >= .90 && best.score - next.score >= .030 ? best.id : '';
  if (visual && !regular(visual)) return visual;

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

  // When native OCR is available, use its result and the visual match only.
  const label = androidReader || fromNativeCamera ? nativeLabel : await readBrowserText(frame).catch(() => '');
  if (!label) return '';
  // "Pipeline" is a distinctive flavor name, even when the framing obscures "Punch".
  if (label === 'pipeline') return label;
  // The 269 ml and regular Original use almost the same artwork. Require label evidence.
  if (best && best.score >= .84 && best.id !== label && !(regular(best.id) && regular(label))) {
    const labelScore = matches.find(match => match.id === label)?.score ?? 0;
    if (best.score - labelScore > .07) return '';
  }
  return label;
}
