// 다이렉트 매칭 시험 통화 서버. q(sql, params)는 결과 행 배열을 돌려준다.
const crypto = require('crypto');
const { tickets, saleState, DAYS, dateOf, startOf } = require('./_prices');

const REG = ['김포', '일산', '파주', '인천', '부천', '서울', '그 밖의 지역'];
const WHEN = ['1년 안에', '2~3년 안에', '좋은 사람을 만나면'];
const VAL = ['대화가 잘 통하기', '생활비 감각', '아이 계획', '집안일 나누기', '각자의 시간', '가족과의 거리', '건강한 생활'];
const ANY = '아무 때나 좋음';
const DAY = ['월', '화', '수', '목', '금', '토', '일'];
const DAYSET = ['모두 가능', '평일', '주말'];
const WHY = ['돈이나 투자를 권했어요', '성적인 말이나 욕을 했어요', '연락처를 억지로 물었어요', '미혼이 아닌 것 같아요', '그 밖의 이유'];
const LV = ['그래요', '보통', '아니에요'];
const SMOKE = ['안 피워요', '가끔 피워요', '피워요'];
const DRINK = ['안 마셔요', '가끔 마셔요', '즐겨 마셔요'];
const KIDS = ['원해요', '상의해서 정해요', '원하지 않아요'];
const HOME = [...REG, '어디든 좋아요'];
const CHECKS = `(select coalesce(json_object_agg(v.kind, v.status), '{}'::json) from verifications v where v.member_id=m.id) checks`;
// 나이 범위: 둘 다 비면 상관없음, 정하면 5년 이상
const range = (a, b) => {
  if (a == null && b == null) return [null, null];
  a = Number(a); b = Number(b);
  if (!Number.isInteger(a) || !Number.isInteger(b) || a < 20 || b > 80) throw new Bad('나이를 다시 골라 주세요.');
  if (b - a < 5) throw new Bad('나이 범위는 5년 이상으로 골라 주세요.');
  return [a, b];
};
const YEAR = `extract(year from now() at time zone 'Asia/Seoul')::int`;
const CALL_SEC = 20 * 60;
// 신청 제한. 시험 기간이라 거절 뒤 쉬는 시간과 하루 신청 수를 느슨하게 둔다(공개 때 7일, 10명).
const MAX_OUT = 3, MAX_IN = 5, DAY_MAX = 30, REST = '5 minutes';
const MAX_TRY = 5;
const ONLINE = `m.last_seen_at > now() - interval '20 seconds'`;
const NOBLOCK = (a, b) => `not exists (select 1 from blocks k where (k.member_id=${a} and k.blocked_id=${b}) or (k.member_id=${b} and k.blocked_id=${a}))`;
const COOKIE = 'dm_s';

class Bad extends Error { constructor(msg, status = 400) { super(msg); this.status = status; } }
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const str = (v, n) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
const pick = (v, list) => (Array.isArray(v) ? [...new Set(v)].filter(x => list.includes(x)) : []);
// 요일: 묶음 하나 또는 요일 목록. 고른 요일이 묶음과 같으면 묶음으로 줄인다.
const daysOf = v => {
  const set = pick(v, DAYSET);
  if (set.length) return [set[0]];
  const d = DAY.filter(x => pick(v, DAY).includes(x)), k = d.join('');
  return k === '월화수목금토일' ? ['모두 가능'] : k === '월화수목금' ? ['평일'] : k === '토일' ? ['주말'] : d;
};
// 시간: '아무 때나 좋음', '19-22'(그 시간만), '!9-18'(그 시간만 빼고)
const timesOf = v => {
  const t = Array.isArray(v) ? v[0] : null;
  if (t === ANY) return [ANY];
  const m = typeof t === 'string' && /^(!?)(\d{1,2})-(\d{1,2})$/.exec(t);
  if (!m) return [];
  const a = +m[2], b = +m[3];
  if (a < 6 || b > 24 || a >= b) throw new Bad('끝나는 시간을 시작 시간보다 늦게 골라 주세요.');
  if (a === 6 && b === 24) { if (m[1]) throw new Bad('하루 전체를 뺄 수는 없습니다.'); return [ANY]; }
  return [`${m[1]}${a}-${b}`];
};
const uuid = v => { if (typeof v !== 'string' || !/^[0-9a-f-]{36}$/i.test(v)) throw new Bad('잘못된 요청입니다.'); return v; };
const contact = t => /\d[\d\s.\-]{6,}\d|(?<!\d)01[016789]|카톡|카카오|텔레그램|라인\s*아이디|인스타|@|https?:|www\.|공\s*일\s*공/i.test(t);

// 연결된 신청: 게이트번호를 준 지 10분이 안 됐거나, 끝나지 않은 통화
const LIVE = `r.status='accepted' and c.ended_at is null and (
  (c.id is null and r.answered_at > now() - interval '10 minutes')
  or (c.ends_at is null and c.created_at > now() - interval '10 minutes')
  or c.ends_at > now())`;

// 알림 주소는 브라우저 회사 것만 받는다
const PUSH_HOST = /^(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9.-]+\.push\.apple\.com|[a-z0-9.-]+\.notify\.windows\.com)$/;
const BOOK_OPEN = `b.at between now() - interval '20 minutes' and now() + interval '10 minutes'`;

function make({ q, appId, cert, buildToken, webpush }) {
  let vapid, lastRemind = 0;
  async function keys() {
    if (vapid) return vapid;
    let [x] = await q(`select value from settings where key='vapid'`);
    if (!x) {
      await q(`insert into settings (key,value) values ('vapid',$1::jsonb) on conflict do nothing`, [JSON.stringify(webpush.generateVAPIDKeys())]);
      [x] = await q(`select value from settings where key='vapid'`);
    }
    return (vapid = x.value);
  }
  // 화면을 보고 있지 않은 회원에게만 보낸다. 잠금 화면에 보이므로 이름이나 내용은 넣지 않는다.
  async function notify(ids, body, tag) {
    try {
      const subs = await q(`select s.* from push_subs s join members m on m.id=s.member_id where s.member_id = any($1::uuid[]) and m.status='active'
        and coalesce(m.last_seen_at < now() - interval '8 seconds', true)`, [ids]);
      if (!subs.length) return;
      const k = await keys();
      await Promise.all(subs.map(s => webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify({ body, tag }),
        { vapidDetails: { subject: 'https://www.directmatching.kr', publicKey: k.publicKey, privateKey: k.privateKey }, TTL: 600, urgency: 'high', timeout: 4000 })
        .catch(async e => { if (e && (e.statusCode === 404 || e.statusCode === 410)) await q('delete from push_subs where endpoint=$1', [s.endpoint]); })));
    } catch (e) { console.error('push error', e && e.message); }
  }
  const adminIds = async () => (await q(`select id from members where is_admin and status='active'`)).map(x => x.id);
  const passOf = id => String(crypto.createHmac('sha256', cert).update('pass:' + id).digest().readUInt32BE(0) % 10000).padStart(4, '0');
  const age = y => { const a = new Date().getFullYear() - y, d = Math.floor(a / 10) * 10, r = a % 10; return `${d}대 ${r < 4 ? '초반' : r < 7 ? '중반' : '후반'}`; };
  const card = m => ({ id: m.id, nick: m.nickname, sex: m.sex, age: age(m.birth_year), region: m.region, when: m.marry_when, intro: m.intro, vals: m.vals, days: m.days, times: m.times, timeEtc: m.time_etc, smoke: m.smoke, drink: m.drink, kids: m.kids, home: m.home_region, checks: m.checks || {} });
  const more = b => [range(b.wantMin, b.wantMax), [[b.smoke, SMOKE], [b.drink, DRINK], [b.kids, KIDS], [b.home, HOME]].map(([v, l]) => (l.includes(v) ? v : null))].flat();

  async function who(token) {
    if (!token) return null;
    const [m] = await q(`update members m set last_seen_at=now() from sessions s
      where s.token_hash=$1 and s.expires_at>now() and s.member_id=m.id and m.status='active' returning m.*, s.expires_at s_exp`, [sha(token)]);
    return m || null;
  }

  async function live(me) {
    const [r] = await q(`select r.id, r.from_member, r.to_member, r.entered_at, coalesce(c.kind, r.kind) kind, c.id call_id, c.ends_at, o.nickname, o.sex
      from call_requests r left join calls c on c.request_id=r.id
      join members o on o.id = case when r.from_member=$1 then r.to_member else r.from_member end
      where (r.from_member=$1 or r.to_member=$1) and ${LIVE} order by r.answered_at desc limit 1`, [me.id]);
    return r;
  }

  async function mine(me, callId) {
    const [c] = await q(`select c.*, r.from_member, r.to_member from calls c join call_requests r on r.id=c.request_id
      where c.id=$1 and (r.from_member=$2 or r.to_member=$2)`, [uuid(callId), me.id]);
    if (!c) throw new Bad('통화를 찾을 수 없습니다.', 404);
    c.other = c.from_member === me.id ? c.to_member : c.from_member;
    return c;
  }

  // 둘 다 이어 가기를 고른 통화만 사진을 열 수 있다
  async function matched(me, callId) {
    const c = await mine(me, callId);
    const [x] = await q(`select m.nickname, m.sex from reviews a join reviews b on b.call_id=a.call_id and b.member_id<>a.member_id and b.choice<>'stop'
      join members m on m.id=b.member_id where a.call_id=$1 and a.member_id=$2 and a.choice<>'stop' and m.status='active' and ${NOBLOCK('$2', 'm.id')}`, [c.id, me.id]);
    if (!x) throw new Bad('두 분의 마음이 같았던 통화에서만 사진을 주고받을 수 있습니다.');
    return { ...c, nick: x.nickname, sex: x.sex };
  }
  const H24 = 24 * 3600e3;
  async function stages(me, c) {
    const rows = await q('select member_id, stage, status, at from photo_consents where call_id=$1', [c.id]);
    const one = (id, n) => rows.find(x => x.member_id === id && x.stage === n);
    const out = [1, 2].map(n => {
      const a = one(me.id, n), b = one(c.other, n), t = x => new Date(x.at).getTime(), yes = x => x && x.status === 'yes';
      if (yes(a) && yes(b)) { const end = Math.max(t(a), t(b)) + H24; return end > Date.now() ? { stage: n, mine: 'yes', theirs: 'yes', open: true, until: new Date(end).toISOString() } : { stage: n, mine: 'none', theirs: 'none', open: false, old: true }; }
      const live = x => (!x ? 'none' : x.status === 'yes' && Date.now() - t(x) > H24 ? 'none' : x.status);
      const mine_ = live(a), th = live(b);
      return { stage: n, mine: mine_, theirs: th === 'no' && mine_ !== 'yes' ? 'none' : th, open: false };
    });
    if (!out[0].open) { out[1].open = false; delete out[1].until; out[1].locked = true; }
    return out;
  }
  const xml = t => String(t).replace(/[&<>"']/g, x => `&#${x.charCodeAt(0)};`);
  // 시험용 풍경 그림. 실제 사진도 이 자리에서 승낙을 확인한 뒤에만 내보낸다.
  const sample = (sex, n, viewer) => {
    const [sky, far, near, sun] = sex === '여' ? ['#FFE3EE', '#CDB9FF', '#8F6BF0', '#FF9CC2'] : ['#E2F0FF', '#A9C7E8', '#3F6E9E', '#FFC76B'], k = n === 1 ? 1 : 2.4;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400"><rect width="400" height="400" fill="${sky}"/><g transform="translate(${200 - 200 * k} ${230 - 230 * k}) scale(${k})"><circle cx="262" cy="150" r="30" fill="${sun}"/><path d="M0 250L90 170L160 225L240 150L330 230L400 190V400H0z" fill="${far}"/><path d="M0 300Q120 240 220 285T400 270V400H0z" fill="${near}"/><path d="M200 262v-34M200 240l-14 10M200 240l14 10" stroke="#2B1A63" stroke-width="4" stroke-linecap="round"/></g><g fill="#2B1A63" fill-opacity=".22" font-family="sans-serif" font-size="22" font-weight="700">${[0, 1, 2, 3].map(i => `<text x="${20 + (i % 2) * 150}" y="${70 + i * 95}" transform="rotate(-14 200 200)">${xml(viewer)}님이 보는 중</text>`).join('')}</g></svg>`;
  };
  // 이용 멈춤: 진행 중인 신청과 대화를 함께 끝낸다
  async function stop(id) {
    await q(`update members set status='suspended', wait_until=null where id=$1`, [id]);
    await q(`update calls c set ended_at=now(), end_reason='report' from call_requests r where r.id=c.request_id and (r.from_member=$1 or r.to_member=$1) and c.ended_at is null`, [id]);
    await q(`update bookings set status='cancelled' where (from_member=$1 or to_member=$1) and status in ('pending','accepted')`, [id]);
    await q(`update call_requests r set status='cancelled' where (from_member=$1 or to_member=$1) and (status='pending' or (status='accepted' and not exists (select 1 from calls c where c.request_id=r.id)))`, [id]);
  }
  // 30분 안쪽에 이미 잡힌 약속이 있는지
  const clash = async (id, at) => (await q(`select 1 from bookings where status='accepted' and (from_member=$1 or to_member=$1) and at > $2::timestamptz - interval '30 minutes' and at < $2::timestamptz + interval '30 minutes' limit 1`, [id, new Date(at).toISOString()])).length > 0;
  // 누군가 접속해 있을 때 10분 안에 시작할 약속을 알린다
  async function remind() {
    if (Date.now() - lastRemind < 20e3) return;
    lastRemind = Date.now();
    const rows = await q(`update bookings set reminded=true where status='accepted' and not reminded and request_id is null and at between now() - interval '5 minutes' and now() + interval '10 minutes' returning from_member, to_member`);
    for (const x of rows) await notify([x.from_member, x.to_member], '곧 약속한 시간입니다. 들어와서 기다려 주세요.', 'book');
  }
  const ticketList = async () => { const [x] = await q(`select value from settings where key='tickets'`); return tickets(x && x.value); };
  const log = (me, action, detail, member, report) => q('insert into admin_log (admin_id,action,detail,member_id,report_id) values ($1,$2,$3,$4,$5)', [me.id, action, detail ? detail.slice(0, 300) : null, member || null, report || null]);
  const won = n => (n == null ? '판매 안 함' : n.toLocaleString('ko-KR') + '원');
  const clock = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  const saleText = x => `${x.name}, ${x.on_date || (x.days.length === 7 ? '매일' : x.days.join('·'))} ${clock(x.start_min)}~${clock(x.end_min)}, 일반 ${won(x.price)}, 확인 회원 ${won(x.member_price)}`;
  // 같은 종류끼리만 겹침을 막는다. 날짜 행사는 그날 요일 행사보다 먼저다.
  const overlap = (days, date, a, z, id) => q(`select 1 from sales where active and id<>$5::bigint and start_min<$3::int and end_min>$2::int and case when $4::text is null then on_date is null and days && $1::text[] else on_date=$4::text end limit 1`, [days, a, z, date, id || 0]);
  const admin = me => { if (!me.is_admin) throw new Bad('관리자만 할 수 있습니다.', 403); };

  const open = {
    // 로그인하지 않아도 볼 수 있는 가격표
    async price(b, token) {
      const me = await who(token);
      const ck = me ? await q(`select kind from verifications where member_id=$1 and kind in ('본인','미혼')`, [me.id]) : [];
      const sale = saleState(await q('select * from sales where active order by id'));
      return { now: Date.now(), in: !!me, verified: ck.length === 2, tickets: await ticketList(), sale };
    },
    async join(b) {
      const code = str(b.code, 20).toUpperCase().replace(/[^A-Z0-9]/g, '');
      const nick = str(b.nick, 20), birth = Number(b.birth), intro = str(b.intro, 60), etc = str(b.timeEtc, 30);
      const Y = new Date().getFullYear();
      if (!code) throw new Bad('초대 코드를 적어 주세요.');
      if (!nick || [...nick].length > 8) throw new Bad('닉네임을 8자 안으로 적어 주세요.');
      if (contact(nick) || contact(intro) || contact(etc)) throw new Bad('전화번호나 메신저 아이디는 적을 수 없습니다.');
      if (!Number.isInteger(birth) || birth < 1940 || birth > Y - 20) throw new Bad('태어난 해를 골라 주세요.');
      if (!['여', '남'].includes(b.sex)) throw new Bad('성별을 골라 주세요.');
      if (!REG.includes(b.region)) throw new Bad('사는 지역을 골라 주세요.');
      if (b.agree1 !== true || b.agree2 !== true) throw new Bad('필수 동의 두 가지를 확인해 주세요.');
      const [dup] = await q('select 1 from members where nickname=$1', [nick]);
      if (dup) throw new Bad('이미 쓰고 있는 닉네임입니다.');
      const extra = more(b);
      const token = crypto.randomBytes(32).toString('hex');
      let rows;
      try {
        rows = await q(`with i as (update invites set used_at=now() where code_hash=$1 and used_at is null and expires_at>now() returning id),
          m as (insert into members (invite_id,nickname,birth_year,sex,region,marry_when,vals,intro,days,times,time_etc,want_min,want_max,smoke,drink,kids,home_region,agreed_terms_at,agreed_records_at,last_seen_at)
            select id,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$13::int,$14::int,$15,$16,$17,$18,now(),now(),now() from i returning id)
          insert into sessions (token_hash,member_id,expires_at) select $12,id,now()+interval '60 days' from m returning member_id`,
          [sha(code), nick, birth, b.sex, b.region, WHEN.includes(b.when) ? b.when : null, pick(b.vals, VAL).slice(0, 3), intro || null,
            daysOf(b.days), timesOf(b.times), etc || null, sha(token), ...extra]);
      } catch (e) { if (e.code === '23505') throw new Bad('이미 쓰고 있는 닉네임입니다.'); throw e; }
      if (!rows.length) throw new Bad('초대 코드가 맞지 않거나 이미 쓴 코드입니다.');
      return { ok: true, _session: token };
    },
  };

  const need = {
    async photos(b, me) {
      const c = await matched(me, b.callId);
      return { nick: c.nick, stages: await stages(me, c) };
    },
    async photoSet(b, me) {
      const c = await matched(me, b.callId), n = b.stage === 2 ? 2 : 1, s = await stages(me, c);
      if (n === 2 && !s[0].open) throw new Bad('먼 발치 사진을 서로 본 뒤에 할 수 있습니다.');
      if (s[n - 1].old) await q('delete from photo_consents where call_id=$1 and stage=$2', [c.id, n]);
      await q(`insert into photo_consents (call_id,member_id,stage,status) values ($1,$2,$3,$4)
        on conflict (call_id,member_id,stage) do update set status=excluded.status, at=now()`, [c.id, me.id, n, b.ok === true ? 'yes' : 'no']);
      if (n === 1 && b.ok !== true) await q('delete from photo_consents where call_id=$1 and stage=2', [c.id]);
      return { nick: c.nick, stages: await stages(me, c) };
    },
    async photo(b, me) {
      const c = await matched(me, b.callId), n = b.stage === 2 ? 2 : 1, s = await stages(me, c);
      if (!s[n - 1].open) throw new Bad('지금은 볼 수 없는 사진입니다.', 403);
      return { svg: sample(c.sex, n, me.nickname) };
    },
    async noticeOk(b, me) { await q('update members set notice=null where id=$1', [me.id]); return { ok: true }; },
    async reports(b, me) {
      admin(me);
      const list = await q(`select p.id, p.reason, p.status, p.result, p.created_at, p.handled_at, a.nickname "from", t.nickname "to", t.status "toStatus", c.kind,
          (select count(distinct x.reporter)::int from reports x where x.target=p.target) people,
          (select count(*)::int from reports x where x.target=p.target and x.status='confirmed') confirmed
        from reports p join members a on a.id=p.reporter join members t on t.id=p.target left join calls c on c.id=p.call_id
        order by (p.status='open') desc, p.created_at desc limit 100`);
      const stopped = await q(`select id, nickname nick from members where status='suspended' order by nickname limit 200`);
      return { list, stopped };
    },
    async reportGet(b, me) {
      admin(me);
      const id = uuid(b.id);
      const [p] = await q(`select p.id, p.reason, p.status, p.result, p.note, p.created_at, p.handled_at, h.nickname handler, p.reporter, p.target, a.nickname "from", t.nickname "to", t.status "toStatus",
          t.birth_year, t.region, t.intro, c.id call_id, c.kind, c.created_at call_at, extract(epoch from coalesce(c.ended_at,c.ends_at)-c.connected_at)::int secs,
          (select count(distinct x.reporter)::int from reports x where x.target=p.target) people,
          (select count(*)::int from reports x where x.target=p.target and x.status='confirmed') confirmed
        from reports p join members a on a.id=p.reporter join members t on t.id=p.target left join members h on h.id=p.handled_by left join calls c on c.id=p.call_id where p.id=$1`, [id]);
      if (!p) throw new Bad('신고를 찾을 수 없습니다.', 404);
      const talk = p.call_id ? await q('select member_id, body, created_at from messages where call_id=$1 order by id limit 500', [p.call_id]) : [];
      if (talk.length) await q(`insert into admin_log (admin_id,action,report_id) values ($1,'대화 열람',$2)`, [me.id, id]);
      const { reporter, target, birth_year, call_id, ...out } = p;
      return { ...out, self: target === me.id, age: age(birth_year), talk: talk.map(x => ({ by: x.member_id === target ? 'to' : 'from', body: x.body, at: x.created_at })) };
    },
    async reportDone(b, me) {
      admin(me);
      const id = uuid(b.id), res = b.result, note = str(b.note, 200) || null;
      if (!['dismiss', 'warn', 'suspend'].includes(res)) throw new Bad('처리 방법을 골라 주세요.');
      const [o] = await q('select target from reports where id=$1', [id]);
      if (!o) throw new Bad('신고를 찾을 수 없습니다.', 404);
      if (o.target === me.id) throw new Bad('나에 대한 신고는 내가 처리할 수 없습니다. 다른 관리자가 처리해야 합니다.');
      const [p] = await q(`update reports set status=$2, result=$3, note=$4, handled_by=$5, handled_at=now() where id=$1 and status='open' returning reporter, target`,
        [id, res === 'dismiss' ? 'dismissed' : 'confirmed', res, note, me.id]);
      if (!p) throw new Bad('이미 처리된 신고입니다.');
      if (res === 'suspend') await stop(p.target);
      if (res === 'warn') await q('update members set notice=$2 where id=$1', [p.target, '회사에서 경고를 드립니다. 다른 회원이 불편을 느낀 대화가 확인되었습니다. 같은 일이 다시 생기면 이용이 멈춥니다.']);
      if (res === 'dismiss' && b.unblock === true) await q('delete from blocks where member_id=$1 and blocked_id=$2', [p.reporter, p.target]);
      await q('insert into admin_log (admin_id,action,report_id,member_id) values ($1,$2,$3,$4)', [me.id, { dismiss: '문제 없음', warn: '경고', suspend: '이용 멈춤' }[res], id, p.target]);
      return need.reports(b, me);
    },
    async memberOn(b, me) {
      admin(me);
      const [m] = await q(`update members set status='active' where id=$1 and status='suspended' returning id`, [uuid(b.id)]);
      if (m) await q(`insert into admin_log (admin_id,action,member_id) values ($1,'이용 풀기',$2)`, [me.id, m.id]);
      return b.from === 'members' ? need.members(b, me) : need.reports(b, me);
    },
    async sales(b, me) {
      admin(me);
      return { today: dateOf(Date.now()), tickets: await ticketList(), sales: await q(`select * from sales order by active desc, on_date nulls last, start_min, id limit 100`) };
    },
    async saleAdd(b, me) {
      admin(me);
      const id = b.id == null ? null : Number(b.id);
      if (id !== null && !Number.isInteger(id)) throw new Bad('잘못된 요청입니다.');
      const name = str(b.name, 20), all = daysOf(b.days), W = DAY.slice(0, 5), E = DAY.slice(5);
      let days = all[0] === '모두 가능' ? DAY : all[0] === '평일' ? W : all[0] === '주말' ? E : all, date = null;
      const a = Number(b.start), z = Number(b.end), p = Number(b.price), mp = Number(b.memberPrice);
      if (!name) throw new Bad('행사 이름을 적어 주세요.');
      if (b.date != null) {
        date = str(b.date, 10);
        const t = /^\d{4}-\d{2}-\d{2}$/.test(date) ? startOf(date) : NaN;
        if (!(t > 0) || dateOf(t) !== date) throw new Bad('행사 날짜를 골라 주세요.');
        if (t + z * 60e3 <= Date.now()) throw new Bad('이미 지난 시간입니다. 날짜와 시간을 확인해 주세요.');
        if (t > Date.now() + 366 * 86400e3) throw new Bad('1년 안의 날짜를 골라 주세요.');
        days = [DAYS[new Date(t + 9 * 3600e3).getUTCDay()]];
      }
      if (!days.length) throw new Bad('요일을 골라 주세요.');
      if (![a, z].every(x => Number.isInteger(x) && x % 30 === 0) || a < 0 || z > 1440 || z <= a) throw new Bad('끝나는 시각을 시작 시각보다 늦게 골라 주세요.');
      if (![p, mp].every(x => Number.isInteger(x) && x >= 100 && x <= 100000 && x % 100 === 0)) throw new Bad('가격은 100원 단위로 100원부터 100,000원까지 적어 주세요.');
      if (mp > p) throw new Bad('확인 회원 가격이 일반 가격보다 비쌉니다.');
      const [old] = id === null ? [] : await q('select * from sales where id=$1', [id]);
      if (id !== null && !old) throw new Bad('행사를 찾을 수 없습니다.', 404);
      if ((!old || old.active) && (await overlap(days, date, a, z, id)).length) throw new Bad('같은 시간에 켜진 행사가 있습니다. 먼저 끄거나 시간을 바꿔 주세요.');
      const [x] = old
        ? await q('update sales set name=$1, days=$2, start_min=$3, end_min=$4, price=$5, member_price=$6, on_date=$7 where id=$8 returning *', [name, days, a, z, p, mp, date, id])
        : await q('insert into sales (name,days,start_min,end_min,price,member_price,on_date) values ($1,$2,$3,$4,$5,$6,$7) returning *', [name, days, a, z, p, mp, date]);
      if (!old || saleText(old) !== saleText(x)) await log(me, old ? '행사 고침' : '행사 만듦', (old ? saleText(old) + ' → ' : '') + saleText(x));
      return need.sales(b, me);
    },
    async saleSet(b, me) {
      admin(me);
      const id = Number(b.id), on = b.on === true;
      if (!Number.isInteger(id)) throw new Bad('잘못된 요청입니다.');
      const [x] = await q('select * from sales where id=$1', [id]);
      if (!x) throw new Bad('행사를 찾을 수 없습니다.', 404);
      if (on && x.on_date && startOf(x.on_date) + x.end_min * 60e3 <= Date.now()) throw new Bad('이미 지난 행사입니다. 고치기에서 날짜를 바꿔 주세요.');
      if (on && (await overlap(x.days, x.on_date, x.start_min, x.end_min, id)).length) throw new Bad('같은 시간에 켜진 행사가 있습니다.');
      const [y] = await q('update sales set active=$2 where id=$1 and active<>$2 returning id', [id, on]);
      if (y) await log(me, on ? '행사 켬' : '행사 끔', saleText(x));
      return need.sales(b, me);
    },
    async priceSet(b, me) {
      admin(me);
      const old = await ticketList(), v = {}, diff = [];
      for (const t of old) {
        const x = (b.prices || {})[t.id];
        if (!Array.isArray(x) || x.length !== 2) throw new Bad('가격을 모두 적어 주세요.');
        const [p, m] = x;
        if (![p, m].every(n => n === null || (Number.isInteger(n) && n >= 100 && n <= 1000000 && n % 100 === 0)) || m === null) throw new Bad(`${t.name} 가격은 100원 단위로 100원부터 1,000,000원까지 적어 주세요.`);
        if (p !== null && m > p) throw new Bad(`${t.name}의 확인 회원 가격이 일반 가격보다 비쌉니다.`);
        v[t.id] = [p, m];
        if (p !== t.price[0]) diff.push(`${t.name} 일반 ${won(t.price[0])} → ${won(p)}`);
        if (m !== t.price[1]) diff.push(`${t.name} 확인 회원 ${won(t.price[1])} → ${won(m)}`);
      }
      if (diff.length) {
        await q(`insert into settings (key,value) values ('tickets',$1::jsonb) on conflict (key) do update set value=excluded.value`, [JSON.stringify(v)]);
        await log(me, '이용권 가격 바꿈', diff.join(', '));
      }
      return { ...(await need.sales(b, me)), changed: diff.length };
    },
    async manage(b, me) {
      admin(me);
      const [n] = await q(`select (select count(*)::int from members where status='active') members,
        (select count(*)::int from members m where m.status='active' and ${ONLINE}) online,
        (select count(*)::int from members where status='suspended') stopped,
        (select count(*)::int from reports where status='open') reports,
        (select count(*)::int from invites where used_at is null and expires_at>now()) invites`);
      const days = await q(`select to_char(d,'YYYY-MM-DD') "day",
          (select count(*)::int from members m where (m.created_at at time zone 'Asia/Seoul')::date=d::date) joined,
          (select count(*)::int from call_requests r where (r.created_at at time zone 'Asia/Seoul')::date=d::date) asks,
          (select count(*)::int from calls c where c.connected_at is not null and (c.connected_at at time zone 'Asia/Seoul')::date=d::date) talks
        from generate_series((now() at time zone 'Asia/Seoul')::date - 6, (now() at time zone 'Asia/Seoul')::date, interval '1 day') d order by d desc`);
      return { n, days, sale: saleState(await q('select * from sales where active')) };
    },
    async members(b, me) {
      admin(me);
      const list = await q(`select m.id, m.nickname, m.sex, m.birth_year, m.region, m.status, m.is_admin, m.created_at, m.last_seen_at, coalesce(${ONLINE}, false) online, ${CHECKS},
          (select count(distinct p.reporter)::int from reports p where p.target=m.id) reported, (select count(*)::int from reports p where p.target=m.id and p.status='confirmed') confirmed
        from members m where m.status<>'left' order by (m.status='suspended') desc, m.created_at desc limit 500`);
      return { list: list.map(m => ({ ...card(m), sex: m.sex, status: m.status, admin: m.is_admin, self: m.id === me.id, joined: m.created_at, seen: m.last_seen_at, online: m.online, reported: m.reported, confirmed: m.confirmed })) };
    },
    // 서류를 받기 전이므로 시험용 표시만 켜고 끈다. 실제 확인 표시는 이 화면에서 만들거나 지울 수 없다.
    async checkSet(b, me) {
      admin(me);
      const id = uuid(b.id), kind = b.kind, on = b.on === true;
      if (!['본인', '미혼', '직장', '학력', '소득'].includes(kind)) throw new Bad('확인 항목을 골라 주세요.');
      const [m] = await q(`select id from members where id=$1 and status<>'left'`, [id]);
      if (!m) throw new Bad('회원을 찾을 수 없습니다.', 404);
      const done = on ? await q(`insert into verifications (member_id,kind,status) values ($1,$2,'test') on conflict do nothing returning kind`, [id, kind])
        : await q(`delete from verifications where member_id=$1 and kind=$2 and status='test' returning kind`, [id, kind]);
      if (done.length) await log(me, on ? '시험용 확인 표시 켬' : '시험용 확인 표시 끔', kind, id);
      return need.members(b, me);
    },
    async memberStop(b, me) {
      admin(me);
      const id = uuid(b.id), why = str(b.why, 200);
      if (!why) throw new Bad('멈추는 까닭을 적어 주세요.');
      if (id === me.id) throw new Bad('내 계정은 멈출 수 없습니다.');
      const [m] = await q(`select id from members where id=$1 and status='active'`, [id]);
      if (!m) throw new Bad('이미 멈추었거나 탈퇴한 회원입니다.');
      await stop(id);
      await log(me, '이용 멈춤', why, id);
      return need.members(b, me);
    },
    async invites(b, me) {
      admin(me);
      return { list: await q(`select i.id, i.note, i.expires_at, i.used_at, i.created_at, m.nickname nick from invites i left join members m on m.invite_id=i.id order by i.id desc limit 200`) };
    },
    async inviteAdd(b, me) {
      admin(me);
      const n = Number(b.count), note = str(b.note, 30);
      if (!Number.isInteger(n) || n < 1 || n > 10) throw new Bad('한 번에 1개부터 10개까지 만들 수 있습니다.');
      if (contact(note)) throw new Bad('메모에 전화번호나 메신저 아이디는 적지 말아 주세요.');
      const [o] = await q(`select count(*)::int n from invites where used_at is null and expires_at>now()`);
      if (o.n + n > 50) throw new Bad('안 쓴 초대 코드는 50개까지 둘 수 있습니다. 쓰지 않을 코드를 먼저 정리해 주세요.');
      // 헷갈리는 글자(0, O, 1, I, L)는 뺀다
      const AB = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789', codes = Array.from({ length: n }, () => Array.from({ length: 8 }, () => AB[crypto.randomInt(AB.length)]).join(''));
      await q(`insert into invites (code_hash,note,expires_at) select x,$2,now()+interval '30 days' from unnest($1::text[]) x`, [codes.map(sha), note || null]);
      await log(me, '초대 코드 만듦', `${n}개${note ? ', ' + note : ''}`);
      return { ...(await need.invites(b, me)), codes: codes.map(c => c.slice(0, 4) + '-' + c.slice(4)) };
    },
    async inviteOff(b, me) {
      admin(me);
      const id = Number(b.id);
      if (!Number.isInteger(id)) throw new Bad('잘못된 요청입니다.');
      const [x] = await q(`update invites set expires_at=now() where id=$1 and used_at is null and expires_at>now() returning note`, [id]);
      if (x) await log(me, '초대 코드 막음', `${id}번${x.note ? ', ' + x.note : ''}`);
      return need.invites(b, me);
    },
    async adminLog(b, me) {
      admin(me);
      return { list: await q(`select l.id, l.action, l.detail, l.at, a.nickname "by", coalesce(m.nickname, t.nickname) who from admin_log l join members a on a.id=l.admin_id left join members m on m.id=l.member_id left join reports p on p.id=l.report_id left join members t on t.id=p.target order by l.id desc limit 200`) };
    },
    async state(b, me) {
      // 즉시응답인데 신청을 놓치면 대기로 내린다
      const [late] = me.mode !== 'fast' ? [] : await q(`update members m set mode='wait', mode_at=now() where m.id=$1 and m.mode='fast' and exists (
        select 1 from call_requests r where r.to_member=m.id and r.created_at>m.mode_at and r.answered_at is null and r.status in ('pending','expired') and r.expires_at<=now()) returning 1`, [me.id]);
      if (late) me.mode = 'wait';
      const l = await live(me);
      const inbox = await q(`select r.id req, r.message, r.kind, m.*, ${CHECKS} from call_requests r join members m on m.id=r.from_member
        where r.to_member=$1 and r.status='pending' and r.expires_at>now() and m.status='active' and ${NOBLOCK('$1', 'm.id')}
        order by r.created_at limit ${MAX_IN}`, [me.id]);
      const outs = await q(`select r.id, r.to_member "to", m.nickname nick, case when r.status='pending' and r.expires_at<=now() then 'expired' else r.status end status
        from call_requests r join members m on m.id=r.to_member where r.from_member=$1 and r.created_at > now() - interval '30 minutes' order by r.created_at desc limit 10`, [me.id]);
      await remind();
      const books = (await q(`select b.id book, b.kind "bkind", b.message, b.at, b.status bstatus, b.from_member=$1 mine, ${BOOK_OPEN} open, m.*, ${CHECKS} from bookings b
        join members m on m.id = case when b.from_member=$1 then b.to_member else b.from_member end
        where (b.from_member=$1 or b.to_member=$1) and ((b.status='pending' and b.at>now()) or (b.status='accepted' and b.at>now()-interval '20 minutes' and b.request_id is null)) and m.status='active' and ${NOBLOCK('$1', 'm.id')}
        order by b.at limit 20`, [me.id])).map(x => ({ ...card(x), book: x.book, kind: x.bkind, message: x.message, at: x.at, status: x.bstatus, mine: x.mine, open: x.open }));
      const talks = await q(`select distinct on (m.id) c.id "callId", m.nickname nick, m.sex,
          exists (select 1 from photo_consents p where p.call_id=c.id and p.member_id=m.id and p.status='yes' and p.at>now()-interval '24 hours'
            and not exists (select 1 from photo_consents y where y.call_id=c.id and y.member_id=$1 and y.stage=p.stage)) asked
        from reviews a join reviews b on b.call_id=a.call_id and b.member_id<>a.member_id and b.choice<>'stop'
        join calls c on c.id=a.call_id join members m on m.id=b.member_id
        where a.member_id=$1 and a.choice<>'stop' and m.status='active' and c.created_at>now()-interval '30 days' and ${NOBLOCK('$1', 'm.id')}
        order by m.id, c.created_at desc limit 20`, [me.id]);
      // 끝난 뒤에도 신고할 수 있게 일주일 동안의 대화를 보여 준다
      const past = await q(`select c.id "callId", c.kind, c.connected_at at, m.nickname nick from calls c join call_requests r on r.id=c.request_id
        join members m on m.id = case when r.from_member=$1 then r.to_member else r.from_member end
        where (r.from_member=$1 or r.to_member=$1) and c.connected_at > now() - interval '7 days' and (c.ended_at is not null or c.ends_at<=now()) and m.status<>'left'
          and not exists (select 1 from reports p where p.call_id=c.id and p.reporter=$1)
        order by c.connected_at desc limit 20`, [me.id]);
      const [mc] = await q(`select ${CHECKS} from members m where m.id=$1`, [me.id]);
      return {
        me: { ...card({ ...me, checks: mc.checks }), wantMin: me.want_min, wantMax: me.want_max, mode: me.mode, late: !!late, admin: me.is_admin, notice: me.notice, todo: me.is_admin ? (await q(`select count(*)::int n from reports where status='open'`))[0].n : 0, chatOk: !!me.agreed_chat_at, waitUntil: me.wait_until && new Date(me.wait_until) > new Date() ? me.wait_until : null }, outs, talks, past, books,
        inbox: inbox.map(x => ({ ...card(x), req: x.req, message: x.message, kind: x.kind })),
        live: l ? { id: l.id, nick: l.nickname, sex: l.sex, mine: l.from_member === me.id, entered: !!l.entered_at, pass: passOf(l.id), endsAt: l.ends_at, kind: l.kind } : null,
      };
    },
    async list(b, me) {
      const [lo, hi] = range(b.ageMin, b.ageMax);
      const rows = await q(`select m.*, ${CHECKS}, coalesce(${ONLINE}, false) online, coalesce(m.wait_until > now(), false) waiting,
          exists (select 1 from call_requests r left join calls c on c.request_id=r.id where (r.from_member=m.id or r.to_member=m.id) and ${LIVE}) busy,
          (select count(*) from call_requests r where r.to_member=m.id and r.status='pending' and r.expires_at>now()) >= ${MAX_IN} full_in,
          coalesce(${YEAR} - $3::int between m.want_min and m.want_max, true) fit
        from members m where m.id<>$1 and m.sex<>$2 and m.status='active' and ${NOBLOCK('$1', 'm.id')}
          and ($4::int is null or ${YEAR} - m.birth_year between $4::int and $5::int)
        order by online desc, waiting desc, m.last_seen_at desc nulls last limit 200`, [me.id, me.sex, me.birth_year, lo, hi]);
      return { list: rows.map(m => ({ ...card(m), at: m.busy ? 'busy' : m.online ? (m.mode === 'rest' ? 'rest' : m.mode === 'fast' ? 'fast' : 'now') : m.waiting ? 'wait' : 'later', full: m.full_in, fit: m.fit })) };
    },
    async pushKey() { return { key: (await keys()).publicKey }; },
    async pushOn(b, me) {
      const s = b.sub || {}, k = s.keys || {};
      let host = '';
      try { const u = new URL(s.endpoint); if (u.protocol === 'https:' && !u.port && !u.username) host = u.hostname; } catch {}
      if (!PUSH_HOST.test(host) || String(s.endpoint).length > 1000 || ![k.p256dh, k.auth].every(x => typeof x === 'string' && /^[\w-]{10,200}=*$/.test(x))) throw new Bad('이 휴대폰에서는 알림을 켤 수 없습니다.');
      await q(`insert into push_subs (endpoint,member_id,p256dh,auth) values ($1,$2,$3,$4) on conflict (endpoint) do update set member_id=excluded.member_id, p256dh=excluded.p256dh, auth=excluded.auth`, [s.endpoint, me.id, k.p256dh, k.auth]);
      await q(`delete from push_subs where member_id=$1 and endpoint not in (select endpoint from push_subs where member_id=$1 order by created_at desc limit 5)`, [me.id]);
      return { ok: true };
    },
    async pushOff(b, me) { await q('delete from push_subs where member_id=$1 and endpoint=$2', [me.id, str(b.endpoint, 1000)]); return { ok: true }; },
    async book(b, me) {
      const to = uuid(b.to), message = str(b.message, 60), kind = b.kind === 'chat' ? 'chat' : 'call', at = new Date(typeof b.at === 'string' ? b.at : NaN), t = at.getTime();
      if (!message) throw new Bad('신청 글을 적어 주세요.');
      if (contact(message)) throw new Bad('신청 글에 연락처나 링크는 적을 수 없습니다.');
      if (kind === 'chat' && !me.agreed_chat_at) throw new Bad('채팅 저장에 먼저 동의해 주세요.');
      if (!(t > Date.now() + 15 * 60e3) || t > Date.now() + 8 * 86400e3 || t % (30 * 60e3)) throw new Bad('지금부터 15분 뒤, 일주일 안의 시간을 골라 주세요.');
      const [x] = await q(`select coalesce(${YEAR} - $4::int between m.want_min and m.want_max, true) fit from members m where m.id=$1 and m.sex<>$3 and m.status='active' and ${NOBLOCK('$2', 'm.id')}`, [to, me.id, me.sex, me.birth_year]);
      if (!x) throw new Bad('지금은 신청할 수 없는 분입니다.');
      if (!x.fit) throw new Bad('이야기하고 싶은 나이가 다른 분입니다.');
      const [n] = await q(`select count(*) filter (where from_member=$1)::int o, count(*) filter (where to_member=$2)::int i from bookings where status='pending' and at>now() and (from_member=$1 or to_member=$2)`, [me.id, to]);
      if (n.o >= 3) throw new Bad('답을 기다리는 예약은 3개까지입니다.');
      if (n.i >= 10) throw new Bad('예약이 많이 몰린 분입니다. 조금 뒤에 신청해 주세요.');
      const [no] = await q(`select 1 from bookings where from_member=$1 and to_member=$2 and status='declined' and created_at > now() - interval '${REST}'`, [me.id, to]);
      if (no) throw new Bad('방금 어렵다고 답한 분입니다. 다른 분께 신청해 주세요.');
      if (await clash(me.id, at)) throw new Bad('그 시간에 다른 약속이 있습니다.');
      await q(`update bookings set status='cancelled' where from_member=$1 and to_member=$2 and status='pending' and at<=now()`, [me.id, to]);
      const [y] = await q(`insert into bookings (from_member,to_member,kind,message,at) values ($1,$2,$3,$4,$5) on conflict do nothing returning id`, [me.id, to, kind, message, at.toISOString()]);
      if (!y) throw new Bad('이미 예약을 신청한 분입니다.');
      await notify([to], '시간을 정한 예약 신청이 왔습니다.', 'book');
      return { ok: true };
    },
    async bookAnswer(b, me) {
      const id = uuid(b.id), yes = b.accept === true;
      const [x] = await q(`select * from bookings where id=$1 and to_member=$2 and status='pending' and at>now()`, [id, me.id]);
      if (!x) throw new Bad('예약이 취소되었거나 시간이 지났습니다.');
      if (yes) {
        if (x.kind === 'chat' && !me.agreed_chat_at) throw new Bad('채팅 저장에 먼저 동의해 주세요.');
        if (await clash(me.id, x.at)) throw new Bad('그 시간에 다른 약속이 있습니다.');
        if (await clash(x.from_member, x.at)) throw new Bad('신청한 분이 그 시간에 다른 약속을 잡았습니다.');
      }
      const [y] = await q(`update bookings set status=$2 where id=$1 and status='pending' returning id`, [id, yes ? 'accepted' : 'declined']);
      if (!y) throw new Bad('예약이 취소되었거나 시간이 지났습니다.');
      await notify([x.from_member], yes ? '예약이 잡혔습니다. 시간을 확인해 주세요.' : '예약 신청에 답이 왔습니다.', 'book');
      return { ok: true };
    },
    async bookCancel(b, me) {
      const [x] = await q(`update bookings set status='cancelled' where id=$1 and (from_member=$2 or to_member=$2) and (status='accepted' or (status='pending' and from_member=$2)) and request_id is null returning from_member, to_member, status`, [uuid(b.id), me.id]);
      if (x) await notify([x.from_member === me.id ? x.to_member : x.from_member], '예약이 취소되었습니다.', 'book');
      return { ok: true };
    },
    async bookGo(b, me) {
      const id = uuid(b.id);
      const [x] = await q(`select b.* from bookings b where b.id=$1 and (b.from_member=$2 or b.to_member=$2) and b.status='accepted' and ${BOOK_OPEN} and ${NOBLOCK('b.from_member', 'b.to_member')}`, [id, me.id]);
      if (!x) throw new Bad('약속한 시간 10분 전부터 20분 뒤까지 들어갈 수 있습니다.');
      const other = x.from_member === me.id ? x.to_member : x.from_member, l = await live(me);
      if (l && (l.from_member === other || l.to_member === other)) return { ok: true };
      if (l) throw new Bad('지금 하고 있는 이야기를 먼저 마쳐 주세요.');
      if (x.request_id) throw new Bad('이미 쓴 약속입니다. 목록에서 다시 신청해 주세요.');
      const [o] = await q(`select m.status, exists (select 1 from call_requests r left join calls c on c.request_id=r.id where (r.from_member=m.id or r.to_member=m.id) and ${LIVE}) busy from members m where m.id=$1`, [other]);
      if (!o || o.status !== 'active') throw new Bad('상대가 이용을 그만두었습니다.');
      if (o.busy) throw new Bad('상대가 아직 다른 분과 이야기하고 있습니다. 잠시 뒤에 다시 눌러 주세요.');
      await q(`with n as (insert into call_requests (from_member,to_member,status,message,kind,expires_at,answered_at,entered_at) select b.from_member,b.to_member,'accepted',b.message,b.kind,now(),now(),now() from bookings b where b.id=$1 and b.request_id is null returning id)
        update bookings set request_id=(select id from n) where id=$1 and request_id is null and exists (select 1 from n)`, [id]);
      await notify([other], '약속한 분이 들어왔습니다. 시작하기를 눌러 주세요.', 'live');
      return { ok: true };
    },
    async leave(b, me) {
      if (b.sure !== true) throw new Bad('탈퇴를 한 번 더 확인해 주세요.');
      if (me.is_admin && (await adminIds()).length < 2) throw new Bad('마지막 관리자는 탈퇴할 수 없습니다.');
      await stop(me.id);
      await q(`update members set status='left', is_admin=false, nickname='탈퇴'||substr(md5(id::text||random()::text),1,6), birth_year=birth_year/10*10, region='그 밖의 지역', marry_when=null, vals='{}', intro=null, days='{}', times='{}', time_etc=null,
        want_min=null, want_max=null, smoke=null, drink=null, kids=null, home_region=null, notice=null where id=$1`, [me.id]);
      for (const t of ['push_subs', 'verifications', 'photo_consents', 'sessions']) await q(`delete from ${t} where member_id=$1`, [me.id]);
      return { ok: true };
    },
    async mode(b, me) {
      if (!['fast', 'wait', 'rest'].includes(b.mode)) throw new Bad('잘못된 요청입니다.');
      const min = b.mode === 'wait' && [30, 60, 120].includes(b.min) ? b.min : 0;
      await q(`update members set mode=$3, mode_at=now(), wait_until=case when $2::int>0 then now()+make_interval(mins=>$2::int) end where id=$1`, [me.id, min, b.mode]);
      return { ok: true };
    },
    async request(b, me) {
      const to = uuid(b.to), message = str(b.message, 60), kind = b.kind === 'chat' ? 'chat' : 'call';
      if (kind === 'chat' && !me.agreed_chat_at) throw new Bad('채팅 저장에 먼저 동의해 주세요.');
      if (!message) throw new Bad('신청 글을 적어 주세요.');
      if (contact(message)) throw new Bad('신청 글에 연락처나 링크는 적을 수 없습니다.');
      if (await live(me)) throw new Bad('이미 연결된 분이 있습니다.');
      const [t] = await q(`select m.mode, coalesce(${ONLINE}, false) online, coalesce(${YEAR} - $4::int between m.want_min and m.want_max, true) fit from members m where m.id=$1 and m.sex<>$3 and m.status='active'
        and (${ONLINE} or m.wait_until>now()) and ${NOBLOCK('$2', 'm.id')}`, [to, me.id, me.sex, me.birth_year]);
      if (!t) throw new Bad('상대가 방금 나갔습니다. 다른 분을 골라 주세요.');
      if (t.mode === 'rest') throw new Bad('지금 휴식 중인 분입니다.');
      if (!t.fit) throw new Bad('이야기하고 싶은 나이가 다른 분입니다.');
      const [busy] = await q(`select 1 from call_requests r left join calls c on c.request_id=r.id where (r.from_member=$1 or r.to_member=$1) and ${LIVE}`, [to]);
      if (busy) throw new Bad('상대가 다른 분과 이야기하고 있습니다. 조금 뒤에 신청해 주세요.');
      await q(`update call_requests set status='expired' where from_member=$1 and status='pending' and expires_at<=now()`, [me.id]);
      const [n] = await q(`select count(*) filter (where from_member=$1 and status='pending')::int out_n,
          count(*) filter (where from_member=$1 and created_at > now() - interval '1 day')::int day_n,
          count(*) filter (where to_member=$2 and status='pending' and expires_at>now())::int in_n,
          count(*) filter (where from_member=$1 and to_member=$2 and status='declined' and answered_at > now() - interval '${REST}')::int no_n
        from call_requests where from_member=$1 or to_member=$2`, [me.id, to]);
      if (n.no_n) throw new Bad('방금 어렵다고 답한 분입니다. 다른 분께 신청해 주세요.');
      if (n.out_n >= MAX_OUT) throw new Bad(`답을 기다리는 신청은 ${MAX_OUT}명까지입니다.`);
      if (n.day_n >= DAY_MAX) throw new Bad('오늘 보낼 수 있는 신청을 모두 보냈습니다.');
      if (n.in_n >= MAX_IN) throw new Bad('신청이 많이 몰린 분입니다. 조금 뒤에 신청해 주세요.');
      const [x] = await q(`insert into call_requests (from_member,to_member,message,expires_at,kind) values ($1,$2,$3,now()+make_interval(mins=>$4::int),$5)
        on conflict do nothing returning id`, [me.id, to, message, t.online ? (t.mode === 'fast' ? 1 : 3) : 10, kind]);
      if (!x) throw new Bad('이미 신청했습니다. 답을 기다려 주세요.');
      await notify([to], '새 신청이 왔습니다. 지금 확인해 보세요.', 'ask');
      return { id: x.id };
    },
    // 신청한 사람이 받은 게이트번호를 넣는다. 다섯 번 틀리면 번호가 사라진다.
    async enter(b, me) {
      const id = uuid(b.id), pass = str(b.pass, 8).replace(/\D/g, '');
      if (pass.length !== 4) throw new Bad('게이트번호 네 자리를 넣어 주세요.');
      const [x] = await q(`update call_requests r set pass_tries=pass_tries+1 where id=$1 and from_member=$2 and status='accepted' and entered_at is null
        and pass_tries<${MAX_TRY} and answered_at > now() - interval '10 minutes' returning pass_tries`, [id, me.id]);
      if (!x) {
        const [ok] = await q(`select 1 from call_requests where id=$1 and from_member=$2 and status='accepted' and entered_at is not null`, [id, me.id]);
        if (ok) return { ok: true };
        throw new Bad('번호를 쓸 수 있는 시간이 지났습니다. 다시 신청해 주세요.');
      }
      if (!crypto.timingSafeEqual(Buffer.from(pass), Buffer.from(passOf(id)))) {
        if (x.pass_tries >= MAX_TRY) {
          await q(`update call_requests set status='cancelled' where id=$1 and entered_at is null`, [id]);
          throw new Bad('다섯 번 틀려 번호가 사라졌습니다. 다시 신청해 주세요.');
        }
        throw new Bad(`번호가 다릅니다. ${MAX_TRY - x.pass_tries}번 더 넣을 수 있습니다.`);
      }
      await q(`update call_requests set entered_at=now() where id=$1 and status='accepted'`, [id]);
      await q(`update call_requests set status='cancelled' where from_member=$1 and status='pending'`, [me.id]);
      const [o] = await q('select to_member from call_requests where id=$1', [id]);
      await notify([o.to_member], '상대가 들어왔습니다. 시작하기를 눌러 주세요.', 'live');
      return { ok: true };
    },
    // 연결된 것을 그만둔다. 통화 전이면 번호 취소, 통화가 있으면 끝내기.
    async drop(b, me) {
      const id = uuid(b.id);
      const [c] = await q(`update calls c set ended_at=now(), end_reason='hangup' from call_requests r where r.id=$1 and c.request_id=r.id
        and (r.from_member=$2 or r.to_member=$2) and c.ended_at is null returning c.id, c.connected_at`, [id, me.id]);
      if (c) return { callId: c.id, connected: !!c.connected_at };
      await q(`update call_requests r set status='cancelled' where id=$1 and (from_member=$2 or to_member=$2) and status='accepted'
        and not exists (select 1 from calls c where c.request_id=r.id)`, [id, me.id]);
      return { connected: false };
    },
    async block(b, me) {
      const [x] = await q(`update call_requests set status='declined', answered_at=now() where id=$1 and to_member=$2 and status='pending' returning from_member`, [uuid(b.id), me.id]);
      if (!x) throw new Bad('신청이 취소되었거나 시간이 지났습니다.');
      await q('insert into blocks (member_id,blocked_id) values ($1,$2) on conflict do nothing', [me.id, x.from_member]);
      return { ok: true };
    },
    async edit(b, me) {
      const intro = str(b.intro, 60), etc = str(b.timeEtc, 30);
      if (contact(intro) || contact(etc)) throw new Bad('전화번호나 메신저 아이디는 적을 수 없습니다.');
      if (!REG.includes(b.region)) throw new Bad('사는 지역을 골라 주세요.');
      await q(`update members set region=$2, marry_when=$3, vals=$4, intro=$5, days=$6, times=$7, time_etc=$8, want_min=$9::int, want_max=$10::int, smoke=$11, drink=$12, kids=$13, home_region=$14 where id=$1`,
        [me.id, b.region, WHEN.includes(b.when) ? b.when : null, pick(b.vals, VAL).slice(0, 3), intro || null,
          daysOf(b.days), timesOf(b.times), etc || null, ...more(b)]);
      return { ok: true };
    },
    async cancel(b, me) {
      await q(`update call_requests set status='cancelled' where id=$1 and from_member=$2 and status='pending'`, [uuid(b.id), me.id]);
      return { ok: true };
    },
    async respond(b, me) {
      const id = uuid(b.id), yes = b.accept === true;
      if (yes) {
        const [k] = await q('select kind from call_requests where id=$1 and to_member=$2', [id, me.id]);
        if (k && k.kind === 'chat' && !me.agreed_chat_at) throw new Bad('채팅 저장에 먼저 동의해 주세요.');
        if (await live(me)) throw new Bad('게이트번호는 한 번에 한 분께만 줄 수 있습니다.');
        const [busy] = await q(`select 1 from call_requests p join call_requests r on (r.from_member=p.from_member or r.to_member=p.from_member)
          left join calls c on c.request_id=r.id where p.id=$1 and p.to_member=$2 and ${LIVE}`, [id, me.id]);
        if (busy) throw new Bad('신청한 분이 지금 다른 분과 연결되어 있습니다.');
      }
      const [r] = await q(`update call_requests set status=$3, answered_at=now()
        where id=$1 and to_member=$2 and status='pending' and expires_at>now() returning id, from_member`, [id, me.id, yes ? 'accepted' : 'declined']);
      if (!r) throw new Bad('신청이 취소되었거나 시간이 지났습니다.');
      if (yes) await notify([r.from_member], '게이트번호가 도착했습니다. 10분 안에 들어와 주세요.', 'live');
      return { ok: true };
    },
    async start(b, me) {
      const id = uuid(b.id);
      const [r] = await q(`select r.*, c.id call_id from call_requests r left join calls c on c.request_id=r.id
        where r.id=$1 and (r.from_member=$2 or r.to_member=$2) and ${LIVE}`, [id, me.id]);
      if (!r) throw new Bad('통화가 끝났거나 시간이 지났습니다. 다시 신청해 주세요.');
      if (!r.entered_at) throw new Bad('신청한 분이 아직 번호를 넣지 않았습니다.');
      await q(`insert into calls (request_id,channel,kind) values ($1,$2,$3) on conflict (request_id) do nothing`, [id, 'dm-' + crypto.randomBytes(16).toString('hex'), r.kind]);
      const first = r.from_member === me.id;
      const [c] = await q(`update calls set ${first ? 'from_joined_at=coalesce(from_joined_at,now())' : 'to_joined_at=coalesce(to_joined_at,now())'}
        where request_id=$1 and ended_at is null returning *`, [id]);
      if (!c) throw new Bad('통화가 끝났습니다.');
      if (c.kind === 'chat') {
        await q(`update calls set connected_at=coalesce(connected_at,now()), ends_at=coalesce(ends_at,now()+make_interval(secs=>$2))
          where id=$1 and from_joined_at is not null and to_joined_at is not null`, [c.id, CALL_SEC]);
        await q(`delete from messages x where x.created_at < now() - interval '90 days' and not exists (select 1 from reports p where p.call_id=x.call_id and p.status='open')`);
        return { callId: c.id, chat: true };
      }
      const uid = first ? 1 : 2;
      const left = c.ends_at ? Math.max(5, Math.ceil((new Date(c.ends_at) - Date.now()) / 1000)) : 600 + CALL_SEC;
      return { callId: c.id, appId, channel: c.channel, uid, token: buildToken(appId, cert, c.channel, uid, left + 10) };
    },
    async connected(b, me) {
      const c = await mine(me, b.callId);
      const [x] = await q(`update calls set connected_at=coalesce(connected_at,now()), ends_at=coalesce(ends_at,now()+make_interval(secs=>$2))
        where id=$1 and ended_at is null and from_joined_at is not null and to_joined_at is not null returning ends_at`, [c.id, CALL_SEC]);
      if (!x) throw new Bad('통화가 끝났습니다.');
      return { left: Math.max(0, Math.round((new Date(x.ends_at) - Date.now()) / 1000)) };
    },
    async chatOk(b, me) {
      await q('update members set agreed_chat_at=coalesce(agreed_chat_at,now()) where id=$1', [me.id]);
      return { ok: true };
    },
    async chat(b, me) {
      const c = await mine(me, b.callId), after = Number.isInteger(b.after) ? b.after : 0;
      const ended = !!c.ended_at || (!!c.ends_at && new Date(c.ends_at) <= new Date());
      if (c.kind !== 'chat') return { call: true, ended };
      const rows = ended ? [] : await q('select id::int id, member_id, body from messages where call_id=$1 and id>$2 order by id limit 200', [c.id, after]);
      return { ended, connected: !!c.connected_at, left: c.ends_at ? Math.max(0, Math.round((new Date(c.ends_at) - Date.now()) / 1000)) : null,
        ask: !c.switch_by ? null : c.switch_by === me.id ? 'mine' : 'theirs', list: rows.map(x => ({ id: x.id, me: x.member_id === me.id, body: x.body })) };
    },
    async say(b, me) {
      const c = await mine(me, b.callId), body = str(b.body, 300);
      if (!body) throw new Bad('내용을 적어 주세요.');
      if (c.kind !== 'chat' || c.ended_at || !c.ends_at || new Date(c.ends_at) <= new Date()) throw new Bad('지금은 보낼 수 없습니다.');
      const last = await q(`select body, created_at > now() - interval '10 seconds' fresh from messages where call_id=$1 and member_id=$2 and created_at > now() - interval '3 minutes' order by id desc limit 8`, [c.id, me.id]);
      if (last.filter(x => x.fresh).length >= 8) throw new Bad('너무 빨리 보내고 있습니다. 잠시만 기다려 주세요.');
      // 번호를 나누어 보내는 것도 막는다
      const bare = t => /\d/.test(t) && t.replace(/[\d\s.\-]/g, '').length <= 2;
      const digits = [...last.slice(0, 4).reverse().map(x => x.body), body].filter(bare).join('').replace(/\D/g, '');
      if (contact(body) || (bare(body) && /01[016789]\d{7,8}/.test(digits))) throw new Bad('연락처, 계좌번호, 링크는 보낼 수 없습니다.');
      await q('insert into messages (call_id,member_id,body) values ($1,$2,$3)', [c.id, me.id, body]);
      return need.chat(b, me);
    },
    // 채팅을 통화로 바꾸기: 한쪽이 청하고 다른 쪽이 승낙해야 바뀐다
    async toCall(b, me) {
      const c = await mine(me, b.callId);
      if (c.kind !== 'chat') return { call: true };
      if (c.ended_at || !c.ends_at || new Date(c.ends_at) <= new Date()) throw new Bad('채팅이 끝났습니다.');
      if (b.ok !== true) { await q(`update calls set switch_by=null where id=$1 and kind='chat'`, [c.id]); return { call: false }; }
      const [x] = await q(`update calls set kind='call', switch_by=null, ends_at=null, from_joined_at=null, to_joined_at=null, created_at=now()
        where id=$1 and kind='chat' and ended_at is null and switch_by is not null and switch_by<>$2 returning id`, [c.id, me.id]);
      if (x) return { call: true };
      await q(`update calls set switch_by=$2 where id=$1 and kind='chat' and switch_by is null`, [c.id, me.id]);
      return { call: false };
    },
    async check(b, me) {
      const c = await mine(me, b.callId);
      return { ended: !!c.ended_at || (!!c.ends_at && new Date(c.ends_at) <= new Date()), connected: !!c.connected_at };
    },
    async hang(b, me) {
      const c = await mine(me, b.callId);
      const why = ['hangup', 'timeup', 'lost'].includes(b.reason) ? b.reason : 'hangup';
      await q(`update calls set ended_at=now(), end_reason=$2 where id=$1 and ended_at is null`, [c.id, why]);
      return { connected: !!c.connected_at };
    },
    async review(b, me) {
      const c = await mine(me, b.callId);
      if (!c.connected_at) throw new Bad('연결되지 않은 통화입니다.');
      if (!['again', 'meet', 'stop'].includes(b.choice)) throw new Bad('세 가지 가운데 하나를 골라 주세요.');
      const ratings = {};
      for (let i = 0; i < 5; i++) { if (!LV.includes(b.ratings && b.ratings[i])) throw new Bad('상대방 평가 다섯 가지를 모두 골라 주세요.'); ratings[i] = b.ratings[i]; }
      const [fresh] = await q(`insert into reviews (call_id,member_id,choice,ratings,memo) values ($1,$2,$3,$4::jsonb,$5) on conflict do nothing returning call_id`,
        [c.id, me.id, b.choice, JSON.stringify(ratings), str(b.memo, 200) || null]);
      const out = await need.result(b, me);
      // 먼저 평가하고 떠난 상대에게 알린다
      if (fresh && out.mutual) await notify([c.other], '기다리던 소식이 있습니다. 들어와서 확인해 보세요.', 'match');
      return out;
    },
    async result(b, me) {
      const c = await mine(me, b.callId);
      const rows = await q('select member_id, choice from reviews where call_id=$1', [c.id]);
      const a = rows.find(x => x.member_id === me.id), o = rows.find(x => x.member_id !== me.id);
      if (!a || !o || a.choice === 'stop' || o.choice === 'stop') return { mutual: null };
      const [no] = await q(`select 1 from members m where m.id=$2 and (m.status<>'active' or not ${NOBLOCK('$1', '$2')})`, [me.id, c.other]);
      // 둘 다 만나고 싶을 때만 만남. 마음이 엇갈리면 부담이 적은 다시 이야기하기로 잇는다
      return { mutual: no ? null : a.choice === 'meet' && o.choice === 'meet' ? 'meet' : 'again' };
    },
    async report(b, me) {
      const c = await mine(me, b.callId);
      if (!WHY.includes(b.reason)) throw new Bad('이유를 골라 주세요.');
      const [dup] = await q('select 1 from reports where call_id=$1 and reporter=$2', [c.id, me.id]);
      if (dup) return { ok: true };
      await q('insert into reports (call_id,reporter,target,reason) values ($1,$2,$3,$4)', [c.id, me.id, c.other, b.reason]);
      await q('insert into blocks (member_id,blocked_id) values ($1,$2) on conflict do nothing', [me.id, c.other]);
      await q(`update calls set ended_at=now(), end_reason='report' where id=$1 and ended_at is null`, [c.id]);
      await notify((await adminIds()).filter(x => x !== me.id), '확인할 신고가 들어왔습니다.', 'report');
      return { ok: true };
    },
  };

  return async function run(body, token) {
    const a = body && typeof body.action === 'string' ? body.action : '';
    if (Object.hasOwn(open, a)) return open[a](body, token);
    if (!Object.hasOwn(need, a)) throw new Bad('잘못된 요청입니다.');
    const me = await who(token);
    if (!me) {
      const [x] = token ? await q(`select 1 from sessions s join members m on m.id=s.member_id where s.token_hash=$1 and s.expires_at>now() and m.status='suspended'`, [sha(token)]) : [];
      if (x) throw new Bad('회사에서 이용을 멈추었습니다. 잘못된 처리라고 생각하시면 회사에 문의해 주세요.', 403);
      throw new Bad('다시 들어와 주세요.', 401);
    }
    const out = await need[a](body, me);
    // 쓰는 동안에는 들어온 상태를 60일씩 늘린다 (하루에 한 번만)
    if (a !== 'leave' && new Date(me.s_exp) - Date.now() < 59 * 86400e3) {
      const [x] = await q(`update sessions set expires_at=now()+interval '60 days' where token_hash=$1 returning 1`, [sha(token)]);
      if (x) return { ...out, _session: token };
    }
    return out;
  };
}

module.exports = { make, Bad, COOKIE, sha };
