export { Board } from './board.js';

export interface Env {
  ASSETS: Fetcher;
  BOARDS: DurableObjectNamespace;
}

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    const match = /^\/api\/board\/([a-z0-9]{12})(?:\/versions(?:\/\d+)?)?$/.exec(url.pathname);
    if (!match) return new Response('Not found', { status: 404 });
    if (request.headers.get('Upgrade') === 'websocket') {
      // Other sites must not be able to edit boards from their visitors' browsers.
      const origin = request.headers.get('Origin');
      if (!origin || new URL(origin).host !== url.host) return new Response('Forbidden', { status: 403 });
    } else if (request.method !== 'GET') return new Response('Method not allowed', { status: 405 });
    return env.BOARDS.get(env.BOARDS.idFromName(match[1]!)).fetch(request);
  },
} satisfies ExportedHandler<Env>;
