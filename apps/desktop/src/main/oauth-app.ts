import type { OAuthApp } from '@ensemble/core'

/**
 * How Ensemble introduces itself when the user signs in to a service such as ElevenLabs.
 * The client ID is the https address where docs/oauth/client.json is published (GitHub Pages,
 * from the docs folder), with its "client_id" set to that same address.
 */
export const ENSEMBLE_OAUTH: OAuthApp | null = {
  metadataUrl: 'https://denorath-sys.github.io/ensemble/oauth/client.json',
  ports: [47615, 47616, 47617]
}

/** The loopback ports listed in docs/oauth/client.json. */
export const OAUTH_PORTS = ENSEMBLE_OAUTH!.ports
