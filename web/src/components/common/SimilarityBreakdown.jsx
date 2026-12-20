import AppIcon from './AppIcon';

function percentage(value) {
  return Number.isFinite(value) ? Math.round(value * 100) + '%' : 'Unavailable';
}

export default function SimilarityBreakdown({ match }) {
  return (
    <dl aria-label="Similarity breakdown" className="my-3 flex divide-x divide-[var(--lf-30-border)] text-sm tabular-nums">
      {['image', 'text'].map(kind => (
        <div key={kind} className="min-w-0 flex-1 px-1 text-center">
          <dt className="inline-flex items-center gap-1 align-middle">
            <AppIcon name={kind === 'image' ? 'image' : 'document'} />
            {kind === 'image' ? 'Image' : 'Text'}
          </dt>
          <dd className="ml-2 inline-block align-middle font-semibold">{percentage(match[kind + '_score'])}</dd>
          <dd className="mt-1 text-xs text-[var(--lf-text-muted)]">Weight {percentage(match[kind + '_weight'])}</dd>
        </div>
      ))}
    </dl>
  );
}
