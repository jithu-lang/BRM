import React from 'react'
import { createRoot } from 'react-dom/client'
import App from './app/App'
import { AuthProvider, useAuth } from './auth/AuthProvider'
import LoginPage from './auth/LoginPage'
import LoginSplash from './auth/LoginSplash'
import './styles/style.css'
import './styles/theme.css'

function Root() {
  const { status, notice, user, showLoginSplash, dismissLoginSplash } = useAuth()
  if (status === 'loading') return <div className="login-shell"><p className="helper">{notice || 'Loading…'}</p></div>
  if (status !== 'signedIn') return <LoginPage />
  return (
    <>
      <div inert={showLoginSplash ? '' : undefined}><App /></div>
      {showLoginSplash && <LoginSplash name={user?.full_name || user?.username} onDone={dismissLoginSplash} />}
    </>
  )
}

createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <AuthProvider><Root /></AuthProvider>
  </React.StrictMode>,
)