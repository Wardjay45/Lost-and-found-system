import { IMAGE_WEIGHT, TEXT_WEIGHT, combinedSimilarity } from '../../shared/matchingScores.mjs';
import { createHash } from 'node:crypto';
import { aiFetch, readAiJson } from './aiClient.js';
import { reportFeatureStore } from './reportFeatureStore.js';

// Bump when changing preprocessing or model weights to invalidate persisted results.
export const MODEL_VERSION = 'v1';
export const REPORT_MODELS = {
  combined: { name: 'CLIP ViT-B/32 + E5-base-v2', mode: 'combined' },
  clip: { name: 'CLIP ViT-B/32', mode: 'image' },
  resnet50: { name: 'ResNet50', mode: 'image' },
  'efficientnet-b0': { name: 'EfficientNet-B0', mode: 'image' },
  e5: { name: 'E5-base-v2', mode: 'text' },
  minilm: { name: 'all-MiniLM-L6-v2', mode: 'text' },
  mpnet: { name: 'all-mpnet-base-v2', mode: 'text' },
};

const cache = new Map();
const inFlightByCache = new WeakMap();
const MAX_CACHE = 1024;
const TTL = 5 * 60 * 1000;
// Leave headroom below Vercel's 4.5 MB limit, including JSON and UTF-8 bytes.
const MAX_REQUEST_BYTES = 4200000;

function* embeddingBatches(rows, model) {
  const envelopeBytes = Buffer.byteLength(JSON.stringify({ model, items: [] }));
  let batch = [], bytes = envelopeBytes;
  for (const row of rows) {
    const itemBytes = Buffer.byteLength(JSON.stringify(row.input));
    if (envelopeBytes + itemBytes > MAX_REQUEST_BYTES) throw new Error('A report photo exceeds the matching request size limit.');
    if (batch.length && (batch.length === 8 || bytes + 1 + itemBytes > MAX_REQUEST_BYTES)) {
      yield batch;
      batch = []; bytes = envelopeBytes;
    }
    bytes += itemBytes + (batch.length ? 1 : 0);
    batch.push(row);
  }
  if (batch.length) yield batch;
}

export async function reportPhoto(value, fetchPhoto) {
  if (value.startsWith('data:image/')) {
    if (value.length > 4100000) throw new Error('Photo exceeds the matching size limit.');
    return value;
  }
  const url = new URL(value);
  const storage = new URL(process.env.SUPABASE_URL);
  if (url.protocol !== 'https:' || url.origin !== storage.origin) throw new Error('Photo is not in the configured school storage.');
  const response = await fetchPhoto(url, { redirect: 'error', signal: AbortSignal.timeout(20000) });
  if (!response.ok || Number(response.headers.get('content-length')) > 3000000) throw new Error('Photo unavailable or too large.');
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength > 3000000) throw new Error('Photo exceeds the matching size limit.');
  const type = response.headers.get('content-type') || 'image/jpeg';
  if (!type.startsWith('image/')) throw new Error('Invalid report photo.');
  return `data:${type};base64,${Buffer.from(bytes).toString('base64')}`;
}

function normalize(vector) {
  if (!Array.isArray(vector) || !vector.length || vector.length > 4096 || !vector.every(Number.isFinite)) throw new Error('The AI service returned invalid features.');
  const norm = Math.hypot(...vector);
  if (!norm) throw new Error('The AI service returned empty features.');
  return Float32Array.from(vector, value => value / norm);
}

function cosine(a, b) {
  if (a.length !== b.length) throw new Error('The AI service returned inconsistent feature dimensions.');
  let score = 0;
  for (let i = 0; i < a.length; i++) score += a[i] * b[i];
  return Math.max(-1, Math.min(1, score));
}

export async function matchReportsWithModel(lostItems, foundItems, model, {
  fetchAi = aiFetch, fetchPhoto = fetch, refresh = false,
  featureStore = reportFeatureStore, featureCache = cache, persistent, topK = 5,
} = {}) {
  if (!Object.hasOwn(REPORT_MODELS, model)) throw new Error('Unknown matching model.');
  if (model === 'combined') {
    const complete = items => items.filter(item => item.description?.trim() && (item.photo_key || item.image_url || item.image));
    const options = { fetchAi, fetchPhoto, refresh, featureStore, featureCache, persistent, topK: Infinity };
    const image = await matchReportsWithModel(complete(lostItems), complete(foundItems), 'clip', options);
    // Fuse every eligible pair before selecting the top five. Truncating either
    // individual ranking first can discard the best combined suggestion.
    const lostIds = new Set(image.pairs.map(pair => pair.lost.id));
    const foundIds = new Set(image.pairs.map(pair => pair.found.id));
    const text = await matchReportsWithModel(lostItems.filter(item => lostIds.has(item.id)),
      foundItems.filter(item => foundIds.has(item.id)), 'e5', options);
    const key = pair => JSON.stringify([pair.lost.id, pair.found.id]);
    const textScores = new Map(text.pairs.map(pair => [key(pair), pair.score]));
    const grouped = new Map();
    for (const pair of image.pairs) {
      const textScore = textScores.get(key(pair));
      if (textScore === undefined) continue;
      const scored = { ...pair, image_score: pair.score, text_score: textScore,
        image_weight: IMAGE_WEIGHT, text_weight: TEXT_WEIGHT, score: combinedSimilarity(pair.score, textScore) };
      if (!grouped.has(pair.lost.id)) grouped.set(pair.lost.id, []);
      grouped.get(pair.lost.id).push(scored);
    }
    const pairs = [...grouped.values()].flatMap(rows => rows.sort((a, b) => b.score - a.score).slice(0, topK))
      .sort((a, b) => b.score - a.score);
    return { pairs, mode: 'combined', model_name: REPORT_MODELS.combined.name,
      skipped: lostItems.length + foundItems.length - image.query_count - image.candidate_count,
      query_count: image.query_count, candidate_count: image.candidate_count };
  }
  const spec = REPORT_MODELS[model];
  const rows = [];
  let skipped = 0;
  for (const [kind, items] of [['lost', lostItems], ['found', foundItems]]) {
    for (const item of items) {
      const content = spec.mode === 'text' ? item.description?.trim() : item.photo_key || item.image_url || item.image;
      if (!content) { skipped++; continue; }
      // Text depends on its content, not status timestamps. Photo revisions are
      // retained because bytes can be replaced at an unchanged Storage URL.
      const imageRevision = Array.isArray(item.image_embedding) && item.image_embedding.length === 512
        ? item.image_embedding : item.last_updated || '';
      const key = item.photo_key && spec.mode === 'image' ? `${model}:photo-${MODEL_VERSION}:${item.photo_key}` : `${model}:report-image-${MODEL_VERSION}:${createHash('sha256').update(JSON.stringify([content, spec.mode === 'image' ? imageRevision : ''])).digest('hex')}`;
      rows.push({ item, kind, id: `${kind}:${item.id}`, key, content });
    }
  }
  const queries = rows.filter(row => row.kind === 'lost');
  const candidates = rows.filter(row => row.kind === 'found');
  const scores = persistent && !refresh && candidates.length
    ? await persistent.scores(queries.map(row => row.key)) : new Map();
  const needsVector = new Set();
  for (const query of queries) {
    const saved = scores.get(query.key);
    for (const candidate of candidates) {
      if (!Number.isFinite(saved?.[candidate.key])) {
        needsVector.add(query);
        needsVector.add(candidate);
      }
    }
  }
  // Upload preparation deliberately passes just one side.
  const work = queries.length && candidates.length ? [...needsVector] : rows;
  const storedFeatures = persistent && !refresh
    ? await persistent.features(work.filter(row => !(featureCache.get(row.key)?.expires > Date.now())
      && !(model === 'e5' && MODEL_VERSION === 'v1' && row.item.text_embedding?.length === 768)).map(row => row.key))
    : new Map();
  for (let start = 0; start < work.length; start += 8) {
    await Promise.all(work.slice(start, start + 8).map(async row => {
      const cached = featureCache.get(row.key);
      if (cached && cached.expires <= Date.now()) featureCache.delete(row.key);
      row.vector = refresh ? undefined : featureCache.get(row.key)?.vector;
      if (!refresh && !row.vector) {
        // E5 uses the same model and query prefix as /embedding/text. Other
        // models, including CLIP's report-photo preprocessing, stay isolated.
        const stored = model === 'e5' && MODEL_VERSION === 'v1' && row.item.text_embedding;
        if (Array.isArray(stored) && stored.length === 768) {
          try { row.vector = normalize(stored); } catch { /* Prepare invalid stored features again. */ }
        }
        if (!row.vector && (persistent || featureStore)) {
          const vector = persistent ? storedFeatures.get(row.key) : await featureStore.get(row.key);
          if (vector) { try { row.vector = normalize(vector); } catch { /* Rebuild a corrupt cache entry. */ } }
        }
      }
      if (row.vector) {
        featureCache.set(row.key, { vector: row.vector, expires: Date.now() + TTL });
      } else {
        const photo = spec.mode === 'image' && row.item.loadPhoto ? await row.item.loadPhoto() : row.item.image_url || row.item.image;
        try {
          row.input = spec.mode === 'text' ? { id: row.id, text: row.content } : { id: row.id, image: await reportPhoto(photo, fetchPhoto) };
        } catch { row.skipped = true; skipped++; }
      }
    }));
  }
  const prepared = work.filter(row => !row.skipped);
  // Background report preparation and an open admin page can overlap. Share
  // unfinished features rather than sending the same photo to the AI twice.
  if (!refresh) for (const row of prepared) row.vector ||= featureCache.get(row.key)?.vector;
  const pending = prepared.filter(row => !row.vector);
  let inFlight = inFlightByCache.get(featureCache);
  if (!inFlight) { inFlight = new Map(); inFlightByCache.set(featureCache, inFlight); }
  const owned = [];
  for (const row of pending) {
    row.requestKey = refresh ? Symbol(row.key) : row.key;
    row.request = inFlight.get(row.requestKey);
    if (!row.request) {
      const request = {};
      request.promise = new Promise((resolve, reject) => { request.resolve = resolve; request.reject = reject; });
      request.promise.catch(() => {}); // A later batch can fail before this row is awaited.
      row.request = request; inFlight.set(row.requestKey, request); owned.push(row);
    }
  }
  try {
    for (const batch of embeddingBatches(owned, model)) {
      const response = await fetchAi(`${process.env.AI_SERVER_URL || 'http://localhost:8000'}/comparison/embeddings`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, items: batch.map(row => row.input) }),
      });
      const data = await readAiJson(response);
      if (data.model !== model || !Array.isArray(data.items) || data.items.length !== batch.length || new Set(data.items.map(row => row.id)).size !== batch.length) throw new Error('The AI service returned incomplete report features.');
      for (const row of batch) {
        row.vector = normalize(data.items.find(result => result.id === row.id)?.embedding);
      }
      if (persistent) await persistent.saveFeatures(batch);
      for (const row of batch) {
        featureCache.delete(row.key);
        featureCache.set(row.key, { vector: row.vector, expires: Date.now() + TTL });
      }
      if (!persistent && featureStore) await Promise.all(batch.map(row => featureStore.set(row.key, row.vector)));
      for (const row of batch) { row.request.resolve(row.vector); inFlight.delete(row.requestKey); }
    }
  } catch (error) {
    for (const row of owned) {
      row.request.reject(error);
      if (inFlight.get(row.requestKey) === row.request) inFlight.delete(row.requestKey);
    }
    throw error;
  }
  await Promise.all(pending.map(async row => { row.vector = await row.request.promise; }));
  while (featureCache.size > MAX_CACHE) featureCache.delete(featureCache.keys().next().value);
  const changes = {};
  const pairs = [];
  for (const query of queries) {
    if (query.skipped) continue;
    const saved = scores.get(query.key);
    const ranked = [];
    for (const candidate of candidates) {
      if (candidate.skipped) continue;
      let score = saved?.[candidate.key];
      if (!Number.isFinite(score)) {
        score = cosine(query.vector, candidate.vector);
        if (persistent) (changes[query.key] ??= {})[candidate.key] = score;
      }
      ranked.push({ lost: query.item, found: candidate.item, score });
    }
    ranked.sort((a, b) => b.score - a.score);
    pairs.push(...ranked.slice(0, topK));
  }
  if (Object.keys(changes).length) await persistent.saveScores(changes);
  pairs.sort((a, b) => b.score - a.score);
  return { pairs, skipped, query_count: queries.filter(row => !row.skipped).length, candidate_count: candidates.filter(row => !row.skipped).length, mode: spec.mode, model_name: spec.name };
}

// Run during report preparation, without creating or confirming a match.
export async function warmReportModelFeatures(item, kind, options = {}) {
  if (!item?.image && !item?.image_url) return;
  if (!['lost', 'found'].includes(kind)) throw new Error('Unknown report type.');
  const result = await matchReportsWithModel(kind === 'lost' ? [item] : [], kind === 'found' ? [item] : [], 'clip', options);
  if (result.skipped) throw new Error('Unable to prepare the report photo.');
}
