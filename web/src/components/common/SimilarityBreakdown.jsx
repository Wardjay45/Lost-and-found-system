import AppIcon from './AppIcon';

function percentage(value) {
  return Number.isFinite(value) ? Math.round(value * 100) + '%' : 'Unavailable';
}

export function SimilarityMeter({ label, score }) {
  if (!Number.isFinite(score)) return null;
  const percent = Math.max(0, Math.min(100, score * 100));
  const color = score >= 0.7 ? 'bg-green-500' : score >= 0.5 ? 'bg-yellow-500' : 'bg-red-500';
  return (
    <div role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100}
      aria-valuenow={Math.round(percent)} className="w-full bg-gray-100 dark:bg-gray-700 rounded-full h-1.5">
      <div className={`rounded-full h-1.5 motion-safe:transition-all ${color}`} style={{ width: percent + '%' }} />
    </div>
  );
}

export default function SimilarityBreakdown({ match }) {
  return (
    <dl aria-label="Similarity breakdown" className="my-3 flex gap-4 text-xs tabular-nums">
      {['image', 'text'].map(kind => {
        const label = kind === 'image' ? 'Image' : 'Text';
        const score = match[kind + '_score'];
        return (
          <div key={kind} className="min-w-0 flex-1">
            <dt className="mb-1 flex items-center justify-between gap-1">
              <span className="flex items-center gap-1 text-[var(--lf-text-muted)]">
                <AppIcon name={kind === 'image' ? 'image' : 'document'} /> {label}
              </span>
              <strong>{percentage(score)}</strong>
            </dt>
            <dd>
              <SimilarityMeter label={label + ' similarity'} score={score} />
              <div className="mt-1 text-[var(--lf-text-muted)]">Weight {percentage(match[kind + '_weight'])}</div>
            </dd>
          </div>
        );
      })}
    </dl>
  );
}
