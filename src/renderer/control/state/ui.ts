// 画面の切り替え（どの画面からでも別の画面を開けるように）
import { create } from 'zustand'
import { GROUPS, groupOf, type Group, type Screen } from '../components/Header'

interface UiState {
  screen: Screen
  /** 上のタブ（MUSIC・VISUAL）ごとに、最後に開いた子タブ */
  lastSub: Partial<Record<Group, Screen>>
  setScreen: (s: Screen) => void
}

export const useUi = create<UiState>((set) => ({
  screen: 'LIBRARY',
  lastSub: {},
  // 覚えるのはタブに出ている画面だけ。TRANSITION・TIMELINE・EDITOR（曲やシェーダーから開く画面）を覚えると、
  // LIVE から開いて戻ったあと MUSIC・VISUAL を押してもその画面しか開けなくなる
  setScreen: (screen) => set((st) => (isTab(screen) ? { screen, lastSub: { ...st.lastSub, [groupOf(screen)]: screen } } : { screen })),
}))

/** 上のタブ・下の子タブに出ている画面か */
export function isTab(s: Screen): boolean {
  return GROUPS.some((g) => (g.subs as readonly Screen[]).includes(s))
}
