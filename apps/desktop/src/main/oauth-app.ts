import type { OAuthApp } from '@ensemble/core'

/**
 * How Ensemble introduces itself when the user signs in to a service such as ElevenLabs.
 * The client ID is the https address where docs/oauth/client.json is published, with its
 * "client_id" set to that same address. Until it is published, only API keys can be used.
 */
export const ENSEMBLE_OAUTH: OAuthApp | null = null

/** The loopback ports listed in docs/oauth/client.json. */
export const OAUTH_PORTS = [47615, 47616, 47617]
