import type { MacApi } from '../../preload/index'

declare global {
  interface Window {
    mac: MacApi
  }
}

export {}
