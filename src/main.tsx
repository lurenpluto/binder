import { createRoot } from 'react-dom/client'
import { useEffect, useState } from 'react'
import { App } from './ui/App.tsx'
import { connect, login } from './app/runtime.ts'
import { Controller, message } from './app/controller.ts'
import './ui/style.css'
import 'prosemirror-view/style/prosemirror.css'

function Boot() {
  const [controller, setController] = useState<Controller | null>(null), [error, setError] = useState('')
  useEffect(() => {
    let active = true, opened: Controller | undefined
    void connect().then(value => { opened = value; if (active) setController(value); else value.close() }).catch(error => setError(message(error)))
    return () => { active = false; opened?.close() }
  }, [])
  if (controller) return <App controller={controller} />
  return <div className="boot"><img src="/icon.svg" width="52" height="52" alt="" /><h1>Binder</h1>{error ? <><p role="alert">{error}</p><div><button onClick={() => location.reload()}>重试</button><button className="primary" onClick={() => void login().catch(error => setError(message(error)))}>登录 BuckyOS</button></div><a href="?local=1">打开独立的本机笔记</a></> : <p>正在打开你的笔记…</p>}</div>
}
createRoot(document.getElementById('root')!).render(<Boot />)
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => { void navigator.serviceWorker.register('/sw.js').catch(() => {}) })
}
