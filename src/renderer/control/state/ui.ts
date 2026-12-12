// 画面の切り替え（どの画面からでも別の画面を開けるように）
import { create } from 'zustand'
import type { Screen } from '../components/Header'

export const useUi = create<{ screen: Screen; setScreen: (s: Screen) => void }>((set) => ({
  screen: 'LIBRARY',
  setScreen: (screen) => set({ screen }),
}))
