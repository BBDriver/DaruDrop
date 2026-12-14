// 画面の切り替え（どの画面からでも別の画面を開けるように）
import { create } from 'zustand'
import { groupOf, type Group, type Screen } from '../components/Header'

interface UiState {
  screen: Screen
  /** 上のタブ（MUSIC・VISUAL）ごとに、最後に開いた子タブ */
  lastSub: Partial<Record<Group, Screen>>
  setScreen: (s: Screen) => void
}

export const useUi = create<UiState>((set) => ({
  screen: 'LIBRARY',
  lastSub: {},
  setScreen: (screen) => set((st) => ({ screen, lastSub: { ...st.lastSub, [groupOf(screen)]: screen } })),
}))
