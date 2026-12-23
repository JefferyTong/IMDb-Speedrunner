const TMDB_BASE = 'https://api.themoviedb.org/3';

function json(statusCode, payload) {
  return {
    statusCode,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff'
    },
    body: JSON.stringify(payload)
  };
}

function validPath(path) {
  return path === '/search/person' ||
    /^\/person\/\d+\/combined_credits$/.test(path) ||
    /^\/(movie|tv)\/\d+\/credits$/.test(path);
}

export async function handler(event) {
  if (event.httpMethod !== 'GET') return json(405, { message: 'Method not allowed.' });

  const token = process.env.TMDB_READ_TOKEN;
  if (!token) return json(503, { message: 'Search is not available right now.' });

  const params = event.queryStringParameters || {};
  const path = String(params.path || '');
  if (!validPath(path)) return json(400, { message: 'Invalid search request.' });

  const url = new URL(`${TMDB_BASE}${path}`);
  for (const key of ['query', 'include_adult', 'language', 'page']) {
    if (params[key] !== undefined) url.searchParams.set(key, String(params[key]));
  }

  try {
    const upstream = await fetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        accept: 'application/json'
      }
    });
    const body = await upstream.text();
    return {
      statusCode: upstream.status,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff'
      },
      body: body || '{}'
    };
  } catch (_error) {
    return json(502, { message: 'Search is temporarily unavailable. Please try again.' });
  }
}
