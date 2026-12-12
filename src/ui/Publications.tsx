import { useState } from 'react'
import { message } from '../app/controller.ts'
import type { Candidate, SavedPublication } from '../sharing/publication.ts'
import type { PublicationLog } from '../storage/publications.ts'

const date = (time: number) => new Date(time).toLocaleString('zh-CN', { hour12: false })

export function PublicationCard({ log, initial, allowLink }: { log: PublicationLog; initial: SavedPublication; allowLink: boolean }) {
  const [saved, setSaved] = useState(initial)
  const [matches, setMatches] = useState<{ posts: Candidate[]; cursor?: string; next?: string }>()
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const { data } = saved
  async function check(cursor?: string) {
    setBusy(true); setError(''); setMatches(undefined)
    try { setMatches({ ...await log.candidates(saved, cursor), cursor }) }
    catch (error) { setError(message(error)) }
    finally { setBusy(false) }
  }
  async function link(post: Candidate) {
    setBusy(true); setError('')
    try { setSaved(await log.link(saved, post.target, matches?.cursor)); setMatches(undefined) }
    catch (error) { setError(message(error)) }
    finally { setBusy(false) }
  }
  return <article className="publication-card">
    <strong>{data.target ? '已关联帖子' : '待核对'} · {data.snapshots.length} 张快照</strong>
    <div className="muted">准备于 {date(data.preparedAt)}</div>
    {data.target && <div><a href={data.target.entry} target="_blank" rel="noopener noreferrer">查看主页帖子</a> · 发布于 {date(data.target.publishedAt)}</div>}
    <details>
      <summary>查看对象 ID</summary>
      <div>原页版本<code>{data.source}</code></div>
      {data.snapshots.map((id, index) => <div key={index}>快照 {index + 1}<code>{id}</code></div>)}
      {data.target && <div>帖子版本<code>{data.target.objId}</code></div>}
      {data.preparationId && <div>准备记录<code>{data.preparationId}</code></div>}
      <div>私有记录<code>{saved.id}</code></div>
    </details>
    {!data.target && allowLink && <>
      <button disabled={busy} onClick={() => void check()}>核对主页帖子</button>
      {matches && <div>
        <p className="muted">{matches.posts.length ? '请选择要关联的帖子。' : '这批帖子中没有匹配项。请确认已发布，图片数量和顺序与快照一致。'}</p>
        {matches.posts.map(post => <div className="publication-match" key={post.target.objId}>
          <a href={post.target.entry} target="_blank" rel="noopener noreferrer">{date(post.target.publishedAt)} · {post.description.slice(0, 80) || '查看帖子'}</a>
          <button disabled={busy} onClick={() => void link(post)}>关联此帖</button>
        </div>)}
        {matches.next && <button disabled={busy} onClick={() => void check(matches.next)}>核对更早的帖子</button>}
      </div>}
    </>}
    {busy && <span className="muted" role="status"> 正在核对…</span>}
    {error && <p className="error-text" role="alert">{error}</p>}
  </article>
}

export function PublicationHistory({ log, pageId, readOnly }: { log: PublicationLog; pageId: string; readOnly: boolean }) {
  const [records, setRecords] = useState<SavedPublication[]>(), [next, setNext] = useState<string>()
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  async function load(cursor?: string) {
    setBusy(true); setError('')
    try {
      const page = await log.list(pageId, cursor)
      setRecords(previous => cursor && previous ? [...previous, ...page.records] : page.records)
      setNext(page.next)
    } catch (error) { setError(message(error)) }
    finally { setBusy(false) }
  }
  return <section className="publications" aria-label="HomeStation 发布记录">
    <button disabled={busy} onClick={() => void load()}>{records ? '刷新发布记录' : '查看发布记录'}</button>
    {busy && <span role="status"> 正在读取…</span>}
    {error && <p role="alert" className="error-text">{error}</p>}
    {records && <p className="muted">{records.length
      ? '仅自己可见。核对时只显示图片和顺序完全一致的帖子。已关联的版本不会随主页编辑或撤回而改变。'
      : '此页还没有 HomeStation 发布记录。'}</p>}
    {records?.map(record => <PublicationCard log={log} key={record.id} initial={record} allowLink={!readOnly} />)}
    {next && <button disabled={busy} onClick={() => void load(next)}>更早的发布记录</button>}
  </section>
}
