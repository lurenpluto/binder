import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { Icon } from './Icon.tsx'

export function Modal({ title, children, close }: { title: string; children: ReactNode; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    dialog.querySelector<HTMLElement>('[data-initial-focus]')?.focus()
    const input = dialog.querySelector<HTMLInputElement>('form .field input')
    input?.focus()
    input?.select()
    return () => dialog.close()
  }, [])
  return <dialog ref={ref} aria-label={title} onCancel={close} onClick={event => { if (event.target === event.currentTarget) close() }}>
    <div className="modal-heading"><h2>{title}</h2><button className="icon-button" aria-label="关闭对话框" onClick={close}><Icon name="close" /></button></div>{children}
  </dialog>
}
