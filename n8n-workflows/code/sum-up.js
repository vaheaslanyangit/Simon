// One answer, for the form's last page and for the API.
const req = $('Read the request').first().json;
const built = $('Build the post').first().json;

let ok = false;
let message = built.message ?? '';
let postiz = null;

if (built.ready) {
  const sent = $('Send to Postiz').first().json;
  postiz = sent.body ?? null;
  ok = sent.statusCode < 300;
  const where = built.targets.map((t) => `${t.label} (${t.name})`).join(', ');
  if (ok) {
    message =
      req.mode === 'now'
        ? `Sent to Postiz to post now on ${where}. Each post's link appears in Postiz once it is live.`
        : `Saved as drafts in Postiz for ${where}. Nothing is public yet: open Postiz to check and publish them.`;
    if (built.shortened.length) message += ` The caption was shortened to fit ${built.shortened.join(', ')}.`;
  } else {
    message = `Postiz refused the post (${sent.statusCode}): ${JSON.stringify(sent.body ?? '').slice(0, 400)}`;
  }
  if (built.missing.length) message += ` Not connected in Postiz, so skipped: ${built.missing.join(', ')}.`;
}

return [{ json: { ok, mode: req.mode, message, channels: built.targets ?? [], postiz, source: req.source } }];
