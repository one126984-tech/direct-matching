// 휴대폰에 앱처럼 추가하기
(function(){
  var HOME='https://www.directmatching.kr/', ev=null;
  var app=matchMedia('(display-mode: standalone)').matches||navigator.standalone===true;
  addEventListener('beforeinstallprompt',function(e){e.preventDefault();ev=e});
  addEventListener('appinstalled',function(){ev=null;hide()});
  function hide(){document.querySelectorAll('[data-install-box]').forEach(function(b){b.style.display='none'})}
  if(app)hide();
  function guide(){
    var ua=navigator.userAgent;
    var ios=/iPhone|iPad|iPod/i.test(ua)||(/Macintosh/.test(ua)&&navigator.maxTouchPoints>1);
    var own=ios?'사파리':'인터넷이나 크롬';
    if(/KAKAOTALK|NAVER|Daangn|Karrot|towneers|Instagram|FBAN|FBAV|Line\//i.test(ua))
      return {sub:'지금 화면에서는 추가할 수 없습니다. '+own+(ios?'로':'으로')+' 다시 열어 주세요.',steps:['아래 단추로 주소를 복사합니다.','휴대폰의 '+own+' 앱을 엽니다.','주소창에 붙여넣고 들어가서 추가하기를 다시 누릅니다.'],copy:1,kakao:/KAKAOTALK/i.test(ua)};
    if(ios)return {sub:'아이폰은 직접 눌러 추가합니다.',steps:['공유 단추(네모에서 위로 나가는 화살표)를 누릅니다. 안 보이면 점 세 개를 먼저 누릅니다.','목록을 위로 밀어 아래쪽을 봅니다.','<b>홈 화면에 추가</b>를 누르고 <b>추가</b>를 누릅니다.']};
    if(/SamsungBrowser/i.test(ua))return {sub:'삼성 인터넷에서 추가하는 순서입니다.',steps:['화면 아래쪽 <b>줄 세 개(≡)</b>를 누릅니다.','<b>현재 페이지 추가</b>를 누릅니다.','<b>홈 화면</b>을 고르고 <b>추가</b>를 누릅니다.']};
    if(/Android/i.test(ua))return {sub:'크롬에서 추가하는 순서입니다.',steps:['오른쪽 위 <b>점 세 개</b>를 누릅니다.','<b>홈 화면에 추가</b> 또는 <b>설치 및 바로가기 만들기</b>를 누릅니다.','<b>설치</b>나 <b>추가</b>를 누릅니다.']};
    return {sub:'휴대폰에서 이용할 수 있습니다.',steps:['휴대폰의 인터넷 앱에서 <b>directmatching.kr</b>을 엽니다.','<b>앱처럼 추가하기</b>를 누릅니다.'],copy:1};
  }
  var B='display:flex;align-items:center;justify-content:center;width:100%;box-sizing:border-box;min-height:54px;margin-top:10px;border-radius:27px;font:inherit;font-weight:800;cursor:pointer;text-decoration:none;';
  function open(){
    if(ev){var e=ev;ev=null;e.prompt();return}
    var g=guide(),d=document.createElement('dialog');
    d.setAttribute('aria-labelledby','ins-t');
    d.style.cssText="border:0;border-radius:24px;padding:26px 24px;width:calc(100% - 32px);max-width:440px;box-sizing:border-box;background:#fff;color:#2B1A63;font:500 17px/1.6 'Gothic A1','Apple SD Gothic Neo','Malgun Gothic',sans-serif;word-break:keep-all";
    d.innerHTML='<div style="display:flex;align-items:center;gap:14px"><img src="/icon-192.png?v=2" alt="" width="56" height="56" style="border-radius:14px"><h2 id="ins-t" style="margin:0;font-size:23px;line-height:1.3;font-weight:900;letter-spacing:-.04em">휴대폰에 앱처럼 추가하기</h2></div>'+
      '<p style="margin:16px 0 0">바탕화면에 다이렉트 매칭 아이콘이 생겨 바로 열 수 있습니다. '+g.sub+'</p><ol style="margin:14px 0 6px;padding-left:24px">'+g.steps.map(function(t){return '<li style="padding:6px 0">'+t+'</li>'}).join('')+'</ol>'+
      (g.kakao?'<a href="kakaotalk://web/openExternal?url='+encodeURIComponent(HOME)+'" style="'+B+'background:#5B2FD6;color:#fff">다른 인터넷 앱으로 열기</a>':'')+
      (g.copy?'<button type="button" data-c style="'+B+'background:#fff;color:#2B1A63;border:2px solid #CBBDEB">주소 복사하기</button>':'')+
      '<button type="button" data-x style="'+B+'border:0;background:#E2D8FF;color:#2B1A63">닫기</button>';
    document.body.appendChild(d);
    d.addEventListener('close',function(){d.remove()});
    d.addEventListener('click',function(e){
      if(e.target===d||e.target.closest('[data-x]'))return d.close();
      var c=e.target.closest('[data-c]');if(!c)return;
      var bad=function(){c.textContent='directmatching.kr 을 직접 적어 주세요'};
      try{navigator.clipboard.writeText(HOME).then(function(){c.textContent='복사했습니다'},bad)}catch(_){bad()}
    });
    d.showModal();
  }
  document.addEventListener('click',function(e){if(e.target.closest('[data-install]'))open()});
})();
