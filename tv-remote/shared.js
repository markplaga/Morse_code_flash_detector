// Shared helpers for the TV receiver and the phone remote.
// Messages are relayed through ntfy.sh (free, no account) on a private random topic.
var RELAY = 'https://ntfy.sh/';
var TOPIC_PREFIX = 'tvremote-';

function topicFor(code) { return TOPIC_PREFIX + code.toLowerCase(); }

function newCode() {
  var chars = 'abcdefghjkmnpqrstuvwxyz23456789';
  var out = '';
  var buf = new Uint8Array(12);
  (window.crypto || window.msCrypto).getRandomValues(buf);
  for (var i = 0; i < buf.length; i++) out += chars[buf[i] % chars.length];
  return out;
}

function cleanCode(s) { return (s || '').toLowerCase().replace(/[^a-z0-9]/g, ''); }

function normalizeUrl(u) {
  u = (u || '').trim();
  if (!u) return '';
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(u)) u = 'https://' + u;
  return u;
}
