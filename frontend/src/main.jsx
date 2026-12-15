import React from 'react'
import { createRoot } from 'react-dom/client'
import App from './app/App'
import { AuthProvider, useAuth } from './auth/AuthProvider'
import LoginPage from './auth/LoginPage'
import './styles/style.css'
import './styles/theme.css'

function Root() {
  const { status, notice } = useAuth()
  if (status === 'loading') return <div className="login-shell"><p className="helper">{notice || 'Loading…'}</p></div>
  return status === 'signedIn' ? <App /> : <LoginPage />
}

createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <AuthProvider><Root /></AuthProvider>
  </React.StrictMode>,
)