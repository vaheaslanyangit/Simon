// Reads what came in, from the form or from the API, into one shape.
// Postiz as this computer reaches it (Simon/postiz-app, port 4007).
const POSTIZ = 'http://localhost:4007/api';
const CHANNELS = ['linkedin', 'x', 'instagram', 'threads', 'tiktok', 'youtube', 'facebook'];

const item = $input.first();
const fromApi = item.json.body !== undefined && item.json.headers !== undefined;
const given = fromApi ? (item.json.body ?? {}) : item.json;

const text = (value) =>
  (typeof value === 'string' ? value : Array.isArray(value) ? value.join(',') : value == null ? '' : String(value)).trim();

// Platforms do not read markdown: a link becomes its address, bold becomes plain.
const plain = (value) =>
  value
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (_, label, url) => {
      const bare = (s) => s.replace(/^https?:\/\//, '').replace(/\/$/, '').toLowerCase();
      return bare(label) === bare(url) ? url : `${label} ${url}`;
    })
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\r\n/g, '\n')
    .trim();

const caption = plain(text(given.caption));
if (!caption) throw new Error('A caption is needed.');

let channels = given.channels;
if (typeof channels === 'string') channels = channels.split(',');
channels = (Array.isArray(channels) ? channels : [])
  .map((c) => text(c).toLowerCase().replace(/^twitter$/, 'x'))
  .filter(Boolean);
const unknown = channels.filter((c) => c !== 'all' && !CHANNELS.includes(c));
if (unknown.length) throw new Error(`Unknown channel: ${unknown.join(', ')}. Use any of: ${CHANNELS.join(', ')}.`);
if (channels.length === 0 || channels.includes('all')) channels = [...CHANNELS];

// Nothing goes public unless asked for in so many words.
const word = text(given.mode).toLowerCase();
const mode = word === 'now' || word === 'post now' ? 'now' : 'draft';

// YouTube needs a title of 2 to 100 characters: the one given, or the caption's first sentence.
const firstSentence = caption.split('\n').find((line) => line.trim()) ?? caption;
let title = text(given.title) || (firstSentence.match(/^.*?[.!?](\s|$)/)?.[0] ?? firstSentence);
title = title.trim().slice(0, 100);
if (title.length < 2) title = 'New video';

const videoUrl = text(given.video_url ?? given.videoUrl);
const key = Object.keys(item.binary ?? {})[0];
if (!key && !videoUrl) throw new Error('Give the video: an MP4 file, or a public video_url.');

const binary = {};
if (key) {
  const file = { ...item.binary[key] };
  const isMp4 = file.mimeType === 'video/mp4' || /\.mp4$/i.test(file.fileName ?? '') || file.fileExtension === 'mp4';
  if (!isMp4) throw new Error(`Postiz takes MP4 videos only; this file is ${file.mimeType ?? 'of an unknown type'}.`);
  file.mimeType = 'video/mp4';
  if (!/\.mp4$/i.test(file.fileName ?? '')) file.fileName = 'video.mp4';
  binary.video = file;
}

return [
  {
    json: { postiz: POSTIZ, caption, title, channels, mode, videoUrl: key ? '' : videoUrl, source: fromApi ? 'api' : 'form' },
    binary,
  },
];
