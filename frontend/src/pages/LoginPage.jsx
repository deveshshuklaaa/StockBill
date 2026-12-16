import { useState } from 'react'
import { Navigate, useNavigate } from 'react-router-dom'
import StatusMessage from '../components/StatusMessage'
import StockBillLogo from '../components/StockBillLogo'
import { Field, PasswordInput } from '../components/ui'
import { useAuth } from '../context/AuthContext'
import { required, validateForm } from '../utils/validators'

const RULES = { username: [required], password: [required] }

export default function LoginPage() {
  const { token, login, authError } = useAuth()
  const navigate = useNavigate()
  // Signing in always lands on the dashboard, even when the session expired
  // on another page (the shop wants a consistent starting point).
  const destination = '/dashboard'
  const [form, setForm] = useState({ username: '', password: '' })
  const [busy, setBusy] = useState(false)
  const [errors, setErrors] = useState({})

  if (token) return <Navigate to={destination} replace />

  async function submit(event) {
    event.preventDefault()
    const found = validateForm(form, RULES)
    if (Object.keys(found).length > 0) {
      setErrors(found)
      event.currentTarget.querySelector(`[name="${found.username ? 'username' : 'password'}"]`)?.focus()
      return
    }
    setErrors({})
    setBusy(true)
    try {
      await login(form.username, form.password)
      navigate(destination, { replace: true })
    } catch {
      // Error is stored in authError and displayed via StatusMessage
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="login-page">
      <section className="login-panel">
        <div className="login-brand"><StockBillLogo tone="light" iconSize={32} textSize={22} /></div>
        <div className="login-heading">
          <p className="eyebrow">Billing and inventory</p>
          <h1>Back office, ready.</h1>
          <p>Sign in to manage stock, customers, and daily operations.</p>
        </div>
        <form className="login-form" onSubmit={submit} noValidate>
          <Field label="Username" required error={errors.username}>
            <input name="username" autoComplete="username" autoCapitalize="none" spellCheck={false} placeholder="Your username" value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} />
          </Field>
          <Field label="Password" required error={errors.password}>
            <PasswordInput name="password" autoComplete="current-password" placeholder="Your password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
          </Field>
          <StatusMessage>{authError}</StatusMessage>
          <button type="submit" className="btn btn-primary full-width" disabled={busy} aria-busy={busy || undefined}>{busy ? 'Signing in...' : 'Sign in'}</button>
        </form>
        <p className="security-note">Your session is kept in this browser tab only. It is cleared when you sign out.</p>
      </section>
      <aside className="login-aside">
        <div className="aside-rule" />
        <p className="eyebrow">Operational clarity</p>
        <h2>Know what is on the shelf before the next bill.</h2>
        <p>One focused workspace for billing, stock and customer accounts, every day.</p>
        <div className="aside-stats"><span><strong>01</strong> stock view</span><span><strong>02</strong> customer ledger</span></div>
      </aside>
    </main>
  )
}
