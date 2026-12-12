import { Controller } from './controller.ts'
import { NativeRepository, type NativeBuckets, type NativeOptions } from '../storage/native.ts'
import { encodePage } from '../storage/graph.ts'
import { PublicationLog } from '../storage/publications.ts'
import type { HomeStationFeed } from '../sharing/publication.ts'
import { nativeCodec } from '../storage/codec.ts'
import { BrowserStore } from '../storage/local.ts'
import { homeStationPort, SHARE_BUCKET } from '../sharing/homestation.ts'

export const APP_ID = 'binder.lurenpluto.bns.did'
export async function connect(): Promise<Controller> {
  if (!window.isSecureContext) throw new Error('请通过 HTTPS 或 localhost 打开 Binder；本机保存与多窗口保护需要安全浏览器环境')
  const local = import.meta.env.DEV || ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname) || new URLSearchParams(location.search).get('local') === '1'
  if (local) return Controller.open(`local:${location.origin}`, '本机笔记')
  const { buckyos, bucket, ndn } = await import('buckyos')
  await buckyos.initBuckyOS(APP_ID)
  const account = await buckyos.getAccountInfo()
  const zone = buckyos.getZoneHostName()
  if (!account?.user_id || !zone) throw new Error('请登录 BuckyOS 后打开 Binder')
  const user = account.user_id
  const scope = JSON.stringify([zone, user, APP_ID])
  const store = await BrowserStore.open(scope)
  const client = buckyos.getBucketClient()
  async function authorized<T>(operation: () => Promise<T>): Promise<T> {
    const current = await buckyos.getAccountInfo()
    if (current?.user_id !== user || buckyos.getZoneHostName() !== zone) throw new Error('登录身份已变化；本机内容已保留，请重新打开应用')
    return operation()
  }
  const buckets: NativeBuckets = {
    get: (...args) => authorized(() => client.get(...args)),
    put: (...args) => authorized(() => client.put(...args)),
    batch: (...args) => authorized(() => client.batch(...args)),
    fetchObject: (...args) => authorized(() => client.fetchObject(...args)),
    putBytes: (...args) => authorized(() => client.putBytes(...args)),
  }
  const endpoint = bucket.bucketDataPlaneBase(buckyos.getZoneServiceURL('nfs-server'))
  const options: NativeOptions = {
    buckets, documents: bucket.userBucketId(APP_ID, user, 'documents'), assets: bucket.userBucketId(APP_ID, user, 'assets'),
    codec: nativeCodec(ndn), localAsset: id => store.asset(id),
    register: (id, text) => authorized(async () => {
      // The server's authenticated registration API accepts custom objects.
      // SDK browser import only accepts file/dir objects; this is a narrow
      // HTTP adapter, using the same app session and server authorization.
      const session = await buckyos.getAccountInfo()
      const headers: Record<string, string> = { 'content-type': 'application/json' }
      if (session?.session_token) headers.authorization = `Bearer ${session.session_token}`
      const response = await fetch(`${endpoint}/ndm/v1/store/put_object`, {
        method: 'POST', credentials: 'include', headers, body: JSON.stringify({ obj_id: id, obj_data: text }), signal: AbortSignal.timeout(30000),
      })
      if (!response.ok) throw new Error(`文档注册失败 (${response.status})；请检查登录状态与应用上传权限`)
    }),
  }
  const remote = new NativeRepository(options)
  try {
    const controller = await Controller.open(scope, `${account.user_name || user} · BuckyOS`, remote)
    const { AppFrameClient, embedderOrigin, originInZone } = await import('buckyos/app-frame')
    const systemOrigin = `${location.protocol}//${zone}`
    const frame = new AppFrameClient({
      appId: APP_ID, systemOrigin, shellOrigin: embedderOrigin(origin => originInZone(origin, zone)) ?? systemOrigin,
      onInit: init => { document.documentElement.dataset.theme = init.theme.mode },
      onTheme: theme => { document.documentElement.dataset.theme = theme.mode },
      onBeforeClose: async () => { try { await controller.flush(); return 'allow' } catch { return 'deny' } },
      onFocus: focused => { if (focused) void controller.checkForUpdates() },
    })
    frame.setTitle('Binder · 笔记')
    const publications = new PublicationLog({
      ...options,
      list: (bucketId, query) => authorized(() => client.listObjects(bucketId, query)),
      feed: cursor => authorized(() => buckyos.getServiceRpcClient('homestation')
        .call<HomeStationFeed, { limit: number; cursor?: string }>('published.list', { limit: 20, cursor })),
    })
    controller.publications = publications
    controller.createHomeStationShare = (page, assets) => homeStationPort({
      checkIdentity: () => authorized(async () => {}),
      upload: (key, bytes, expiresAt) => authorized(() => client.putBytes(bucket.userBucketId(APP_ID, user, SHARE_BUCKET), key, bytes, { contentType: 'image/png', expiresAt })),
      register: objId => authorized(() => buckyos.getServiceRpcClient('homestation').call<{ objId: string }, { objId: string }>('object.register', { objId })),
      save: data => publications.prepare(data),
      openApp: path => frame.openApp({ app: 'homestation', path, mode: 'new' }),
    }, { pageId: page.id, source: encodePage(page, assets, options.codec).id })
    return controller
  } catch (error) { store.close(); throw error }
}
export async function login(): Promise<void> {
  const { buckyos } = await import('buckyos')
  await buckyos.initBuckyOS(APP_ID)
  await buckyos.login()
  location.reload()
}
