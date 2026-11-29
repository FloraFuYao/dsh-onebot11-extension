/**
 * Built-in features.
 *
 * Importing this module is what registers them. A fork that only wants some of
 * them deletes lines here — nothing else in the application knows the ids.
 *
 * Order is the order the settings card shows, and `group` decides the headings.
 */

import { adminFeature } from './admin.js'
import { chatFeature } from './chat.js'
import { diagnosticsFeature } from './diagnostics.js'
import { groupFeature } from './group.js'
import { keywordReplyFeature } from './keyword-reply.js'
import { likeProxyFeature } from './like-proxy.js'
import { messagingFeature } from './messaging.js'
import { napcatLoginFeature } from './napcat-login.js'
import { personaFeature } from './persona.js'

export { defineFeature, getFeature, listFeatures, resolveSwitches } from './registry.js'
export { adminFeature } from './admin.js'
export { chatFeature } from './chat.js'
export { diagnosticsFeature } from './diagnostics.js'
export { groupFeature } from './group.js'
export { keywordReplyFeature } from './keyword-reply.js'
export { likeProxyFeature } from './like-proxy.js'
export { messagingFeature } from './messaging.js'
export { napcatLoginFeature } from './napcat-login.js'
export { personaFeature } from './persona.js'

/** Everything shipped in this package, in card order. */
export const builtinFeatures = [
  personaFeature,
  chatFeature,
  diagnosticsFeature,
  messagingFeature,
  adminFeature,
  groupFeature,
  keywordReplyFeature,
  napcatLoginFeature,
  likeProxyFeature,
]
