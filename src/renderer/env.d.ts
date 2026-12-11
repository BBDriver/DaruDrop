import type { DaruApi } from '@shared/ipc'

declare global {
  interface Window {
    daru: DaruApi
  }
}

export {}
