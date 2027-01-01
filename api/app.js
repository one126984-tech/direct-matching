const { neon } = require('@neondatabase/serverless');
const { RtcTokenBuilder, RtcRole } = require('agora-token');
const webpush = require('web-push');
const { make, Bad, COOKIE } = require('./_core');

const buildToken = (id, cert, ch, uid, sec) => RtcTokenBuilder.buildTokenWithUid(id, cert, ch, uid, RtcRole.PUBLISHER, sec, sec);
let run;
function ready() {
  if (run) return run;
  const { DATABASE_URL, AGORA_APP_CERTIFICATE } = process.env;
  if (!DATABASE_URL || !AGORA_APP_CERTIFICATE) return null;
  const sql = neon(DATABASE_URL.trim());
  run = make({
    q: (text, params = []) => sql.query(text, params),
    appId: process.env.AGORA_APP_ID || 'fd86196f3e554ec086cf672171e6642b',
    cert: AGORA_APP_CERTIFICATE.trim(), buildToken, webpush,
  });
  return run;
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST' || !/^application\/json/i.test(req.headers['content-type'] || '')) return res.status(405).json({ error: '잘못된 요청입니다.' });
  try {
    const go = ready();
    if (!go) return res.status(503).json({ error: '통화 설정이 아직 끝나지 않았습니다. (비밀 값 등록 필요)' });
    const m = (req.headers.cookie || '').match(new RegExp('(?:^|;\\s*)' + COOKIE + '=([0-9a-f]{64})'));
    const { _session, ...out } = await go(req.body, m && m[1]);
    if (_session) res.setHeader('Set-Cookie', `${COOKIE}=${_session}; Path=/; Max-Age=5184000; HttpOnly; Secure; SameSite=Lax`);
    return res.status(200).json(out);
  } catch (e) {
    if (e instanceof Bad) return res.status(e.status).json({ error: e.message });
    console.error('api error', e && e.message);
    return res.status(500).json({ error: '잠시 문제가 생겼습니다. 다시 시도해 주세요.' });
  }
};
