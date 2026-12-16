// Builds one Postiz post for every connected channel that was chosen.
const req = $('Read the request').first().json;
const uploaded = (req.videoUrl ? $('Upload from link') : $('Upload the video')).first().json;
const listed = $('Channels in Postiz').first().json;

const fail = (message) => [{ json: { ready: false, message } }];
const said = (body) => JSON.stringify(body ?? '').slice(0, 300);

if (uploaded.statusCode === 401 || listed.statusCode === 401) {
  return fail('Postiz did not accept the API key. Copy the key from Postiz (Settings, Public API) into the n8n credential "Postiz API key".');
}
if (uploaded.statusCode >= 300 || !uploaded.body?.id || !uploaded.body?.path) {
  return fail(`Postiz could not take the video (${uploaded.statusCode}): ${said(uploaded.body)}`);
}
if (listed.statusCode >= 300 || !Array.isArray(listed.body)) {
  return fail(`Postiz did not list its channels (${listed.statusCode}): ${said(listed.body)}`);
}

const FAMILY = {
  linkedin: 'linkedin',
  'linkedin-page': 'linkedin',
  x: 'x',
  instagram: 'instagram',
  'instagram-standalone': 'instagram',
  threads: 'threads',
  tiktok: 'tiktok',
  youtube: 'youtube',
  facebook: 'facebook',
};
const LABEL = { linkedin: 'LinkedIn', x: 'X', instagram: 'Instagram', threads: 'Threads', tiktok: 'TikTok', youtube: 'YouTube', facebook: 'Facebook' };
// The longest text each takes. X allows more for paid accounts; 280 is safe for all.
const LIMIT = { x: 280, threads: 500, instagram: 2200, tiktok: 2200, linkedin: 3000, youtube: 5000, facebook: 60000 };

const live = listed.body.filter((channel) => !channel.disabled && FAMILY[channel.identifier]);
const chosen = live.filter((channel) => req.channels.includes(FAMILY[channel.identifier]));
const missing = req.channels.filter((family) => !live.some((channel) => FAMILY[channel.identifier] === family)).map((f) => LABEL[f]);
if (chosen.length === 0) {
  const connected = live.map((c) => `${LABEL[FAMILY[c.identifier]]} (${c.name})`).join(', ') || 'none';
  return fail(`None of the chosen channels is connected in Postiz. Connected: ${connected}.`);
}

/** Whole sentences that fit, then the link, when the caption is too long. */
function fit(caption, limit) {
  if (caption.length <= limit) return { text: caption, cut: false };
  const link = (caption.match(/https?:\/\/\S+/g) ?? []).pop();
  const tail = link ? `\n\n${link}` : '';
  const room = limit - tail.length;
  const flat = caption.replace(link ?? '\u0000', '').replace(/\s+/g, ' ').trim();
  let kept = '';
  for (const sentence of flat.match(/[^.!?]+[.!?]+(\s|$)/g) ?? []) {
    if ((kept + sentence).trim().length > room) break;
    kept += sentence;
  }
  kept = kept.trim() || `${flat.slice(0, room - 1).trimEnd()}…`;
  return { text: kept + tail, cut: true };
}

/** Postiz reads the text as its editor writes it: one paragraph a line. */
const escape = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const asHtml = (value) => value.split('\n').map((line) => `<p>${escape(line.trim())}</p>`).join('');

function settingsFor(family) {
  switch (family) {
    case 'youtube':
      return { title: req.title, type: 'public', selfDeclaredMadeForKids: 'no', tags: [] };
    case 'tiktok':
      return {
        title: req.title.slice(0, 90),
        privacy_level: 'PUBLIC_TO_EVERYONE',
        duet: true,
        stitch: true,
        comment: true,
        autoAddMusic: 'no',
        brand_content_toggle: false,
        brand_organic_toggle: false,
        content_posting_method: 'DIRECT_POST',
      };
    case 'x':
      return { who_can_reply_post: 'everyone' };
    case 'instagram':
      return { post_type: 'post', collaborators: [] };
    case 'linkedin':
      return { post_as_images_carousel: false };
    default:
      return {};
  }
}

const media = [{ id: uploaded.body.id, path: uploaded.body.path }];
const shortened = new Set();
const posts = chosen.map((channel) => {
  const family = FAMILY[channel.identifier];
  const { text, cut } = fit(req.caption, LIMIT[family]);
  if (cut) shortened.add(LABEL[family]);
  return {
    integration: { id: channel.id },
    value: [{ content: asHtml(text), image: media }],
    settings: settingsFor(family),
  };
});

return [
  {
    json: {
      ready: true,
      body: { type: req.mode, shortLink: false, date: new Date().toISOString(), tags: [], posts },
      targets: chosen.map((c) => ({ label: LABEL[FAMILY[c.identifier]], name: c.name, id: c.id })),
      shortened: [...shortened],
      missing,
    },
  },
];
