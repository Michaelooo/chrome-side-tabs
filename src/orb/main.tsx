import React from 'react'
import ReactDOM from 'react-dom/client'
import ToolsPanel from './ToolsPanel'
import '../styles/globals.css'

if (new URLSearchParams(location.search).get('theme') === 'light') {
  document.documentElement.classList.add('light')
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ToolsPanel />
  </React.StrictMode>,
)
