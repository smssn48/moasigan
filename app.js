(() => {
  const STORE = 'moasigan.rooms.v2';
  const LEGACY_STORE = 'moasigan.rooms.v1';
  const PROFILE = 'moasigan.profile.v1';
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const content = $('#content');
  const modalLayer = $('#modal-layer');
  const modal = $('#modal');
  const authScreen = $('#auth-screen');
  const appShell = $('#app-shell');
  const cloudConfig = window.MOA_SUPABASE_CONFIG || {};
  const cloudConfigStarted = Boolean(cloudConfig.url || cloudConfig.anonKey);
  const supabaseClient = cloudConfig.url && cloudConfig.anonKey && window.supabase
    ? window.supabase.createClient(cloudConfig.url, cloudConfig.anonKey)
    : null;
  const cloudMode = Boolean(supabaseClient);
  let currentView = 'home';
  let activeRoomId = null;
  let cloudUser = null;
  let authMode = 'signin';
  let cloudRefreshTimer = null;
  let toastTimer;
  let draggingSlots = false;
  let dragSelection = false;
  let lastDraggedSlot = null;
  let dragPointerId = null;
  let suppressSlotClick = null;
  const drafts = new Map();

  const todayISO = (offset = 0) => {
    const date = new Date(); date.setHours(12, 0, 0, 0); date.setDate(date.getDate() + offset);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  };
  const makeId = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
  const readRooms = () => {
    try {
      const current = localStorage.getItem(STORE);
      if (current) return JSON.parse(current);
      const legacy = JSON.parse(localStorage.getItem(LEGACY_STORE) || '[]');
      for (const room of legacy) {
        room.slotSizeMinutes = 60;
        room.duration = Math.max(60, Math.ceil(Number(room.duration || 60) / 60) * 60);
        for (const member of room.members || []) {
          const converted = {};
          for (const [date, oldSlots] of Object.entries(member.availability || {})) {
            const set = new Set(oldSlots);
            converted[date] = [...set].filter(slot => slot % 2 === 0 && set.has(slot + 1)).map(slot => slot / 2);
          }
          member.availability = converted;
        }
        if (room.confirmed) room.confirmed.start = Math.round(room.confirmed.start / 2);
      }
      localStorage.setItem(STORE, JSON.stringify(legacy));
      return legacy;
    } catch { return []; }
  };
  let rooms = readRooms();
  const save = () => { if (!cloudMode) localStorage.setItem(STORE, JSON.stringify(rooms)); };
  const profileName = () => localStorage.getItem(PROFILE) || '민지';
  const setProfileName = (name) => { localStorage.setItem(PROFILE, name.trim() || '민지'); updateProfile(); };
  const updateProfile = () => {
    const name = profileName();
    $('#account-name').textContent = name;
    $('#avatar').textContent = name.slice(0, 1);
    $('#avatar-small').textContent = name.slice(0, 1);
  };
  const safe = (value) => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
  const dateObj = (iso) => new Date(`${iso}T12:00:00`);
  const formatDate = (iso, options = { month: 'long', day: 'numeric', weekday: 'short' }) => new Intl.DateTimeFormat('ko-KR', options).format(dateObj(iso));
  const shortDateRange = (room) => room.startDate === room.endDate ? formatDate(room.startDate) : `${formatDate(room.startDate, { month: 'short', day: 'numeric' })} – ${formatDate(room.endDate, { month: 'short', day: 'numeric' })}`;
  const hourLabel = (hour) => `${String(hour).padStart(2, '0')}:00`;
  const rangeStartIndex = (room) => room.startHour;
  const rangeEndIndex = (room) => room.endHour;
  const roomDates = (room) => {
    const result = [];
    const start = dateObj(room.startDate), end = dateObj(room.endDate);
    for (const date = new Date(start); date <= end && result.length < 31; date.setDate(date.getDate() + 1)) {
      result.push(`${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`);
    }
    return result;
  };
  const memberResponded = (member) => Boolean(member.respondedAt);
  const getActiveRoom = () => rooms.find(room => room.id === activeRoomId);
  const getCurrentMember = (room) => room?.members.find(member => cloudMode ? member.id === cloudUser?.id : member.name === profileName());
  const showToast = (message) => {
    const toast = $('#toast'); toast.textContent = message; toast.classList.add('show');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => toast.classList.remove('show'), 2300);
  };

  const isRoomOwner = (room) => cloudMode ? room?.ownerId === cloudUser?.id : room?.owner === profileName();

  function renderAuth(errorMessage = '') {
    authScreen.hidden = false;
    appShell.hidden = true;
    authScreen.innerHTML = `<div class="auth-card"><div class="auth-brand"><span class="brand-symbol">m</span><span>모아시간<span class="brand-period">.</span></span></div><h1>${authMode === 'signin' ? '다시 만나서 반가워요' : '모아시간 시작하기'}</h1><p>${authMode === 'signin' ? '로그인하면 다른 기기에서도 내 조율방과 응답을 이어서 볼 수 있어요.' : '계정을 만들고 친구들과 일정을 함께 맞춰보세요.'}</p><form id="auth-form"><div class="auth-fields">${authMode === 'signup' ? '<label>표시 이름<input name="displayName" maxlength="40" required autocomplete="name" placeholder="예: 민지"></label>' : ''}<label>이메일<input name="email" type="email" required autocomplete="email" placeholder="you@example.com"></label><label>비밀번호<input name="password" type="password" required minlength="8" autocomplete="${authMode === 'signin' ? 'current-password' : 'new-password'}" placeholder="8자 이상"></label></div><button class="primary-button auth-submit" type="submit">${authMode === 'signin' ? '로그인' : '계정 만들기'}</button></form><div class="guest-divider"><span>또는</span></div><div class="auth-fields"><label>게스트 표시 이름<input id="guest-display-name" maxlength="40" value="${safe(localStorage.getItem('moasigan.guest-name') || '게스트')}" placeholder="예: 민지"></label></div><button class="secondary-button guest-submit" type="button" data-action="guest-login">게스트로 시작하기</button><button class="auth-toggle" type="button" data-action="auth-switch">${authMode === 'signin' ? '처음이신가요? 계정 만들기' : '이미 계정이 있나요? 로그인'}</button>${errorMessage ? `<div class="auth-error" role="alert">${safe(errorMessage)}</div>` : ''}<div class="auth-foot">게스트는 이메일 없이 바로 시작할 수 있어요. 게스트 계정은 이 브라우저에 저장되므로 로그아웃하거나 브라우저 데이터를 지우면 다시 접속하지 못할 수 있습니다.</div></div>`;
    $('#auth-form').addEventListener('submit', submitAuth);
  }

  async function submitAuth(event) {
    event.preventDefault();
    if (!supabaseClient) { renderAuth('Supabase 설정 또는 네트워크 연결을 확인해주세요.'); return; }
    const form = new FormData(event.currentTarget);
    const email = String(form.get('email') || '').trim();
    const password = String(form.get('password') || '');
    const displayName = String(form.get('displayName') || '').trim();
    const submit = $('button[type="submit"]', event.currentTarget);
    submit.disabled = true; submit.textContent = '잠시만요…';
    const result = authMode === 'signin'
      ? await supabaseClient.auth.signInWithPassword({ email, password })
      : await supabaseClient.auth.signUp({ email, password, options: { data: { display_name: displayName } } });
    if (result.error) { renderAuth(authErrorMessage(result.error)); return; }
    if (authMode === 'signup' && !result.data.session) {
      renderAuth('가입 확인 이메일을 보냈어요. 메일의 확인 링크를 누른 뒤 로그인해주세요.');
      return;
    }
    if (result.data.session) await activateCloudSession(result.data.session);
  }

  function authErrorMessage(error) {
    const message = error?.message || '요청을 처리하지 못했어요.';
    if (/anonymous.*disabled|anonymous sign-ins.*disabled/i.test(message)) return 'Supabase 설정에서 Allow anonymous sign-ins를 켜주세요.';
    if (/invalid login credentials/i.test(message)) return '이메일이나 비밀번호를 확인해주세요.';
    if (/user already registered/i.test(message)) return '이미 가입된 이메일이에요. 로그인해주세요.';
    if (/password/i.test(message)) return '비밀번호는 8자 이상으로 입력해주세요.';
    return message;
  }

  async function signInAsGuest(button) {
    if (!supabaseClient) return renderAuth('Supabase 설정 또는 네트워크 연결을 확인해주세요.');
    const displayName = $('#guest-display-name')?.value.trim();
    if (!displayName) return renderAuth('게스트로 사용할 이름을 입력해주세요.');
    localStorage.setItem('moasigan.guest-name', displayName);
    button.disabled = true; button.textContent = '게스트 계정 만드는 중…';
    const { data, error } = await supabaseClient.auth.signInAnonymously({ options: { data: { display_name: displayName } } });
    if (error) { renderAuth(authErrorMessage(error)); return; }
    if (data.session) await activateCloudSession(data.session);
  }

  async function activateCloudSession(session) {
    if (!session?.user) {
      cloudUser = null; rooms = []; activeRoomId = null;
      if (cloudRefreshTimer) clearInterval(cloudRefreshTimer);
      renderAuth();
      return;
    }
    if (cloudUser?.id === session.user.id && !appShell.hidden) return;
    cloudUser = session.user;
    appShell.hidden = false; authScreen.hidden = true;
    const { data: profile } = await supabaseClient.from('profiles').select('display_name').eq('id', cloudUser.id).maybeSingle();
    const name = profile?.display_name || cloudUser.user_metadata?.display_name || cloudUser.email?.split('@')[0] || '모아시간 사용자';
    localStorage.setItem(PROFILE, name);
    await loadCloudRooms(false);
    render();
    if (cloudRefreshTimer) clearInterval(cloudRefreshTimer);
    cloudRefreshTimer = setInterval(() => {
      if (document.visibilityState === 'visible') loadCloudRooms(true);
    }, 12000);
    const invite = new URLSearchParams(location.search).get('invite');
    if (invite) joinModal(invite);
  }

  async function loadCloudRooms(shouldRender = true) {
    if (!supabaseClient || !cloudUser) return;
    const { data, error } = await supabaseClient.rpc('my_rooms_state');
    if (error) { showToast(`동기화 오류: ${error.message}`); return; }
    const freshRooms = Array.isArray(data) ? data : [];
    const changed = JSON.stringify(rooms) !== JSON.stringify(freshRooms);
    rooms = freshRooms;
    if (shouldRender && changed) render();
  }

  function setView(view) {
    currentView = view;
    activeRoomId = null;
    $$('.nav-link').forEach(button => button.classList.toggle('active', button.dataset.view === view));
    $('#crumb-current').textContent = view === 'upcoming' ? '확정된 일정' : '내 조율방';
    render();
  }

  function render() {
    updateProfile();
    $('#room-count').textContent = rooms.filter(room => !room.closed).length;
    if (activeRoomId) return renderRoomDetail(activeRoomId);
    if (currentView === 'upcoming') return renderUpcoming();
    return renderHome();
  }

  function renderHome() {
    const openRooms = rooms.filter(room => !room.closed);
    const pending = openRooms.filter(room => !getCurrentMember(room)?.respondedAt).length;
    const confirmed = rooms.filter(room => room.confirmed).length;
    content.innerHTML = `
      <div class="hero"><div><div class="eyebrow">MAKE TIME TOGETHER</div><h1>약속 시간, 이제 한 번에 맞춰요.</h1><p>가능한 시간만 모으면 모두에게 잘 맞는 약속 시간을 찾아드릴게요.</p></div><button class="primary-button" data-action="create-room"><span class="button-icon">＋</span>새 조율방 만들기</button></div>
      <div class="stats">
        <div class="stat-card"><span class="stat-icon">▦</span><div class="stat-copy"><span>진행 중인 조율</span><strong>${openRooms.length}<small>개</small></strong></div></div>
        <div class="stat-card"><span class="stat-icon orange">◷</span><div class="stat-copy"><span>내 응답 대기</span><strong>${pending}<small>개</small></strong></div></div>
        <div class="stat-card"><span class="stat-icon green">✓</span><div class="stat-copy"><span>확정된 약속</span><strong>${confirmed}<small>개</small></strong></div></div>
      </div>
      <div class="section-head"><h2>내 조율방</h2><span>${openRooms.length}개의 방</span></div>
      ${openRooms.length ? `<div class="room-grid">${openRooms.map(roomCard).join('')}</div>` : `<div class="empty-state"><div class="empty-art">◷</div><h3>아직 조율방이 없어요</h3><p>새 방을 만들거나 초대 코드로 참여해보세요.</p><button class="primary-button" data-action="create-room">첫 조율방 만들기</button></div>${cloudMode ? `<div class="demo-strip"><div><strong>초대 코드를 받으셨나요?</strong><p>방장이 보낸 링크나 초대 코드로 방에 참여할 수 있어요.</p></div><button class="text-button" data-action="join-room">초대 코드 입력 →</button></div>` : `<div class="demo-strip"><div><strong>한눈에 살펴보고 싶으신가요?</strong><p>샘플 일정과 응답이 들어있는 예시 방을 만들어 둘러보세요.</p></div><button class="text-button" data-action="demo-room">예시 방 둘러보기 →</button></div>`}`}
      ${openRooms.length ? `<div class="demo-strip"><div><strong>초대 코드를 받으셨나요?</strong><p>방장이 공유한 링크나 초대 코드로 조율에 참여할 수 있어요.</p></div><button class="text-button" data-action="join-room">초대 코드 입력 →</button></div>` : ''}`;
  }

  function roomCard(room) {
    const answered = room.members.filter(memberResponded).length;
    const shown = room.members.slice(0, 3).map(member => `<span class="person-dot" title="${safe(member.name)}">${safe(member.name.slice(0, 1))}</span>`).join('');
    const extra = room.members.length > 3 ? `<span class="person-dot more">+${room.members.length - 3}</span>` : '';
    return `<article class="room-card" data-action="open-room" data-id="${room.id}" tabindex="0" role="button"><div class="room-top"><div><div class="room-type">${room.confirmed ? 'MEETING CONFIRMED' : 'SCHEDULING ROOM'}</div><h3>${safe(room.title)}</h3><div class="room-date">${safe(shortDateRange(room))}</div></div><span class="status-badge ${room.confirmed ? 'done' : ''}">${room.confirmed ? '일정 확정' : '시간 조율 중'}</span></div><div class="room-meta"><span>◷ ${room.duration}분</span><span>♙ ${room.members.length}명 참여</span><span>✓ 최소 ${room.minPeople}명</span></div><div class="room-foot"><div class="people">${shown}${extra}</div><span class="response-copy"><strong>${answered}</strong> / ${room.members.length}명 응답</span></div></article>`;
  }

  function renderUpcoming() {
    const confirmedRooms = rooms.filter(room => room.confirmed).sort((a, b) => a.confirmed.date.localeCompare(b.confirmed.date));
    content.innerHTML = `<div class="view-header"><div><div class="eyebrow">YOUR CALENDAR</div><h1>확정된 일정</h1><p>함께 정한 약속을 모아봤어요.</p></div><button class="secondary-button" data-action="home">＋ 조율방 만들기</button></div>${confirmedRooms.length ? confirmedRooms.map(room => `<article class="upcoming-card"><div class="calendar-badge">${formatDate(room.confirmed.date, { month: 'short' })}<strong>${dateObj(room.confirmed.date).getDate()}</strong></div><div class="upcoming-info"><h3>${safe(room.title)}</h3><p>${formatDate(room.confirmed.date)} · ${hourLabel(room.confirmed.start)} – ${hourLabel(room.confirmed.start + Math.ceil(room.duration / 60))}</p></div><span class="upcoming-pill">${room.confirmed.attendeeNames.length}명 참석</span><button class="icon-button" data-action="open-room" data-id="${room.id}" aria-label="방 보기">→</button></article>`).join('') : `<div class="empty-state confirmed-empty"><div class="empty-art">✓</div><h3>확정된 약속이 아직 없어요</h3><p>조율방에서 가능한 시간을 모으고 약속을 확정해보세요.</p><button class="primary-button" data-action="home">내 조율방 보기</button></div>`}`;
  }

  function getRecommendations(room) {
    const members = room.members;
    const respondents = members.filter(memberResponded);
    const durationSlots = Math.max(1, Math.ceil(room.duration / 60));
    const candidates = [];
    for (const date of roomDates(room)) {
      for (let start = rangeStartIndex(room); start + durationSlots <= rangeEndIndex(room); start++) {
        const attending = respondents.filter(member => {
          const available = new Set(member.availability?.[date] || []);
          return Array.from({ length: durationSlots }, (_, index) => start + index).every(slot => available.has(slot));
        });
        if (attending.length >= Number(room.minPeople || 1)) candidates.push({ date, start, attending });
      }
    }
    const required = members.filter(member => member.required);
    const allRequired = candidates.filter(candidate => required.every(member => candidate.attending.some(person => person.id === member.id)));
    const mustAttendMet = required.length === 0 || allRequired.length > 0;
    const list = (mustAttendMet && required.length ? allRequired : candidates).sort((a, b) => b.attending.length - a.attending.length || a.date.localeCompare(b.date) || a.start - b.start);
    return { list: list.slice(0, 5), respondents, mustAttendMet, requiredCount: required.length };
  }

  function renderRoomDetail(roomId) {
    const room = rooms.find(item => item.id === roomId);
    if (!room) { activeRoomId = null; return renderHome(); }
    $('#crumb-current').textContent = room.title;
    const recommendations = getRecommendations(room);
    const current = getCurrentMember(room);
    const dates = roomDates(room);
    const slotEnd = rangeEndIndex(room);
    let draft = current ? getDraft(room, current) : null;
    const confirmed = room.confirmed ? `<div class="confirm-banner"><span>✓ 약속 확정</span><strong>${safe(formatDate(room.confirmed.date))} · ${hourLabel(room.confirmed.start)} 시작</strong><small>${room.duration}분 · ${room.confirmed.attendeeNames.map(safe).join(', ')} 참석</small>${isRoomOwner(room) ? `<div class="detail-actions"><button class="quiet-button" data-action="cancel-confirmation">확정 취소</button></div>` : ''}</div>` : '';
    const unanswered = room.members.filter(member => !memberResponded(member));
    const unansweredMarkup = `<div class="pending-people"><strong>미응답 ${unanswered.length}명</strong><span>${unanswered.length ? unanswered.map(member => safe(member.name)).join(', ') : '모든 참여자가 응답했어요.'}</span><small>미응답자는 참석 불가로 계산하지 않고, 추천 인원 집계에서도 제외해요.</small></div>`;
    const availabilityMarkup = current ? `<section class="panel"><div class="panel-head"><div><h2>내가 가능한 시간</h2><p>칸을 누르거나 누른 채 드래그해 선택해주세요. 개인 일정은 공개되지 않아요.</p></div><span class="date-chip">${room.duration}분 약속</span></div><div class="availability-controls"><button class="quiet-button" data-action="select-all">모두 선택</button><button class="quiet-button" data-action="clear-all">모두 해제</button></div><div id="slot-days">${dates.map(date => `<div class="slot-day"><h3>${safe(formatDate(date))}</h3><div class="slot-grid">${Array.from({ length: slotEnd - rangeStartIndex(room) }, (_, offset) => rangeStartIndex(room) + offset).map(slot => `<button class="slot-cell ${draft[date]?.includes(slot) ? 'selected' : ''}" data-action="toggle-slot" data-date="${date}" data-slot="${slot}">${hourLabel(slot)}</button>`).join('')}</div></div>`).join('')}</div><button class="primary-button" data-action="save-availability">가능 시간 저장</button><span class="helper" style="margin-left:10px">${current.respondedAt ? '마지막으로 응답한 내용을 수정하고 있어요.' : '저장 전까지는 다른 참여자에게 보이지 않아요.'}</span></section>` : `<section class="panel"><div class="panel-head"><div><h2>참여자로 응답하기</h2><p>이 방의 초대 링크를 열고 내 이름으로 참여해보세요.</p></div></div><button class="primary-button" data-action="join-current">이 방에 참여하기</button></section>`;
    const recommendationMarkup = recommendations.list.length ? recommendations.list.map((item, index) => `<article class="recommend-card"><div class="recommend-top"><span class="recommend-rank">${index === 0 ? '✦ BEST MATCH' : `추천 ${index + 1}`}</span><span class="recommend-score">${item.attending.length} / ${recommendations.respondents.length}명 가능</span></div><div class="recommend-time">${safe(formatDate(item.date))} · ${hourLabel(item.start)} – ${hourLabel(item.start + Math.ceil(room.duration / 60))}</div><div class="recommend-names">가능한 사람: ${item.attending.map(person => safe(person.name)).join(', ') || '아직 응답이 없어요.'}</div>${isRoomOwner(room) ? `<div class="recommend-actions"><button class="confirm-button" data-action="confirm-time" data-date="${item.date}" data-start="${item.start}">${room.confirmed ? '이 시간으로 변경' : '이 시간으로 확정'}</button></div>` : ''}</article>`).join('') : `<p class="helper">아직 추천할 수 있는 시간이 없어요. 참여자들이 가능한 시간을 저장하면 여기에 나타나요.</p>`;
    const requiredMessage = recommendations.requiredCount ? (recommendations.mustAttendMet ? `<p class="helper">필수 참석자 ${recommendations.requiredCount}명이 모두 가능한 후보를 먼저 보여드려요.</p>` : `<p class="helper">필수 참석자 모두가 가능한 후보가 없어 전체 참석 인원 기준으로 추천 중이에요.</p>`) : '';
    const invitePanel = `<section class="panel room-invite-panel"><div class="panel-head"><div><h2>초대 링크</h2><p>링크와 초대 코드를 복사해 공유하세요.</p></div><span class="date-chip">${room.maxPeople == null ? `${room.members.length}명 · 제한 없음` : `${room.members.length} / ${room.maxPeople}명`}</span></div><div class="invite-box"><input readonly value="${safe(inviteUrl(room.inviteCode))}" aria-label="초대 링크"><button class="icon-button" data-action="copy-invite" data-code="${room.inviteCode}" aria-label="초대 링크 복사">⧉</button></div><div class="invite-code-box"><span class="invite-code-label">초대 코드</span><input readonly value="${safe(room.inviteCode)}" aria-label="초대 코드"><button class="quiet-button" data-action="copy-invite-code" data-code="${safe(room.inviteCode)}">코드 복사</button></div><p class="helper">${cloudMode ? '로그인한 사람은 어떤 기기에서도 같은 방에 참여할 수 있어요.' : '이 초대는 현재 브라우저에서만 작동하는 시연용 링크예요.'}</p>${isRoomOwner(room) && !room.closed ? `<div class="detail-actions">${cloudMode && room.inviteCode.length !== 6 ? '<button class="quiet-button" data-action="shorten-invite-code">초대 코드를 6자리로 변경</button>' : ''}<button class="quiet-button" data-action="edit-min-attendees">최소 인원 설정</button><button class="quiet-button" data-action="edit-max-attendees">최대 인원 설정</button><button class="quiet-button" data-action="toggle-required">필수 참석자 설정</button><button class="quiet-button" data-action="rename-room">방 이름 수정</button></div>` : ''}${isRoomOwner(room) ? `<div class="detail-actions"><button class="danger-button" data-action="close-room">방 종료</button></div>` : `<div class="detail-actions"><button class="danger-button" data-action="leave-room">이 조율방 참여 취소</button></div>`}</section>`;
    content.innerHTML = `<div class="view-header"><div><div class="eyebrow">SCHEDULING ROOM</div><h1>${safe(room.title)}</h1><p>${safe(shortDateRange(room))} · ${hourLabel(room.startHour)}–${hourLabel(room.endHour)} · ${room.duration}분</p></div><button class="quiet-button" data-action="home">← 내 조율방</button></div>${confirmed}<div class="detail-layout">${invitePanel}<div class="detail-main">${availabilityMarkup}<section class="panel"><div class="panel-head"><div><h2>추천 시간</h2><p>가능한 사람이 많은 순으로 정렬했어요.</p></div><span class="date-chip">최소 ${room.minPeople}명</span></div>${unansweredMarkup}${requiredMessage}${recommendationMarkup}</section></div><aside class="detail-side"><section class="panel"><div class="panel-head"><div><h2>참여자</h2><p>${room.members.length}명 중 ${recommendations.respondents.length}명 응답</p></div><span class="date-chip">${recommendations.respondents.length}/${room.members.length}</span></div><div class="member-list">${room.members.map(member => `<div class="member-row"><span class="member-avatar">${safe(member.name.slice(0, 1))}</span><span class="member-info"><strong>${safe(member.name)}${(cloudMode ? member.id === room.ownerId : member.name === room.owner) ? ' · 방장' : ''}</strong><small>${memberResponded(member) ? '가능 시간 제출 완료' : '응답 대기 중 · 미응답'}</small></span>${member.required ? '<span class="member-required">필수</span>' : memberResponded(member) ? '<span class="member-responded">응답</span>' : '<span class="member-pending">미응답</span>'}</div>`).join('')}</div></section></aside></div>`;
  }

  function getDraft(room, member) {
    const key = `${room.id}:${member.id}`;
    if (!drafts.has(key)) drafts.set(key, structuredClone(member.availability || {}));
    return drafts.get(key);
  }
  function inviteUrl(code) { return `${location.origin}${location.pathname}?invite=${encodeURIComponent(code)}`; }

  function openModal(title, subtitle, body, onSubmit, submitText = '저장') {
    modal.innerHTML = `<div class="modal-head"><div><h2 id="modal-title">${title}</h2><p>${subtitle || ''}</p></div><button class="modal-close" type="button" data-action="close-modal" aria-label="닫기">×</button></div>${body}${onSubmit ? `<div class="modal-footer"><button class="quiet-button" type="button" data-action="close-modal">취소</button><button class="primary-button" type="button" data-action="modal-submit">${submitText}</button></div>` : ''}`;
    modalLayer.hidden = false;
    modal._submit = onSubmit;
    setTimeout(() => $('input:not([type=hidden]),select', modal)?.focus(), 25);
  }

  function createRoomModal() {
    openModal('새 조율방 만들기', '함께할 사람과 시간을 정할 방을 설정해요.', `<div class="form-grid"><div class="field full"><label for="room-title">약속 이름</label><input id="room-title" maxlength="50" placeholder="예: 팀 회식, 주말 브런치" required></div><div class="field"><label for="start-date">시작 날짜</label><input id="start-date" type="date" min="${todayISO()}" max="${todayISO(30)}" value="${todayISO(1)}" required></div><div class="field"><label for="end-date">마지막 날짜</label><input id="end-date" type="date" min="${todayISO()}" max="${todayISO(30)}" value="${todayISO(7)}" required></div><div class="field"><label for="start-hour">하루 시작 시간</label><select id="start-hour">${hourOptions(0, 23, 9)}</select></div><div class="field"><label for="end-hour">하루 종료 시간</label><select id="end-hour">${hourOptions(1, 24, 18)}</select></div><div class="field"><label for="duration">약속 길이</label><select id="duration"><option value="60" selected>1시간</option><option value="120">2시간</option><option value="180">3시간</option><option value="240">4시간</option></select></div><div class="field"><label for="min-people">최소 참석 인원</label><input id="min-people" type="number" min="1" max="32767" step="1" value="2" required></div></div><div class="modal-note">최소 참석 인원은 1명 이상으로 설정할 수 있어요. 실제 참여자 수보다 크게 설정하면 추천 시간이나 확정 가능한 시간이 없을 수 있습니다. 하루 00:00부터 24:00까지 설정할 수 있고, 가능한 시간은 1시간 단위로 선택합니다.</div>`, async () => {
      const title = $('#room-title', modal).value.trim();
      const startDate = $('#start-date', modal).value, endDate = $('#end-date', modal).value;
      const startHour = Number($('#start-hour', modal).value), endHour = Number($('#end-hour', modal).value);
      const duration = Number($('#duration', modal).value), minPeople = Number($('#min-people', modal).value);
      if (!title) return showToast('약속 이름을 입력해주세요.');
      if (!Number.isInteger(minPeople) || minPeople < 1 || minPeople > 32767) return showToast('최소 참석 인원은 1명부터 32,767명 사이의 정수로 입력해주세요.');
      if (!startDate || !endDate || endDate < startDate || (dateObj(endDate) - dateObj(startDate)) / 86400000 > 30) return showToast('날짜 범위를 확인해주세요.');
      if (endHour <= startHour || duration > (endHour - startHour) * 60) return showToast('시간 범위가 약속 길이보다 길어야 해요.');
      if (cloudMode) {
        const { data, error } = await supabaseClient.rpc('create_room', { p_title: title, p_start_date: startDate, p_end_date: endDate, p_start_hour: startHour, p_end_hour: endHour, p_duration_minutes: duration, p_min_attendees: minPeople });
        if (error) return showToast(`방을 만들지 못했어요: ${error.message}`);
        await loadCloudRooms(false); activeRoomId = data; closeModal(); render(); showToast('조율방을 만들었어요. 초대 링크를 공유해보세요!'); return;
      }
      const owner = profileName();
      const room = { id: makeId(), title, startDate, endDate, startHour, endHour, duration, slotSizeMinutes: 60, minPeople, maxPeople: null, owner, inviteCode: randomCode(), members: [{ id: makeId(), name: owner, required: false, availability: {}, respondedAt: null }], confirmed: null, closed: false, createdAt: new Date().toISOString() };
      rooms.unshift(room); save(); activeRoomId = room.id; closeModal(); render(); showToast('새 조율방을 만들었어요. 초대 링크를 공유해보세요!');
    }, '방 만들기');
  }

  function hourOptions(first, last, selected) { return Array.from({ length: last - first + 1 }, (_, i) => first + i).map(hour => `<option value="${hour}" ${hour === selected ? 'selected' : ''}>${String(hour).padStart(2, '0')}:00</option>`).join(''); }
  function randomCode() { const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; return Array.from(crypto.getRandomValues(new Uint8Array(6)), value => alphabet[value % alphabet.length]).join(''); }
  function closeModal() { modalLayer.hidden = true; modal._submit = null; }

  function joinModal(defaultCode = '') {
    openModal('초대 코드로 참여하기', '방장이 보낸 링크 또는 초대 코드를 입력해주세요.', `<div class="field"><label for="invite-code">초대 코드 또는 초대 링크</label><input id="invite-code" value="${safe(defaultCode)}" placeholder="예: K7PM4Q" maxlength="300" autocomplete="off"></div>${cloudMode ? '' : `<div class="field" style="margin-top:13px"><label for="join-name">참여할 이름</label><input id="join-name" value="${safe(profileName())}" maxlength="24" placeholder="이름"></div>`}<div class="modal-note">참여 후에는 가능한 시간을 제출할 수 있어요.</div>`, async () => {
      let code = $('#invite-code', modal).value.trim().toUpperCase();
      try { if (code.includes('://')) code = new URL(code).searchParams.get('invite')?.toUpperCase() || code; } catch {}
      if (cloudMode) {
        const { data, error } = await supabaseClient.rpc('join_room_by_invite', { p_invite_code: code });
        if (error) return showToast(`참여하지 못했어요: ${error.message}`);
        await loadCloudRooms(false); currentView = 'home'; activeRoomId = data; closeModal(); render(); showToast('조율방에 참여했어요. 가능한 시간을 입력해보세요.'); return;
      }
      const name = $('#join-name', modal).value.trim();
      const room = rooms.find(item => item.inviteCode === code);
      if (!room) return showToast('초대 코드를 찾을 수 없어요.');
      if (!name) return showToast('참여할 이름을 입력해주세요.');
      let member = room.members.find(person => person.name.toLowerCase() === name.toLowerCase());
      if (!member && room.maxPeople != null && room.members.length >= room.maxPeople) return showToast('이 조율방은 최대 참석 인원에 도달했어요.');
      if (!member) { member = { id: makeId(), name, required: false, availability: {}, respondedAt: null }; room.members.push(member); save(); }
      setProfileName(member.name);
      currentView = 'home'; activeRoomId = room.id; closeModal(); render(); showToast('조율방에 참여했어요. 가능한 시간을 선택해보세요.');
    }, '참여하기');
  }

  function profileModal() {
    openModal('내 프로필', '조율방에서 다른 사람에게 표시될 이름이에요.', `<div class="field"><label for="profile-name-input">표시 이름</label><input id="profile-name-input" maxlength="40" value="${safe(profileName())}" placeholder="이름"></div><div class="modal-note">${cloudMode ? `로그인 계정: ${safe(cloudUser?.is_anonymous ? '게스트 계정' : cloudUser?.email || '')}${cloudUser?.is_anonymous ? ' · 브라우저 데이터를 지우거나 로그아웃하면 다시 접속하기 어려워요.' : ''}` : '다른 이름으로 바꾸면 이 브라우저에서 다른 참여자를 시연할 수 있어요.'}</div>${cloudMode ? '<button class="quiet-button" type="button" data-action="logout">로그아웃</button>' : ''}`, async () => {
      const old = profileName(), name = $('#profile-name-input', modal).value.trim();
      if (!name) return showToast('이름을 입력해주세요.');
      if (cloudMode) {
        const { error } = await supabaseClient.rpc('update_my_display_name', { p_display_name: name });
        if (error) return showToast(`이름을 바꾸지 못했어요: ${error.message}`);
      }
      setProfileName(name); closeModal();
      if (cloudMode) await loadCloudRooms(false);
      render();
      if (name !== old && rooms.some(room => room.members.some(member => member.name === name))) showToast(`${name} 프로필로 전환했어요.`);
      else showToast('표시 이름을 변경했어요. 초대 코드로 참여할 수 있어요.');
    }, '이름 저장');
  }

  function createDemoRoom() {
    const startDate = todayISO(2), endDate = todayISO(5);
    const startHour = 10, endHour = 18;
    const slots = (...hours) => hours;
    const room = { id: makeId(), title: '주말 브런치 약속', startDate, endDate, startHour, endHour, duration: 60, slotSizeMinutes: 60, minPeople: 2, owner: profileName(), inviteCode: randomCode(), closed: false, confirmed: null, createdAt: new Date().toISOString(), members: [
      { id: makeId(), name: profileName(), required: true, availability: { [startDate]: slots(10, 11, 14), [todayISO(4)]: slots(11, 12) }, respondedAt: new Date().toISOString() },
      { id: makeId(), name: '준호', required: true, availability: { [startDate]: slots(11, 12), [todayISO(4)]: slots(11, 12, 13) }, respondedAt: new Date().toISOString() },
      { id: makeId(), name: '서연', required: false, availability: { [startDate]: slots(10, 11, 12), [todayISO(4)]: slots(10, 11, 12) }, respondedAt: new Date().toISOString() },
      { id: makeId(), name: '도윤', required: false, availability: {}, respondedAt: null }
    ] };
    rooms.unshift(room); save(); activeRoomId = room.id; render(); showToast('예시 방을 만들었어요. 추천 결과를 확인해보세요.');
  }

  function toggleRequired() {
    const room = getActiveRoom(); if (!room || !isRoomOwner(room)) return;
    const options = room.members.map(member => `<label class="member-row"><input type="checkbox" data-required-id="${member.id}" ${member.required ? 'checked' : ''}><span class="member-avatar">${safe(member.name.slice(0, 1))}</span><span class="member-info"><strong>${safe(member.name)}</strong><small>이 사람이 가능한 시간을 우선 추천해요</small></span></label>`).join('');
    openModal('필수 참석자 설정', '모든 필수 참석자가 가능한 시간을 우선 추천해요.', `<div>${options}</div><div class="modal-note">필수 참석자가 모두 가능한 시간이 없으면 전체 참석 인원이 많은 시간부터 보여드려요.</div>`, async () => {
      const changes = room.members.map(member => ({ member, checkbox: $(`[data-required-id="${member.id}"]`, modal) })).filter(item => item.checkbox && item.member.required !== item.checkbox.checked);
      if (cloudMode) {
        const results = await Promise.all(changes.map(({ member, checkbox }) => supabaseClient.rpc('set_room_required', { p_room_id: room.id, p_user_id: member.id, p_is_required: checkbox.checked })));
        const failure = results.find(result => result.error);
        if (failure) return showToast(`필수 참석자를 바꾸지 못했어요: ${failure.error.message}`);
        await loadCloudRooms(false);
      } else {
        changes.forEach(({ member, checkbox }) => { member.required = checkbox.checked; });
        save();
      }
      closeModal(); render(); showToast('필수 참석자를 업데이트했어요.');
    }, '적용하기');
  }

  async function copyInvite(code) {
    const value = inviteUrl(code);
    try { await navigator.clipboard.writeText(value); showToast('초대 링크를 복사했어요.'); }
    catch { const input = document.createElement('textarea'); input.value = value; document.body.append(input); input.select(); document.execCommand('copy'); input.remove(); showToast('초대 링크를 복사했어요.'); }
  }

  async function copyInviteCode(code) {
    try { await navigator.clipboard.writeText(code); showToast('초대 코드를 복사했어요.'); }
    catch { const input = document.createElement('textarea'); input.value = code; document.body.append(input); input.select(); document.execCommand('copy'); input.remove(); showToast('초대 코드를 복사했어요.'); }
  }

  function setSlotSelection(slotButton, selected) {
    const room = getActiveRoom(), member = getCurrentMember(room);
    if (!room || !member) return;
    const draft = getDraft(room, member), date = slotButton.dataset.date, slot = Number(slotButton.dataset.slot);
    const set = new Set(draft[date] || []);
    if (selected) set.add(slot); else set.delete(slot);
    draft[date] = [...set].sort((a, b) => a - b);
    slotButton.classList.toggle('selected', selected);
  }

  function renameRoomModal() {
    const room = getActiveRoom(); if (!room || !isRoomOwner(room)) return;
    openModal('방 이름 수정', '참여자에게 표시될 이름을 바꿔요.', `<div class="field"><label for="new-room-title">방 이름</label><input id="new-room-title" maxlength="80" value="${safe(room.title)}"></div>`, async () => {
      const title = $('#new-room-title', modal).value.trim();
      if (!title) return showToast('방 이름을 입력해주세요.');
      if (cloudMode) {
        const { error } = await supabaseClient.rpc('rename_room', { p_room_id: room.id, p_title: title });
        if (error) return showToast(`이름을 바꾸지 못했어요: ${error.message}`);
        await loadCloudRooms(false);
      } else { room.title = title; save(); }
      closeModal(); render(); showToast('방 이름을 수정했어요.');
    }, '변경하기');
  }

  function editMinAttendeesModal() {
    const room = getActiveRoom(); if (!room || !isRoomOwner(room) || room.closed) return;
    openModal('최소 참석 인원 설정', '방을 만든 뒤에도 추천 기준을 설정할 수 있어요.', `<div class="field"><label for="updated-min-people">최소 참석 인원</label><input id="updated-min-people" type="number" min="1" max="32767" step="1" value="${room.minPeople}" required></div><div class="modal-note">현재 참여자는 ${room.members.length}명입니다. 최소 인원을 현재 참여자 수보다 높이면 추천 시간이 없을 수 있습니다. 이미 확정한 일정의 참석 인원이 새 기준보다 적으면 확정이 취소됩니다.</div>`, async () => {
      const minPeople = Number($('#updated-min-people', modal).value);
      if (!Number.isInteger(minPeople) || minPeople < 1 || minPeople > 32767) return showToast('최소 참석 인원은 1명부터 32,767명 사이의 정수로 입력해주세요.');
      if (room.maxPeople != null && minPeople > room.maxPeople) return showToast('최소 참석 인원은 최대 참석 인원을 넘을 수 없어요.');
      if (minPeople === Number(room.minPeople)) { closeModal(); return; }
      let confirmationCleared = false;
      if (cloudMode) {
        const { data, error } = await supabaseClient.rpc('set_room_min_attendees', { p_room_id: room.id, p_min_attendees: minPeople });
        if (error) return showToast(`최소 참석 인원을 바꾸지 못했어요: ${error.message}`);
        confirmationCleared = data === true;
        await loadCloudRooms(false);
      } else {
        confirmationCleared = Boolean(room.confirmed && room.confirmed.attendeeNames.length < minPeople);
        room.minPeople = minPeople;
        if (confirmationCleared) room.confirmed = null;
        save();
      }
      closeModal(); render();
      showToast(confirmationCleared ? '최소 참석 인원을 변경했고, 기존 확정 인원보다 높아 확정을 취소했어요.' : '최소 참석 인원을 변경했어요.');
    }, '변경하기');
  }

  function editMaxAttendeesModal() {
    const room = getActiveRoom(); if (!room || !isRoomOwner(room) || room.closed) return;
    openModal('최대 참석 인원 설정', '최대 인원을 비워두면 참여 인원을 제한하지 않아요.', `<div class="field"><label for="updated-max-people">최대 참석 인원</label><input id="updated-max-people" type="number" min="${Math.max(1, room.members.length, Number(room.minPeople || 1))}" max="32767" step="1" value="${room.maxPeople ?? ''}" placeholder="제한 없음"></div><div class="modal-note">현재 참여자는 ${room.members.length}명이며, 이미 참여한 사람을 내보내지 않도록 최대 인원은 현재 참여자 수와 최소 참석 인원보다 작게 설정할 수 없습니다.</div>`, async () => {
      const rawMax = $('#updated-max-people', modal).value.trim();
      const maxPeople = rawMax ? Number(rawMax) : null;
      if (maxPeople !== null && (!Number.isInteger(maxPeople) || maxPeople < Math.max(1, room.members.length, Number(room.minPeople || 1)) || maxPeople > 32767)) {
        return showToast(`최대 참석 인원은 ${Math.max(1, room.members.length, Number(room.minPeople || 1))}명부터 32,767명 사이의 정수로 입력해주세요.`);
      }
      if (maxPeople === (room.maxPeople ?? null)) { closeModal(); return; }
      if (cloudMode) {
        const { error } = await supabaseClient.rpc('set_room_max_attendees', { p_room_id: room.id, p_max_attendees: maxPeople });
        if (error) return showToast(`최대 참석 인원을 바꾸지 못했어요: ${error.message}`);
        await loadCloudRooms(false);
      } else {
        room.maxPeople = maxPeople;
        save();
      }
      closeModal(); render();
      showToast(maxPeople === null ? '최대 참석 인원 제한을 해제했어요.' : '최대 참석 인원을 변경했어요.');
    }, '변경하기');
  }

  function handleAction(action, target) {
    if (action === 'create-room') return createRoomModal();
    if (action === 'demo-room') return createDemoRoom();
    if (action === 'join-room') return joinModal();
    if (action === 'profile') return profileModal();
    if (action === 'auth-switch') { authMode = authMode === 'signin' ? 'signup' : 'signin'; return renderAuth(); }
    if (action === 'guest-login') return signInAsGuest(target);
    if (action === 'edit-min-attendees') return editMinAttendeesModal();
    if (action === 'edit-max-attendees') return editMaxAttendeesModal();
    if (action === 'logout') {
      if (cloudUser?.is_anonymous) {
        openModal('게스트 로그아웃', '게스트 계정은 로그인 방법이 연결되어 있지 않아요.', `<div class="modal-note">로그아웃하면 브라우저 데이터가 지워졌을 때 이 계정과 조율방을 복구할 수 없습니다.</div>`, async () => { const { error } = await supabaseClient.auth.signOut(); if (error) return showToast(error.message); closeModal(); }, '로그아웃');
        return;
      }
      closeModal(); return supabaseClient?.auth.signOut();
    }
    if (action === 'close-modal') return closeModal();
    if (action === 'modal-submit') return modal._submit?.();
    if (action === 'home') return setView('home');
    if (action === 'open-room') { activeRoomId = target.dataset.id; currentView = 'home'; render(); return; }
    if (action === 'copy-invite') return copyInvite(target.dataset.code);
    if (action === 'copy-invite-code') return copyInviteCode(target.dataset.code);
    if (action === 'shorten-invite-code') {
      const room = getActiveRoom();
      if (!room || !cloudMode || !isRoomOwner(room)) return showToast('방장만 초대 코드를 변경할 수 있어요.');
      (async () => {
        for (let attempt = 0; attempt < 5; attempt++) {
          const code = randomCode();
          const { data, error } = await supabaseClient.from('rooms').update({ invite_code: code }).eq('id', room.id).select('id').maybeSingle();
          if (!error) {
            if (!data) { showToast('초대 코드를 변경하지 못했어요. 방장 권한을 확인해주세요.'); return; }
            await loadCloudRooms(false);
            renderRoomDetail(room.id);
            showToast('초대 코드를 6자리로 변경했어요.');
            return;
          }
          if (error.code !== '23505') {
            showToast(`초대 코드를 변경하지 못했어요: ${error.message}`);
            return;
          }
        }
        showToast('새 코드를 만들지 못했어요. 잠시 후 다시 시도해주세요.');
      })();
      return;
    }
    if (action === 'join-current') { const room = getActiveRoom(); if (!room) return; joinModal(room.inviteCode); return; }
    if (action === 'toggle-required') return toggleRequired();
    if (action === 'rename-room') return renameRoomModal();
    if (action === 'close-room') {
      const room = getActiveRoom(); if (!room) return;
      openModal('조율방을 종료할까요?', '방을 종료하면 내 조율방 목록에서 숨겨집니다.', `<div class="modal-note">확정된 일정 정보는 그대로 보관되며, 진행 중인 응답 수정은 잠깁니다.</div>`, async () => {
        if (cloudMode) { const { error } = await supabaseClient.rpc('close_room', { p_room_id: room.id }); if (error) return showToast(`방을 종료하지 못했어요: ${error.message}`); await loadCloudRooms(false); }
        else { room.closed = true; save(); }
        closeModal(); activeRoomId = null; render(); showToast('조율방을 종료했어요.');
      }, '방 종료'); return;
    }
    if (action === 'leave-room') {
      const room = getActiveRoom(); if (!room) return;
      openModal('이 조율방 참여를 취소할까요?', '취소하면 이 방의 참여자와 응답 목록에서 나가게 됩니다.', `<div class="modal-note">다시 참여하려면 초대 링크나 코드를 받아야 해요.</div>`, async () => {
        if (cloudMode) { const { error } = await supabaseClient.rpc('leave_room', { p_room_id: room.id }); if (error) return showToast(`참여를 취소하지 못했어요: ${error.message}`); await loadCloudRooms(false); }
        else { room.members = room.members.filter(member => member.name !== profileName()); if (room.confirmed) room.confirmed = null; save(); }
        closeModal(); activeRoomId = null; render(); showToast('조율방 참여를 취소했어요.');
      }, '참여 취소'); return;
    }
    if (action === 'cancel-confirmation') {
      const room = getActiveRoom(); if (!room || !isRoomOwner(room)) return;
      openModal('확정된 시간을 취소할까요?', '취소 후 다른 추천 시간으로 다시 확정할 수 있어요.', '', async () => {
        if (cloudMode) { const { error } = await supabaseClient.rpc('cancel_room_confirmation', { p_room_id: room.id }); if (error) return showToast(`확정을 취소하지 못했어요: ${error.message}`); await loadCloudRooms(false); }
        else room.confirmed = null;
        save(); closeModal(); renderRoomDetail(room.id); showToast('확정된 시간을 취소했어요.');
      }, '확정 취소'); return;
    }
    if (action === 'toggle-slot') {
      setSlotSelection(target, !target.classList.contains('selected')); return;
    }
    if (action === 'select-all' || action === 'clear-all') {
      const room = getActiveRoom(), member = getCurrentMember(room); if (!room || !member) return;
      const draft = getDraft(room, member), all = Array.from({ length: rangeEndIndex(room) - rangeStartIndex(room) }, (_, i) => rangeStartIndex(room) + i);
      roomDates(room).forEach(date => { draft[date] = action === 'select-all' ? [...all] : []; });
      renderRoomDetail(room.id); return;
    }
    if (action === 'save-availability') {
      const room = getActiveRoom(), member = getCurrentMember(room); if (!room || !member) return;
      const draft = structuredClone(getDraft(room, member));
      if (cloudMode) {
        (async () => {
          const { error } = await supabaseClient.rpc('set_room_availability', { p_room_id: room.id, p_availability: draft });
          if (error) return showToast(`시간을 저장하지 못했어요: ${error.message}`);
          await loadCloudRooms(false); renderRoomDetail(room.id); showToast('가능 시간을 저장했어요.');
        })();
        return;
      }
      member.availability = draft; member.respondedAt = new Date().toISOString(); save(); renderRoomDetail(room.id); showToast('가능 시간을 저장했어요.'); return;
    }
    if (action === 'confirm-time') {
      const room = getActiveRoom(); if (!room || !isRoomOwner(room)) return showToast('방장만 일정을 확정할 수 있어요.');
      const start = Number(target.dataset.start), date = target.dataset.date;
      const item = getRecommendations(room).list.find(candidate => candidate.date === date && candidate.start === start);
      if (!item) return showToast('추천 시간이 변경됐어요.');
      const wasConfirmed = Boolean(room.confirmed);
      openModal(wasConfirmed ? '확정 시간을 변경할까요?' : '이 시간으로 약속을 확정할까요?', '참여자에게 공유할 확정 일정을 확인해주세요.', `<div class="confirm-banner"><span>선택한 시간</span><strong>${safe(formatDate(date))} · ${hourLabel(start)} 시작</strong><small>${room.duration}분 · 참석 가능 ${item.attending.length}명</small></div><div class="helper">${item.attending.map(member => safe(member.name)).join(', ')}님이 참석할 수 있어요.</div>`, async () => {
        if (cloudMode) { const { error } = await supabaseClient.rpc('confirm_room', { p_room_id: room.id, p_meeting_date: date, p_start_hour: start }); if (error) return showToast(`일정을 확정하지 못했어요: ${error.message}`); await loadCloudRooms(false); }
        else room.confirmed = { date, start, attendeeNames: item.attending.map(member => member.name), confirmedAt: new Date().toISOString() };
        save(); closeModal(); renderRoomDetail(room.id); showToast(wasConfirmed ? '확정 시간을 변경했어요.' : '약속 시간을 확정했어요.');
      }, '일정 확정'); return;
    }
  }

  document.addEventListener('pointerdown', event => {
    if (event.pointerType === 'touch') return;
    const slotButton = event.target.closest('.slot-cell');
    if (!slotButton || event.button !== 0) return;
    event.preventDefault();
    draggingSlots = true;
    dragPointerId = event.pointerId;
    dragSelection = !slotButton.classList.contains('selected');
    lastDraggedSlot = slotButton;
    setSlotSelection(slotButton, dragSelection);
  });
  document.addEventListener('pointermove', event => {
    if (!draggingSlots || event.pointerId !== dragPointerId) return;
    const slotButton = document.elementFromPoint(event.clientX, event.clientY)?.closest('.slot-cell');
    if (!slotButton || slotButton === lastDraggedSlot) return;
    lastDraggedSlot = slotButton;
    setSlotSelection(slotButton, dragSelection);
  });
  const endSlotDrag = event => {
    if (event.pointerId !== dragPointerId) return;
    if (!draggingSlots) return;
    draggingSlots = false;
    dragPointerId = null;
    suppressSlotClick = lastDraggedSlot;
    setTimeout(() => { suppressSlotClick = null; lastDraggedSlot = null; }, 0);
  };
  document.addEventListener('pointerup', endSlotDrag);
  document.addEventListener('pointercancel', endSlotDrag);
  document.addEventListener('click', (event) => {
    const slotButton = event.target.closest('.slot-cell');
    if (slotButton && event.detail > 0 && slotButton === suppressSlotClick) { event.preventDefault(); suppressSlotClick = null; return; }
    const actionTarget = event.target.closest('[data-action]');
    if (actionTarget) { event.preventDefault(); handleAction(actionTarget.dataset.action, actionTarget); return; }
    const nav = event.target.closest('[data-view]'); if (nav) setView(nav.dataset.view);
  });
  document.addEventListener('keydown', (event) => {
    const card = event.target.closest('.room-card');
    if (card && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); activeRoomId = card.dataset.id; render(); }
    if (event.key === 'Escape' && !modalLayer.hidden) closeModal();
  });
  modalLayer.addEventListener('click', event => { if (event.target === modalLayer) closeModal(); });
  $('#account-button').addEventListener('click', profileModal);
  $('#profile-mini').addEventListener('click', profileModal);
  if (cloudMode) {
    renderAuth();
    supabaseClient.auth.onAuthStateChange((_event, session) => queueMicrotask(() => activateCloudSession(session)));
    supabaseClient.auth.getSession().then(({ data, error }) => {
      if (error) { renderAuth(authErrorMessage(error)); return; }
      activateCloudSession(data.session);
    });
  } else if (cloudConfigStarted) {
    renderAuth('supabase-config.js의 URL과 publishable/anon key, 인터넷 연결을 확인해주세요.');
  } else {
    authScreen.hidden = true;
    appShell.hidden = false;
    render();
    const invite = new URLSearchParams(location.search).get('invite');
    if (invite) joinModal(invite.toUpperCase());
  }
})();
