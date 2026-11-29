/**
 * Host half of `dsh-sop-aigc`.
 *
 * The plugin mounts a small HTTP API on the DSH web server under the configured
 * prefix and drives the local SOP engine (`sop_aigc`, `sop.py`) as a child
 * process. Generation steps — directed plan refinement, paragraph rewriting,
 * review judgement, and gate-failure re-planning — call the model through
 * `ctx.llm`, so the model chosen in the plugin page is the model that does the
 * work. Rendering lives in the Client module (`client.js`).
 */
import { mountHost } from './lib/host.js'

/** Plugin identity used by the loader row. */
export const name = 'dsh-sop-aigc'

/** The web transport is required; the LLM registry is optional. */
export const inject = ['webServer']

/**
 * Plugin body.
 * @param {import('@deepseek-ai/cordis').Context} ctx - host context.
 * @param {Record<string, unknown>} config - loader row config.
 */
export function apply(ctx, config) {
  mountHost(ctx, config ?? {})
}