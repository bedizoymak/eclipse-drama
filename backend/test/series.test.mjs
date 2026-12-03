import assert from 'node:assert/strict';
import { test } from 'node:test';
import { seriesFromHtml, seriesURL } from '../lib/series.mjs';

test('series URL is canonicalized and restricted to supported catalog pages', () => {
  assert.equal(seriesURL('https://shortizle.com/icerik/bir-dizi?utm_campaign=x#test'), 'https://shortizle.com/icerik/bir-dizi/');
  for (const url of ['https://shortizle.com.evil.test/icerik/bir-dizi', 'https://127.0.0.1/icerik/bir-dizi',
    'https://shortizle.com:8080/icerik/bir-dizi', 'https://x@shortizle.com/icerik/bir-dizi',
    'https://minidiziizle.com/bolum/bir-dizi-1-bolum/', 'http://shortizle.com/icerik/bir-dizi']) {
    assert.throws(() => seriesURL(url), { code: 'UNSUPPORTED_SERIES_URL' });
  }
});

test('Minidizi episodes are numbered, scoped to the series and deduplicated', () => {
  const html = `<meta property="og:title" content="Bir Dizi Türkçe Altyazılı İzle | Mini Dizi İzle">
    <meta property="og:image" content="/cover.webp">
    <a href="/bolum/bir-dizi-2-bolum/">2</a><a href="/bolum/bir-dizi-1-bolum/">1</a>
    <a href="/bolum/bir-dizi-1-bolum/">Duplicate</a><a href="https://evil.test/bolum/bir-dizi-3-bolum/">Foreign</a>
    <a href="/bolum/baska-dizi-3-bolum/">Another series</a>`;
  const series = seriesFromHtml(html, 'https://minidiziizle.com/icerik/bir-dizi/');
  assert.equal(series.title, 'Bir Dizi');
  assert.equal(series.coverUrl, 'https://minidiziizle.com/cover.webp');
  assert.deepEqual(series.episodes.map(episode => episode.number), [1, 2]);
  assert.throws(() => seriesFromHtml('<title>Gaps</title><a href="/bolum/bir-dizi-2-bolum/">2</a>',
    'https://minidiziizle.com/icerik/bir-dizi/'), { code: 'INCOMPLETE_SERIES' });
});

test('Shortizle uses the advertised count when the visible list is paginated', () => {
  const series = seriesFromHtml('<title>Bir Dizi | Shortizle</title><a href="/watch/bir-dizi/1/1">1</a><script>{"episode_count":3}</script>',
    'https://shortizle.com/icerik/bir-dizi/');
  assert.deepEqual(series.episodes.map(episode => episode.ref), [1, 2, 3].map(n => 'https://shortizle.com/watch/bir-dizi/1/' + n));
});
