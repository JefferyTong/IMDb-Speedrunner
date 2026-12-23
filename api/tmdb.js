
const TMDB_BASE = 'https://api.themoviedb.org/3';

const VALID_PATH = (path) =>
  path === '/search/person' ||
  /^\/person\/\d+\/combined_credits$/.test(path) ||
  /^\/(movie|tv)\/\d+\/credits$/.test(path);

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (req.method !== 'GET') {
    return res.status(405).json({ message: 'Method not allowed.' });
  }

  const token = process.env.TMDB_READ_TOKEN;

  if (!token) {
    return res.status(503).json({
      message: 'Search is not available right now.'
    });
  }

  const path = String(req.query.path || '');

  if (!VALID_PATH(path)) {
    return res.status(400).json({
      message: 'Invalid search request.'
    });
  }

  const url = new URL(`${TMDB_BASE}${path}`);

  for (const key of ['query', 'include_adult', 'language', 'page']) {
    if (req.query[key] !== undefined) {
      url.searchParams.set(key, String(req.query[key]));
    }
  }

  try {
    const upstream = await fetch(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        accept: 'application/json'
      }
    });

    const body = await upstream.text();

    res.setHeader(
      'Content-Type',
      'application/json; charset=utf-8'
    );

    return res.status(upstream.status).send(body || '{}');
  } catch {
    return res.status(502).json({
      message: 'Search is temporarily unavailable. Please try again.'
    });
  }
}
