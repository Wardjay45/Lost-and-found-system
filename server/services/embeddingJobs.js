import { aiFetch } from './aiClient.js';
import { matchingCache } from './matchingCache.js';
import { reportPhoto, warmReportModelFeatures } from './reportModelMatching.js';

async function embed(type, input, fetcher) {
  const url = process.env.AI_SERVER_URL || 'http://localhost:8000';
  const response = await fetcher(url + '/embedding/' + type, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  });
  if (!response.ok) throw new Error('Embedding service unavailable');
  const { embedding } = await response.json();
  if (!Array.isArray(embedding) || embedding.length !== (type === 'text' ? 768 : 512)
      || !embedding.every(Number.isFinite) || !embedding.some(Boolean)) throw new Error('Invalid embedding');
  return embedding;
}

// The upload handler and retry poller compete for the same expiring lease.
// A content edit resets embedding_due, so a stale worker can never publish.
export async function prepareReport(client, table, id, fetcher = aiFetch) {
  const lease = new Date(Date.now() + 5 * 60000).toISOString();
  const { data: item, error } = await client.from(table).update({ embedding_due: lease })
    .eq('id', id).lte('embedding_due', 'now').select('id,description,image,photo_key,text_embedding,image_embedding').maybeSingle();
  if (error) throw error;
  if (!item) return;
  const updates = {};
  const tasks = [];
  if (item.description?.trim() && !item.text_embedding?.length) {
    tasks.push(embed('text', { text: item.description }, fetcher).then(value => { updates.text_embedding = value; }));
  }
  if (item.image) {
    if (!item.image_embedding?.length) {
      tasks.push(reportPhoto(item.image, fetch).then(image => embed('image-base64', { image }, fetcher))
        .then(value => { updates.image_embedding = value; }));
    }
    tasks.push(warmReportModelFeatures(item, table === 'lost_items' ? 'lost' : 'found', {
      persistent: matchingCache(client), fetchAi: fetcher,
    }));
  }
  const failed = (await Promise.allSettled(tasks)).find(result => result.status === 'rejected');
  updates.embedding_due = failed ? new Date(Date.now() + 60000).toISOString() : null;
  const saved = await client.from(table).update(updates).eq('id', id).eq('embedding_due', lease);
  if (saved.error) throw saved.error;
  if (failed) throw failed.reason;
}

export async function retryEmbeddings(client) {
  for (const table of ['lost_items', 'found_items']) {
    const { data, error } = await client.from(table).select('id').lte('embedding_due', 'now')
      .order('embedding_due').order('id').limit(5);
    if (error) throw error;
    for (const item of data) {
      try { await prepareReport(client, table, item.id); }
      catch (err) { console.warn('Embedding retry deferred', table, item.id, err.message); }
    }
  }
}
