import { useState } from 'react'
import Icon from './Icon'

// Password input with a show/hide toggle. All props (id, aria-*, required,
// value, onChange...) go to the <input>, so it works as a <Field> child.
export default function PasswordInput({ className = '', ...inputProps }) {
  const [visible, setVisible] = useState(false)
  return (
    <div className={`password-input ${className}`.trim()}>
      <input {...inputProps} type={visible ? 'text' : 'password'} />
      <button
        type="button"
        className="password-toggle"
        onClick={() => setVisible((v) => !v)}
        aria-label={visible ? 'Hide password' : 'Show password'}
        aria-pressed={visible}
        aria-controls={inputProps.id}
        title={visible ? 'Hide password' : 'Show password'}
      >
        <Icon name={visible ? 'eye-off' : 'eye'} size={18} />
      </button>
    </div>
  )
}
