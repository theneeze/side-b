// SIDE B: finds sleeve art for records Spotify could not match.
// Tries, in order: Discogs (exact pressing, needs DISCOGS_TOKEN), iTunes, Cover Art Archive.
// Returns candidate image URLs; the app keeps the first one that loads.
// Every call must carry a valid Spotify token, same as the other functions.

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

const UA = 'SIDE-B/1.0 (https://side-b-seven.vercel.app)';

async function spotifyUser(req) {
  const auth = req.headers.get('authorization') || '';
  if (!auth.startsWith('Bearer ')) return null;
  const me = await fetch('https://api.spotify.com/v1/me', { headers: { authorization: auth } });
  if (!me.ok) return null;
  const user = await me.json();
  const allowed = (process.env.ALLOWED_SPOTIFY_IDS || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (allowed.length && !allowed.includes(user.id)) return false;
  return user;
}

const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/\s*\(\d+\)\s*/g, ' ')
  .replace(/\[[^\]]*\]|\([^)]*(remaster|edition|deluxe|version|mono|stereo|reissue)[^)]*\)/g, ' ')
  .replace(/&/g, ' and ').replace(/^the\s+/, '').replace(/[^a-z0-9]+/g, ' ').trim();
const firstArtist = (a) => String(a || '').split(/,| & | feat\.? | ft\.? | and | - /i)[0];
const sameArtist = (a, b) => { const x = norm(firstArtist(a)), y = norm(firstArtist(b)); return !!x && !!y && (x.includes(y) || y.includes(x)); };
const sameTitle = (a, b) => { const x = norm(a), y = norm(b); return !!x && !!y && (x === y || x.includes(y) || y.includes(x)); };

async function getJSON(url, headers = {}, ms = 6000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(url, { headers: { 'user-agent': UA, ...headers }, signal: ctl.signal });
    if (!r.ok) return null;
    return await r.json();
  } catch { return null; } finally { clearTimeout(t); }
}

async function discogs(rid) {
  const token = process.env.DISCOGS_TOKEN;
  if (!token || !rid) return [];
  const d = await getJSON(`https://api.discogs.com/releases/${encodeURIComponent(rid)}`, { authorization: `Discogs token=${token}` });
  const imgs = d?.images || [];
  const primary = imgs.find((i) => i.type === 'primary') || imgs[0];
  return primary ? [{ src: 'discogs', url: primary.uri || primary.resource_url }].filter((c) => c.url) : [];
}

async function itunes(artist, title) {
  const q = `${firstArtist(artist)} ${title}`;
  const d = await getJSON(`https://itunes.apple.com/search?media=music&entity=album&limit=8&country=gb&term=${encodeURIComponent(q)}`);
  const hit = (d?.results || []).find((a) => sameArtist(a.artistName, artist) && sameTitle(a.collectionName, title));
  if (!hit?.artworkUrl100) return [];
  return [{ src: 'itunes', url: hit.artworkUrl100.replace(/\/\d+x\d+bb\./, '/600x600bb.') }];
}

async function caa(artist, title) {
  const q = `releasegroup:"${String(title).replace(/"/g, '')}" AND artist:"${firstArtist(artist).replace(/"/g, '')}"`;
  const d = await getJSON(`https://musicbrainz.org/ws/2/release-group/?fmt=json&limit=5&query=${encodeURIComponent(q)}`);
  const hits = (d?.['release-groups'] || []).filter((g) => (g.score || 0) >= 85 && sameTitle(g.title, title)
    && (g['artist-credit'] || []).some((c) => sameArtist(c.name || c.artist?.name, artist)));
  for (const g of hits.slice(0, 2)) {
    const url = `https://coverartarchive.org/release-group/${g.id}/front-500`;
    try {
      const r = await fetch(url, { method: 'HEAD', redirect: 'follow', headers: { 'user-agent': UA } });
      if (r.ok) return [{ src: 'caa', url }];
    } catch { /* try the next one */ }
  }
  return [];
}

export async function GET(req) {
  const user = await spotifyUser(req);
  if (user === null) return json({ error: 'Spotify session expired, sign in again' }, 401);
  if (user === false) return json({ error: 'This Spotify account is not allowed' }, 403);

  const u = new URL(req.url);
  const artist = (u.searchParams.get('artist') || '').slice(0, 200);
  const title = (u.searchParams.get('title') || '').slice(0, 200);
  const rid = (u.searchParams.get('rid') || '').replace(/\D/g, '').slice(0, 12);
  if (!title) return json({ error: 'Missing title' }, 400);

  // Discogs and iTunes together; the slower Cover Art Archive only when iTunes found nothing.
  const [d, i] = await Promise.all([discogs(rid), itunes(artist, title)]);
  const found = [...d, ...i];
  if (!i.length) found.push(...await caa(artist, title));
  return json({ candidates: found, discogs: !!process.env.DISCOGS_TOKEN });
}
