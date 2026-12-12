import { useEffect, useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from 'react'

export interface MenuAnchor { x: number; y: number; trigger: HTMLElement }
export function menuAnchor(trigger: HTMLElement, x?: number, y?: number): MenuAnchor {
  const bounds = trigger.getBoundingClientRect()
  return { x: x ?? bounds.left + 16, y: y ?? bounds.bottom, trigger }
}

export function ContextMenu({ label, target, close, children, className = '' }: { label: string; target: MenuAnchor; close: (restoreFocus?: boolean) => void; children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const menu = ref.current!, bounds = menu.getBoundingClientRect()
    menu.style.left = `${Math.max(8, Math.min(target.x, window.innerWidth - bounds.width - 8))}px`
    menu.style.top = `${Math.max(8, Math.min(target.y, window.innerHeight - bounds.height - 8))}px`
    ;(menu.querySelector<HTMLButtonElement>('button:not(:disabled)') ?? menu).focus()
  }, [target])
  useEffect(() => {
    const anchor = target.trigger.getBoundingClientRect()
    const outside = (event: Event) => {
      if (event.target instanceof Node && ref.current?.contains(event.target)) return
      // A wide table can finish scrolling into view before the right click,
      // but deliver its scroll event after this menu has already opened.
      if (event.type === 'scroll' && event.target instanceof Element && event.target.contains(target.trigger)) {
        const current = target.trigger.getBoundingClientRect()
        if (current.x === anchor.x && current.y === anchor.y) return
      }
      close()
    }
    const dismiss = () => close()
    document.addEventListener('pointerdown', outside, true)
    window.addEventListener('scroll', outside, true)
    window.addEventListener('resize', dismiss)
    window.addEventListener('blur', dismiss)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('scroll', outside, true)
      window.removeEventListener('resize', dismiss)
      window.removeEventListener('blur', dismiss)
    }
  }, [close, target])
  function key(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape' || event.key === 'Tab') { event.preventDefault(); close(true); return }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return
    event.preventDefault()
    const buttons = [...ref.current!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')]
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement)
    const index = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (current + (event.key === 'ArrowDown' || event.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length
    buttons[index]?.focus()
  }
  return <div ref={ref} className={`page-context-menu ${className}`} role="menu" aria-label={label} tabIndex={-1} style={{ left: target.x, top: target.y }} onKeyDown={key}
    onContextMenu={event => event.preventDefault()} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node)) close() }}>{children}</div>
}
