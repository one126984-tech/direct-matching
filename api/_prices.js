// 이용권 기본 가격: [일반, 확인 회원]. 확인 회원 = 본인과 미혼이 모두 확인된 회원. null = 판매하지 않음
// 관리 화면에서 바꾼 가격은 settings 표의 tickets에 있고, 그 값이 먼저 쓰인다.
const TICKETS = [
  { id: '2h', name: '2시간권', desc: '시작한 때부터 2시간', price: [7000, 5000] },
  { id: 'day', name: '하루권', desc: '시작한 때부터 24시간', price: [15000, 10000] },
  { id: 'month', name: '한 달권', desc: '30일 동안 매일', price: [null, 100000] },
];
const tickets = saved => TICKETS.map(t => ({ ...t, price: (saved && saved[t.id]) || t.price }));
const DAYS = ['일', '월', '화', '수', '목', '금', '토'];
const KST = 9 * 3600e3, DAY_MS = 86400e3;
const dateOf = t => new Date(t + KST).toISOString().slice(0, 10);
const startOf = date => Date.parse(date + 'T00:00:00+09:00');
// 번개세일: 지금 진행 중인 것과 다음에 열릴 것 (한국 시간 기준)
// 날짜를 정한 행사가 있는 날에는, 시간이 겹치는 요일 행사는 쉰다.
function saleState(rows, now = Date.now()) {
  const today = startOf(dateOf(now)), on = rows.filter(r => r.active), one = on.filter(r => r.on_date), all = [];
  const add = (r, t0) => all.push({ id: r.id, name: r.name, price: [r.price, r.member_price], from: t0 + r.start_min * 60e3, to: t0 + r.end_min * 60e3 });
  for (const r of one) add(r, startOf(r.on_date));
  for (let d = 0; d < 8; d++) {
    const t0 = today + d * DAY_MS, date = dateOf(t0), day = DAYS[new Date(t0 + KST).getUTCDay()];
    for (const r of on) if (!r.on_date && r.days.includes(day) && !one.some(x => x.on_date === date && x.start_min < r.end_min && x.end_min > r.start_min)) add(r, t0);
  }
  all.sort((a, b) => a.from - b.from || a.price[0] - b.price[0]);
  return { live: all.find(x => x.from <= now && now < x.to) || null, next: all.find(x => x.from > now) || null };
}
module.exports = { TICKETS, tickets, saleState, DAYS, dateOf, startOf };
