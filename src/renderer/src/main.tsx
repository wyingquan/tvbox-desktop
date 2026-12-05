import React from 'react'
import ReactDOM from 'react-dom/client'
import { HashRouter } from 'react-router-dom'
import App from './App'
import './styles/tokens.css'
import './styles/global.css'
import { probePlayable } from './utils/liveProbe'

// 内部批量自检入口：用与播放器相同的 hls.js 配置真拉流，判断「能不能出画面」
;(window as unknown as { __tvboxProbe?: typeof probePlayable }).__tvboxProbe = probePlayable

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <HashRouter>
      <App />
    </HashRouter>
  </React.StrictMode>
)
