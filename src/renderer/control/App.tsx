import { player } from './state/player'
import { useEffect } from 'react'
import { ConfirmHost } from './components/ConfirmDialog'
import { KeyHelp, toggleKeyHelp } from './components/KeyHelp'
import { Header } from './components/Header'
import { TitleBar } from './components/TitleBar'
import { LibraryScreen } from './screens/LibraryScreen'
import { LiveScreen } from './screens/LiveScreen'
import { PlaceholderScreen } from './screens/PlaceholderScreen'
import { SettingsScreen } from './screens/SettingsScreen'
import { ShadersScreen } from './screens/ShadersScreen'
import { TracksScreen } from './screens/TracksScreen'
import { useLibrary } from './state/library'
import { startAnalysis } from './state/analysis'
import { heardTrackId, scaleBeat, tap, toggleBeatLock } from './state/beatEdit'
import { startOutputBridge } from './state/outputBridge'
import { startLiveCode } from './state/liveCode'
import { startAutoVj, toggleAutoVj, toggleHold } from './state/autoVj'
import { useShaders } from './state/shaders'
import { useUi } from './state/ui'
import { TransitionScreen } from './screens/TransitionScreen'
import { ShaderEditScreen } from './screens/ShaderEditScreen'
import { OverlayScreen, ScenesScreen } from './screens/ScenesScreen'
import { TimelineScreen } from './screens/TimelineScreen'
import { fxDown, fxUp, startLayers } from './state/layers'
import { startResume } from './state/resume'
import { startSystemStats } from './state/systemStats'
import { startVideoCache } from './state/videoCache'
import { FX_KINDS } from '@shared/layers'

export function App() {
  const loaded = useLibrary((s) => s.loaded)
  const error = useLibrary((s) => s.error)
  const clearError = useLibrary((s) => s.clearError)
  const screen = useUi((st) => st.screen)
  const setScreen = useUi((st) => st.setScreen)

  useEffect(() => {
    void (async () => {
      await useLibrary.getState().init()
      await useShaders.getState().init()
      startOutputBridge()
      startLiveCode()
      startAnalysis()
      startAutoVj()
      startLayers()
      startResume()
      startSystemStats()
      startVideoCache()
    })()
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

  // キーボードショートカット（入力欄にいるときは効かせない）
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const t = e.target as HTMLElement | null
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return
      if (e.ctrlKey || e.altKey || e.metaKey) return
      if (e.key === '?') {
        toggleKeyHelp()
      } else if (e.key === 'f' || e.key === 'F') {
        void window.daru.output.setFullscreen()
      } else if (e.key === 'Enter') {
        void player.mixNow()
      } else if (e.key === 'ArrowRight') {
        useShaders.getState().step(1)
      } else if (e.key === 'ArrowLeft') {
        useShaders.getState().step(-1)
      } else if (e.key === ' ') {
        if (e.repeat) return
        tap()
      } else if (e.key === ']' || e.key === '[') {
        const id = heardTrackId()
        if (id) scaleBeat(id, e.key === ']' ? 2 : 0.5)
      } else if (e.key === 'l' || e.key === 'L') {
        toggleBeatLock()
      } else if (e.key === 'a' || e.key === 'A') {
        toggleAutoVj()
      } else if (e.key === 'h' || e.key === 'H') {
        toggleHold()
      } else if (e.key >= '1' && e.key <= '5') {
        // 仕上げのパッド（押している間だけ効く。V-5）
        if (!e.repeat) fxDown(FX_KINDS[Number(e.key) - 1])
      } else {
        return
      }
      e.preventDefault()
    }
    const onKeyUp = (e: KeyboardEvent): void => {
      if (e.key >= '1' && e.key <= '5') fxUp(FX_KINDS[Number(e.key) - 1])
    }
    // ウィンドウから離れたら、押しっぱなしのパッドを離す
    const onBlur = (): void => FX_KINDS.forEach(fxUp)
    window.addEventListener('keydown', onKey)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
    }
  }, [])

  return (
    <div className="app">
      <TitleBar screen={screen} />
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
          <LiveScreen onOpenLibrary={() => setScreen('LIBRARY')} onOpenShaders={() => setScreen('SHADERS')} />
        ) : screen === 'LIBRARY' ? (
          <LibraryScreen onPlay={() => setScreen('LIVE')} />
        ) : screen === 'TRACKS' ? (
          <TracksScreen />
        ) : screen === 'TRANSITION' ? (
          <TransitionScreen />
        ) : screen === 'EDITOR' ? (
          <ShaderEditScreen />
        ) : screen === 'SHADERS' ? (
          <ShadersScreen />
        ) : screen === 'SCENES' ? (
          <ScenesScreen />
        ) : screen === 'OVERLAY' ? (
          <OverlayScreen />
        ) : screen === 'TIMELINE' ? (
          <TimelineScreen />
        ) : screen === 'SETTINGS' ? (
          <SettingsScreen />
        ) : (
          <PlaceholderScreen screen={screen} />
        )}
      </main>
      <ConfirmHost />
      <KeyHelp />
    </div>
  )
}
