import Icon from './Icon'

export default function EmptyState({ icon = 'box', title, body, action, className = '' }) {
  return (
    <div className={`empty-state ui-empty ${className}`.trim()}>
      {icon && <Icon name={icon} size={32} className="ui-empty-icon" />}
      {title && <p className="ui-empty-title">{title}</p>}
      {body && <p className="ui-empty-body">{body}</p>}
      {action && <div className="ui-empty-action">{action}</div>}
    </div>
  )
}
