/**
 * Host wiring: one prefix route on the DSH web server, and nothing else.
 *
 * The plugin deliberately registers no session event, no prompt section, and no
 * agent tool. The engine owns its own artifacts on disk, the page reads them
 * over HTTP, and every generation step reaches the model through `ctx.llm` at
 * the moment the user asks for it — so nothing here needs to be reconstructable
 * from a session log.
 */
import { createApi } from './api.js'
import { resolveSettings, rootLooksValid } from './config.js'

/**
 * Mount the plugin.
 * @param {any} ctx - host context.
 * @param {Record<string, unknown>} rowConfig - loader row config.
 */
export function mountHost(ctx, rowConfig) {
  const settings = resolveSettings(rowConfig)
  const api = createApi(ctx, rowConfig)
  ctx.effect(
    () => ctx.webServer.register({
      kind: 'prefix',
      path: settings.apiPrefix,
      handler: api,
    }),
    'sop-aigc: engine API routes',
  )
  // Publish the effective prefix to the page so a non-default `apiPrefix` still
  // reaches the right route after a reload. The Client falls back to the shipped
  // default when this injection is missing.
  ctx.effect(
    () => ctx.on('webserver/index-inject', (table) => {
      table.push({ kind: 'global', name: '__DSH_SOP_AIGC__', value: { apiPrefix: settings.apiPrefix } })
    }),
    'sop-aigc: boot globals',
  )
  if (!rootLooksValid(settings.root)) {
    ctx.logger?.warn?.(`dsh-sop-aigc: 引擎根目录不可用（${settings.root}），请在插件页面的设置里改路径`)
  }
}