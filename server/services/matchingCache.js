import { IMAGE_WEIGHT, TEXT_WEIGHT } from '../../shared/matchingScores.mjs';
import { createHash } from 'node:crypto';
import { matchReportsWithModel, REPORT_MODELS, MODEL_VERSION } from './reportModelMatching.js';

// Bounded requests keep PostgREST URLs and score-map responses small.
export function matchingCache(client) {
  async function read(table, column, keys) {
    const result = new Map();
    const unique = [...new Set(keys)];
    for (let i = 0; i < unique.length; i += 50) {
      const { data, error } = await client.from(table).select('feature_key,' + column)
        .in('feature_key', unique.slice(i, i + 50));
      if (error) throw error;
      for (const row of data) result.set(row.feature_key, row[column]);
    }
    return result;
  }
  return {
    features: keys => read('report_embeddings', 'features', keys),
    scores: keys => read('similarity_results', 'scores', keys),
    async saveFeatures(rows) {
      const unique = new Map(rows.map(row => [row.key, row.vector]));
      const { error } = await client.from('report_embeddings').upsert(
        Array.from(unique, ([feature_key, vector]) => ({ feature_key, features: Array.from(vector), generated_at: new Date().toISOString() }))
      );
      if (error) throw error;
    },
    async saveScores(changes) {
      const entries = Object.entries(changes);
      for (let i = 0; i < entries.length; i += 40) {
        const { error } = await client.rpc('merge_report_scores', {
          changes: Object.fromEntries(entries.slice(i, i + 40)),
        });
        if (error) throw error;
      }
    },
  };
}

// Keep one current top-five snapshot per model. Rehydrate from the latest
// active rows so names, locations and other non-AI edits always stay current.
export async function matchActiveReports(client, lost, found, model, refresh = false) {
  const persistent = matchingCache(client);
  const mode = REPORT_MODELS[model].mode;
  const revision = item => [item.id, mode !== 'text' && item.photo_key, mode !== 'image' && item.description?.trim()];
  const signature = createHash('sha256').update(JSON.stringify([lost.map(revision), found.map(revision)])).digest('hex');
  // A weight change invalidates the ranking while keeping both component caches.
  const blend = model === 'combined' ? `:${IMAGE_WEIGHT}:${TEXT_WEIGHT}` : '';
  const key = 'ranking:' + MODEL_VERSION + ':' + model + blend;
  if (!refresh) {
    const saved = (await persistent.scores([key])).get(key);
    if (saved?.signature === signature) {
      const byLost = new Map(lost.map(item => [item.id, item]));
      const byFound = new Map(found.map(item => [item.id, item]));
      return { ...saved.result, pairs: saved.result.pairs.map(pair => ({
        ...pair, lost: byLost.get(pair.lost), found: byFound.get(pair.found),
      })) };
    }
  }
  const result = await matchReportsWithModel(lost, found, model, { persistent, refresh });
  const eligible = item => (mode === 'text' || item.photo_key) && (mode === 'image' || item.description?.trim());
  // Don't preserve an incomplete ranking when a photo was temporarily unavailable.
  if (result.query_count === lost.filter(eligible).length && result.candidate_count === found.filter(eligible).length) {
    const pairs = result.pairs.map(pair => ({ ...pair, lost: pair.lost.id, found: pair.found.id }));
    await persistent.saveScores({ [key]: { signature, result: { ...result, pairs } } });
  }
  return result;
}
