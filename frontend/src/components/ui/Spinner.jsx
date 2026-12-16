export default function Spinner({ size = 20, label = 'Loading', className = '' }) {
  return (
    <span className={`ui-spinner ${className}`.trim()} role="status">
      <span className="ui-spinner-ring" style={{ width: size, height: size }} aria-hidden="true" />
      <span>{label}</span>
    </span>
  )
}
