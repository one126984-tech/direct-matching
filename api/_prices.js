// 이용권 가격: [일반, 확인 회원]. 확인 회원 = 본인과 미혼이 모두 확인된 회원. null = 판매하지 않음
const TICKETS = [
  { id: '2h', name: '2시간권', desc: '시작한 때부터 2시간', price: [7000, 5000] },
  { id: 'day', name: '하루권', desc: '시작한 때부터 24시간', price: [15000, 10000] },
  { id: 'month', name: '한 달권', desc: '30일 동안 매일', price: [null, 100000] },
];
const DAYS = ['일', '월', '화', '수', '목', '금', '토'];
const KST = 9 * 3600e3, DAY_MS = 86400e3;
// 번개세일: 지금 진행 중인 것과 다음에 열릴 것 (한국 시간 기준)
function saleState(rows, now = Date.now()) {
  const midnight = Math.floor((now + KST) / DAY_MS) * DAY_MS - KST;
  const all = [];
  for (let d = 0; d < 8; d++) {
    const t0 = midnight + d * DAY_MS, day = DAYS[new Date(t0 + KST).getUTCDay()];
    for (const r of rows) if (r.active && r.days.includes(day)) all.push({ id: r.id, name: r.name, price: [r.price, r.member_price], from: t0 + r.start_min * 60e3, to: t0 + r.end_min * 60e3 });
  }
  all.sort((a, b) => a.from - b.from || a.price[0] - b.price[0]);
  return { live: all.find(x => x.from <= now && now < x.to) || null, next: all.find(x => x.from > now) || null };
}
module.exports = { TICKETS, saleState };
