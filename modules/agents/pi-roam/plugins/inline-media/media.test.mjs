import { test } from 'node:test';
import assert from 'node:assert/strict';
import { obj, str } from '@earendil-works/pi-roam/v1';
import { mediaKind, maxBytes, pendingMedia, sentMedia } from './media.ts';

test('same-name uploads keep their own IDs even when the first is not previewable', () => {
  const good = new File(['image'], 'image.png', { type: 'image/png' });
  const chips = ['first', 'second'].map(id => ({ id, label: good.name }));
  for (const bad of [
    { name: good.name, type: good.type, size: maxBytes + 1 },
    new File([], good.name, { type: 'application/octet-stream' }),
  ]) {
    const matches = pendingMedia([bad, good], chips);
    assert.equal(matches.has('first'), false);
    assert.equal(matches.get('second'), good);
  }
});

test('ambiguous duplicates after a skipped file do not disturb other uploads', () => {
  const a = new File([], 'image.png', { type: 'image/png' });
  const b = new File([], 'other.png', { type: 'image/png' });
  const matches = pendingMedia([a, b, a], [{ id: 'one', label: a.name }, { id: 'two', label: b.name }]);
  assert.equal(matches.has('one'), false);
  assert.equal(matches.get('two'), b);
});

test('preview targets ignore malformed subjects, dotfiles and non-inline formats', () => {
  const file = {
    type: { name: 'pi.files.file', subject: obj({ path: str(), machine: str() }) },
  };
  const mention = label => ({ type: file.type.name, label, subject: { machine: 'local', path: `/${label}` } });
  const photos = sentMedia([
    mention('.png'), mention('a.png'), mention('skip.bmp'),
    { ...mention('old.png'), subject: null }, mention('b.png'),
  ], file);
  assert.deepEqual(photos.map(p => p.path), ['/a.png', '/b.png']);
});

test('only supported local file paths are previewed', () => {
  for (const path of ['clip.MP4', 'x.mov', '/tmp/v.WEBM', 'v.m4v', 'v.ogv']) assert.equal(mediaKind(path), 'video');
  for (const extension of ['mp3', 'wav', 'flac', 'opus', 'm4a', 'aac', 'ogg', 'oga']) assert.equal(mediaKind(`a.${extension}`), 'audio');
  for (const path of ['C:\\photos\\.png', 'a.svg', 'x.mp4.html', 'https://x/a.mp3', 'file:///a.wav', '~/v.mov', 'clip\n.wav', 'a.mp4/'])
    assert.equal(mediaKind(path), undefined);
});

test('mixed media keeps attachment order, original paths and original machines', () => {
  const file = {
    type: { name: 'pi.files.file', subject: obj({ path: str(), machine: str() }) },
  };
  const mention = path => ({ type: file.type.name, label: 'clip.mp4', subject: { machine: 'other', path } });
  const items = sentMedia([
    mention('/a.png'), mention('/b.webm'), mention('/c.wav'), mention('/d.png'), mention('/e.txt'),
    { ...mention('/folder.mp4'), label: 'folder.mp4/' }, { ...mention('/f.wav'), type: 'other' },
  ], file);
  assert.deepEqual(items.map(item => [item.kind, item.path]), [
    ['image', '/a.png'], ['video', '/b.webm'], ['audio', '/c.wav'], ['image', '/d.png'],
  ]);
  assert.ok(items.every(item => item.machine === 'other'));
});

test('large pending video and audio are not limited by the image cache', () => {
  const files = [
    { name: 'movie.mp4', type: 'video/mp4', size: maxBytes + 1 },
    { name: 'track.flac', type: '', size: maxBytes + 1 },
    { name: 'good.ogg', type: 'application/ogg', size: 2 },
    { name: 'bad.mp3', type: 'text/html', size: 2 },
  ];
  const result = pendingMedia(files, files.map(({ name }) => ({ label: name, id: name })));
  assert.deepEqual([...result.values()], files.slice(0, 3));
});
