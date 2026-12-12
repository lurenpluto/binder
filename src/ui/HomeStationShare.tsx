import { useEffect, useRef, useState } from 'react'
import { message, type Controller } from '../app/controller.ts'
import { same, titleOf } from '../domain/model.ts'
import { composePath, MAX_POST_INTRO, type PreparedShare, type HomeStationPort, type SnapshotImage } from '../sharing/homestation.ts'
import { PublicationCard } from './Publications.tsx'

export function HomeStationShare({ controller, pageId }: { controller: Controller; pageId: string }) {
  const [images, setImages] = useState<SnapshotImage[]>([]), [urls, setUrls] = useState<string[]>([])
  const [intro, setIntro] = useState(''), [error, setError] = useState(''), [status, setStatus] = useState('正在保存并生成整页快照…')
  const [working, setWorking] = useState(true), [attempt, setAttempt] = useState(0)
  const [prepared, setPrepared] = useState<PreparedShare | null>(null), [opened, setOpened] = useState(false)
  const port = useRef<HomeStationPort | null>(null)
  const alive = useRef(true)
  const operation = useRef(false)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])
  useEffect(() => {
    const abort = new AbortController()
    let ownedUrls: string[] = []
    setImages([]); setUrls([]); setError(''); setWorking(true); setPrepared(null); setOpened(false)
    setStatus('正在保存并生成整页快照…')
    port.current = null
    void (async () => {
      await controller.flush()
      if (controller.remote) await controller.sync()
      abort.signal.throwIfAborted()
      const snapshot = controller.getSnapshot()
      if (snapshot.error) throw new Error(snapshot.error)
      if (snapshot.record.conflict) throw new Error('请先处理同步冲突，再发布页面快照')
      if (controller.remote && (snapshot.syncError || snapshot.record.pending || snapshot.record.sequence > snapshot.record.syncedSequence)) throw new Error('页面尚未完整同步，请联网同步成功后再发布')
      const library = controller.remote ? snapshot.record.base : snapshot.library
      const source = library.pages.find(page => page.id === pageId)
      if (!source) throw new Error('页面已不存在，请关闭预览后重新选择')
      if (controller.remote && (!snapshot.record.remoteRootId || snapshot.saving ||
          !same(source, snapshot.library.pages.find(page => page.id === pageId)))) throw new Error('页面刚刚变化，请重新同步后生成快照')
      const page = structuredClone(source)
      port.current = controller.createHomeStationShare?.(page, library.assets) ?? null
      setIntro([...titleOf(page)].slice(0, 80).join(''))
      const { pageSnapshot } = await import('../sharing/snapshot.ts')
      const rendered = await pageSnapshot(page, id => controller.image(id), abort.signal)
      abort.signal.throwIfAborted()
      ownedUrls = rendered.map(image => URL.createObjectURL(image.blob))
      setImages(rendered); setUrls(ownedUrls); setStatus(`已生成 ${rendered.length} 张快照，按从左到右、从上到下排列。`)
    })().catch(error => { if (!abort.signal.aborted) { setError(message(error)); setStatus('快照尚未就绪') } })
      .finally(() => { if (!abort.signal.aborted) setWorking(false) })
    return () => { abort.abort(); ownedUrls.forEach(url => URL.revokeObjectURL(url)) }
  }, [controller, pageId, attempt])
  async function prepare() {
    if (operation.current || !port.current) return
    operation.current = true; setWorking(true); setError('')
    try {
      // Validate launch size before uploading any content. IDs have a fixed length.
      composePath(images.map((_, index) => ({ kind: 'image', name: `binder-${index + 1}.png`, object: `cyfile:${'0'.repeat(64)}`, status: 'uploaded' })), intro)
      const prepared = await port.current.prepare(images, (done, total) => {
        if (alive.current) setStatus(`正在准备发布图片 ${done} / ${total}…`)
      })
      if (alive.current) { setPrepared(prepared); setStatus('图片和私有记录已保存。打开 HomeStation 后选择受众并点击发布。') }
    } catch (error) { if (alive.current) { setError(message(error)); setStatus('发布准备未完成，可重试') } }
    finally { operation.current = false; if (alive.current) setWorking(false) }
  }
  async function open() {
    if (operation.current || !port.current || !prepared) return
    operation.current = true; setWorking(true); setError('')
    try {
      await port.current.open(prepared, intro)
      if (alive.current) { setOpened(true); setStatus('已打开 HomeStation 编辑器。发布后可在下方核对帖子。') }
    } catch (error) { if (alive.current) setError(message(error)) }
    finally { operation.current = false; if (alive.current) setWorking(false) }
  }
  return <div className="homestation-share">
    <p className="muted">发布此刻的整页图文快照，保留文字和图片的位置。之后编辑笔记不会改变已发布内容。</p>
    <p role="status" className="share-status">{status}</p>
    {error && <p className="error-text" role="alert">{error}</p>}
    {!images.length && !working && <button onClick={() => setAttempt(attempt + 1)}>重试生成快照</button>}
    <div className="snapshot-previews">{urls.map((url, index) => <figure key={url}>
      <a href={url} target="_blank" rel="noopener noreferrer" aria-label={`放大快照 ${index + 1}`}><img src={url} alt={`页面快照 ${index + 1}`} width={images[index].width} height={images[index].height} /></a>
      <figcaption>第 {index + 1} / {urls.length} 张 · <a href={url} download={`binder-${index + 1}.png`}>下载图片</a></figcaption>
    </figure>)}</div>
    {!!images.length && <label className="field">发布说明 <span className="muted">可在 HomeStation 中继续编辑</span>
      <textarea aria-label="发布说明" value={intro} disabled={working || opened} rows={2} onChange={event => setIntro([...event.target.value].slice(0, MAX_POST_INTRO).join(''))} />
      <span className="muted">{[...intro].length} / {MAX_POST_INTRO}</span>
    </label>}
    {!controller.createHomeStationShare && <p className="muted">本机模式可预览和下载快照。请在 BuckyOS 中打开 Binder，才能发布到自己的 HomeStation。</p>}
    <div className="modal-actions">{prepared
      ? <button className="primary" disabled={working || opened} onClick={() => void open()}>打开 HomeStation 编辑器</button>
      : <button className="primary" disabled={working || !images.length || !controller.createHomeStationShare} onClick={() => void prepare()}>{working && images.length ? '正在准备…' : '准备发布到 HomeStation'}</button>}
    </div>
    <p className="muted">准备图片不会公开发布。发布范围由 HomeStation 中选择的受众决定。</p>
    {controller.publications && (prepared
      ? <PublicationCard log={controller.publications} initial={prepared.publication} allowLink={opened} />
      : <p className="muted">准备时，Binder 会在页面历史中私下记录原页版本和快照 ID。发布后可回来核对帖子。</p>)}
  </div>
}
