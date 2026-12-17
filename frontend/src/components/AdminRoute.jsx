import { Navigate, Outlet } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { Spinner } from './ui'

// Nested inside ProtectedRoute: only admins reach the child routes.
export default function AdminRoute() {
  const { user, loading } = useAuth()
  if (loading) return <Spinner label="Checking your access..." />
  const isAdmin = user?.role === 'admin' || user?.normalized_role === 'admin'
  return isAdmin ? <Outlet /> : <Navigate to="/" replace />
}
