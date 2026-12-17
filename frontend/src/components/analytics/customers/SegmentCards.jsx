import { SEGMENTS, SEGMENT_ORDER } from '../SegmentBadge'

export default function SegmentCards({ counts, active, onSelect }) {
  return <div className="segment-cards" role="group" aria-label="Filter by segment">
    {SEGMENT_ORDER.map((key) => {
      const info = SEGMENTS[key]
      const pressed = active === key
      return <button
        key={key}
        type="button"
        className={`segment-card${pressed ? ' is-active' : ''}`}
        aria-pressed={pressed}
        onClick={() => onSelect(pressed ? null : key)}
      >
        <span className="segment-card-label">{info.label}</span>
        <span className="segment-card-count">{counts?.[key] ?? 0}</span>
        <span className="segment-card-hint">{info.hint}</span>
      </button>
    })}
  </div>
}
