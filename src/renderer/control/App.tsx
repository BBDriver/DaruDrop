import { useEffect, useState } from 'react'
import { Header, type Screen } from './components/Header'
import { LibraryScreen } from './screens/LibraryScreen'
import { LiveScreen } from './screens/LiveScreen'
import { PlaceholderScreen } from './screens/PlaceholderScreen'
import { SettingsScreen } from './screens/SettingsScreen'
import { useLibrary } from './state/library'
import './state/player'

export function App() {
  const loaded = useLibrary((s) => s.loaded)
  const error = useLibrary((s) => s.error)
  const clearError = useLibrary((s) => s.clearError)
  const [screen, setScreen] = useState<Screen>('LIBRARY')

  useEffect(() => {
    void useLibrary.getState().init()
  }, [])

  // ウィンドウにファイルを落としたときに、ブラウザとして開いてしまわないようにする
  useEffect(() => {
    const prevent = (e: DragEvent): void => e.preventDefault()
    window.addEventListener('dragover', prevent)
    window.addEventListener('drop', prevent)
    return () => {
      window.removeEventListener('dragover', prevent)
      window.removeEventListener('drop', prevent)
    }
  }, [])

  return (
    <div className="app">
      <Header screen={screen} onScreen={setScreen} />
      {error && (
        <div className="toast" role="alert">
          <span>{error}</span>
          <button className="btn btn--small" onClick={clearError}>
            CLOSE
          </button>
        </div>
      )}
      <main className="app-main">
        {!loaded ? (
          <div className="empty">LOADING…</div>
        ) : screen === 'LIVE' ? (
          <LiveScreen onOpenLibrary={() => setScreen('LIBRARY')} />
        ) : screen === 'LIBRARY' ? (
          <LibraryScreen onPlay={() => setScreen('LIVE')} />
        ) : screen === 'SETTINGS' ? (
          <SettingsScreen />
        ) : (
          <PlaceholderScreen screen={screen} />
        )}
      </main>
    </div>
  )
}
