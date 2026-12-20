import { notifyChange } from './liveNotifications.mjs';
import { normalizeMatchScore } from '../../../shared/matchingScores.mjs';

export async function recordPotentialMatch(match, { activityLogsApi }) {
  const scores = Object.fromEntries(['score', 'image_score', 'text_score'].map(key => [key,
    normalizeMatchScore(match[key] ?? (key === 'score' ? null : 0)),
  ]));
  if (Object.values(scores).some(score => score === null)) throw new Error('Unable to save invalid similarity scores.');
  // One authenticated server action persists the association before either status.
  const saved = await activityLogsApi.create({ action: 'match', mark_potential: true, details: JSON.stringify({
    lost_item_id: match.lost_item.id, found_item_id: match.found_item.id,
    ...scores,
    ...(['image', 'text', 'combined'].includes(match.matching_mode) ? { matching_mode: match.matching_mode } : {}),
    ...(match.matching_mode === 'combined' ? { image_weight: match.image_weight, text_weight: match.text_weight } : {}),
    ...(typeof match.model_name === 'string' && match.model_name.trim() ? { model_name: match.model_name.trim() } : {}),
  }) });
  if (typeof window !== 'undefined') { notifyChange('lost_items'); notifyChange('found_items'); }
  return saved;
}
