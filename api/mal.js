export default async function malProfile(req, res) {
  const params = new URL(req.url, 'http://localhost').searchParams;
  const name = params.get('name');
  const offset = params.get('offset');
  if (!name || !/^[\w-]{1,32}$/.test(name) || !/^\d{1,7}$/.test(offset)) {
    return res.writeHead(400).end();
  }
  try {
    const response = await fetch(`https://myanimelist.net/animelist/${name}/load.json?status=7&offset=${offset}`, {
      headers: { 'X-Requested-With': 'XMLHttpRequest' },
      signal: AbortSignal.timeout(20000),
    });
    if (!response.ok) return res.writeHead(response.status).end();
    const rows = await response.json();
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(rows));
  } catch {
    res.writeHead(502).end();
  }
}
