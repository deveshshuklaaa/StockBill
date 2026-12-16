import { Children, cloneElement, isValidElement, useId } from 'react'

// <Field label="GSTIN" required error={errors.gstin} hint="15 characters"><input /></Field>
// Clones its single child to wire id, aria-invalid, aria-describedby and required.
export default function Field({ label, required = false, hint, error, children, className = '' }) {
  const autoId = useId()
  const child = Children.only(children)
  const id = (isValidElement(child) && child.props.id) || `field-${autoId}`
  const hintId = hint ? `${id}-hint` : null
  const errorId = error ? `${id}-error` : null
  const describedBy = [child.props?.['aria-describedby'], hintId, errorId].filter(Boolean).join(' ') || undefined

  const control = isValidElement(child)
    ? cloneElement(child, {
        id,
        'aria-invalid': error ? 'true' : child.props['aria-invalid'],
        'aria-describedby': describedBy,
        ...(required ? { required: true } : {}),
      })
    : child

  return (
    <div className={`ui-field ${className}`.trim()}>
      {label && (
        <label className="ui-field-label" htmlFor={id}>
          {label}
          {required && (
            <>
              <span className="field-required" aria-hidden="true">*</span>
              <span className="sr-only"> required</span>
            </>
          )}
        </label>
      )}
      {control}
      {hint && <span id={hintId} className="field-hint">{hint}</span>}
      {error && <span id={errorId} className="field-error" role="alert">{error}</span>}
    </div>
  )
}
