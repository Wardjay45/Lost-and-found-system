import { useState } from 'react';
import AppIcon from './AppIcon';
import StatusBadge from './StatusBadge';
import Modal from './Modal';
import ItemDescription from './ItemDescription';
import { formatDateTime } from '../../utils/formatters';
import useReportPhoto from '../../hooks/useReportPhoto';

function scorePercent(value) {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(100, Math.round(value * 100))) : null;
}

function ReportCard({ item, kind, onPreview }) {
  const [failedImage, setFailedImage] = useState(null);
  const lost = kind === 'lost';
  const { source, loading, hasPhoto } = useReportPhoto(item);
  const photo = source && source !== failedImage;
  return <article className={`match-report match-report-${kind}`} aria-label={lost ? 'Lost item report' : 'Found item report'}>
    <header className="match-report-header"><span><AppIcon name={lost ? 'search' : 'box'} />{lost ? 'Lost item' : 'Found item'}</span>{item?.status && <StatusBadge status={item.status} />}</header>
    <div className="match-photo">
      {photo ? <button type="button" onClick={() => onPreview({ src: source, label: `${lost ? 'Lost' : 'Found'} item photo` })} aria-label={`Enlarge ${kind} item photo`}>
        <img src={source} alt={`${lost ? 'Lost' : 'Found'} item: ${item.description || 'Reported item'}`} onError={() => setFailedImage(source)} />
        <span className="match-photo-action"><AppIcon name="image" />Enlarge photo</span>
      </button> : <div className="match-photo-empty"><AppIcon name="image" /><span>{loading ? 'Loading photo…' : hasPhoto ? 'Photo unavailable' : 'No photo provided'}</span></div>}
    </div>
    <div className="match-report-body">
      <ItemDescription description={item?.description} />
      <dl className="match-report-fields">
        <div><dt>Category</dt><dd>{item?.category_name || 'Not provided'}</dd></div>
        <div><dt>{lost ? 'Date reported' : 'Date found'}</dt><dd>{formatDateTime(lost ? item?.date_reported : item?.date_found || item?.date_reported)}</dd></div>
        <div className="match-report-location"><dt>{lost ? 'Location lost' : 'Location found'}</dt><dd>{item?.location || item?.location_lost || item?.location_found || 'Not provided'}</dd></div>
        <div className="match-report-additional"><dt>Additional Info</dt><dd>{item?.location_details?.trim() || 'No additional information provided.'}</dd></div>
        <div><dt>{lost ? 'Reported by' : 'Found by'}</dt><dd>{(lost ? item?.reporter_name : item?.finder_name || item?.reporter_name) || 'Not provided'}</dd></div>
        {!lost && <div><dt>Condition</dt><dd>{item?.condition || 'Not provided'}</dd></div>}
      </dl>
    </div>
  </article>;
}

export default function MatchComparison({ match }) {
  const [preview, setPreview] = useState(null);
  const mode = ['image', 'text', 'combined'].includes(match.matching_mode) ? match.matching_mode : null;
  const label = mode === 'combined' ? 'Combined similarity' : mode === 'image' ? 'Image similarity' : 'Text similarity';
  const percent = mode ? scorePercent(mode === 'combined' ? match.score : match[`${mode}_score`]) : null;
  return <div className="match-comparison">
    <div className="match-summary"><div><h3>Compare reports</h3><p>Review the photos, locations, and additional information.</p></div></div>
    <div className="match-report-grid"><ReportCard kind="lost" item={match.lost_item} onPreview={setPreview} /><ReportCard kind="found" item={match.found_item} onPreview={setPreview} /></div>
    <section className="match-score-panel" aria-label={mode ? label : 'Matching information'}>
      {mode ? <>
        <div className="match-score"><div><h3>{label}</h3><strong>{percent === null ? 'Unavailable' : `${percent}%`}</strong></div>
          {percent !== null && <div className="match-score-track" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}><span style={{ width: `${percent}%` }} /></div>}
        </div>
        {mode === 'combined' && <p>Image: {scorePercent(match.image_score) ?? 'Unavailable'}% × {scorePercent(match.image_weight) ?? 'Unavailable'}% + Text: {scorePercent(match.text_score) ?? 'Unavailable'}% × {scorePercent(match.text_weight) ?? 'Unavailable'}%</p>}
        <p>Selected using {mode} matching{match.model_name ? ` · ${match.model_name}` : ''}.</p>
      </> : <p>The matching type was not recorded for this saved match.</p>}
    </section>
    <Modal isOpen={!!preview} onClose={() => setPreview(null)} title={preview?.label || 'Item photo'} size="xl"><img className="image-preview" src={preview?.src} alt={preview?.label || 'Item photo'} /></Modal>
  </div>;
}
