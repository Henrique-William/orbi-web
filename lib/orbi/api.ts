/*
 * Orbi Portal — conexão com a Orbi API real (mesmos dados do app Android).
 *
 * O que a API oferece hoje (sem nenhuma alteração nela):
 *   POST /api/auth/login · GET /api/route · GET /api/deliveries/route/{id} · GET /api/user (ADMIN)
 *   PATCH /api/route/{id}/assign-driver · PATCH /api/route/{id}/cancel · DELETE /api/route/{id}
 *   POST /api/route/optimize (usa a cota do OpenRouteService)
 */
import { CONFIG, autoRefreshSeconds, saveAutoRefresh } from './config';
import { esc, hhmm, rel, fmtMin, fmtDurationSec, plural, pct, uid, TERMINAL, STOP_STATUS, type Check } from './format';

const TOKEN_KEY = 'orbi-api-sessao';
const NOTIF_KEY = 'orbi-api-notificacoes';
const GOALS_KEY = 'orbi-api-metas';
const COMPANY_KEY = 'orbi-api-empresa';
const DRIVER_META_KEY = 'orbi-api-motoristas-meta';
const SNAP_KEY = 'orbi-api-ultimo-estado';

const DEFAULT_COMPANY = {
  id: 1,
  name: CONFIG.companyName,
  cnpj: '00.000.000/0001-00',
  address: 'Av. Francisco Glicério, 900, Centro, Campinas - SP, CEP 13012-000',
  depot: 'Av. Francisco Glicério, 900, Centro, Campinas - SP, CEP 13012-000',
  cep: '13012-000',
  street: 'Av. Francisco Glicério',
  number: '900',
  district: 'Centro',
  city: 'Campinas',
  state: 'SP',
  lat: -22.9056,
  lng: -47.0608
};

type ApiError = Error & { status?: number; data?: any; network?: boolean; restricted?: boolean };

export function enableApi(P: any) {
  P.API = true;
  // recursos que a API atual ainda não tem ficam escondidos no portal
  P.features = { chat: false, priority: false, sos: false, vehicle: false, reviews: false, comments: false, liveGps: false, createDriver: true, companyEdit: true, punctuality: false };

  // -------------------------------------------------------------------------
  // Sessão (token JWT da API; nunca guardamos a senha)
  // -------------------------------------------------------------------------
  function readSession() {
    try {
      const s = JSON.parse(sessionStorage.getItem(TOKEN_KEY) || 'null');
      if (s && s.exp * 1000 <= Date.now()) { sessionStorage.removeItem(TOKEN_KEY); stopPolling(); P.sessionExpired = true; return null; } // token vencido
      return s;
    } catch { return null; }
  }
  function writeSession(s: any) { try { if (s) sessionStorage.setItem(TOKEN_KEY, JSON.stringify(s)); else sessionStorage.removeItem(TOKEN_KEY); } catch { /* ignora */ } }
  function decodeJwt(t: string) {
    try { let p = t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'); p += '='.repeat((4 - (p.length % 4)) % 4); return JSON.parse(decodeURIComponent(escape(atob(p)))); } catch { return null; }
  }
  P.session = () => { const s = readSession(); return s ? { userId: s.userId } : null; };
  P.setSession = (v: any) => { if (!v) { writeSession(null); stopPolling(); P.sync.last = null; P.emit(); } };
  P.me = () => { const s = readSession(); return s ? { id: s.userId, name: s.name, email: s.email, role: 'ADMIN', title: 'Gestor', company: (P.S && P.S.company && P.S.company.name) || CONFIG.companyName } : null; };
  P.sessionExpiresIn = () => { const s = readSession(); return s ? Math.round((s.exp * 1000 - Date.now()) / 1000) : 0; };

  // -------------------------------------------------------------------------
  // HTTP
  // -------------------------------------------------------------------------
  P.sync = { state: 'idle', last: null, error: null, waking: false, flash: false };
  function setSyncState(state: string, error?: string) { P.sync.state = state; P.sync.error = error || null; P.emit(); }

  async function request(method: string, path: string, body?: any, opts: any = {}): Promise<any> {
    const s = readSession();
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (s && !opts.noAuth) headers.Authorization = 'Bearer ' + s.token;
    const attempts = opts.retries == null ? 3 : opts.retries;
    let lastErr: ApiError | null = null;
    for (let i = 0; i < attempts; i++) {
      let res: Response;
      try {
        const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), opts.timeout || 60000);
        res = await fetch(CONFIG.apiBase + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: ctrl.signal });
        clearTimeout(t);
      } catch {
        lastErr = new Error('Sem conexão com o servidor'); lastErr.network = true;
        P.sync.waking = true; setSyncState('waking');
        await new Promise(r => setTimeout(r, 2500 * (i + 1)));
        continue;
      }
      // o Render gratuito "dorme": as primeiras chamadas podem falhar com 502/503/504 enquanto ele acorda
      if ([502, 503, 504].includes(res.status) && i < attempts - 1) { P.sync.waking = true; setSyncState('waking'); await new Promise(r => setTimeout(r, 4000 * (i + 1))); continue; }
      P.sync.waking = false;
      if (res.status === 401 && !opts.noAuth) { writeSession(null); stopPolling(); P.sessionExpired = true; P.emit(); const e: ApiError = new Error('Sua sessão expirou. Entre novamente.'); e.status = 401; throw e; }
      const text = await res.text();
      let data: any = null; if (text) { try { data = JSON.parse(text); } catch { data = text; } }
      if (!res.ok) { const e: ApiError = new Error(apiMessage(res.status, data)); e.status = res.status; e.data = data; throw e; }
      return data;
    }
    throw lastErr || new Error('Falha na comunicação com a API');
  }
  function apiMessage(status: number, data: any) {
    if (status === 401) return 'E-mail/usuário ou senha incorretos.';
    const m = data && typeof data === 'object' ? (data.message || data.error || data.detail) : null;
    if (m && m !== 'Bad Request' && m !== 'Forbidden') return m;
    return ({ 400: 'A API recusou a operação.', 403: 'Sua conta não tem permissão para isso.', 404: 'Item não encontrado na API.', 422: 'Dados inválidos.', 500: 'Erro interno na API.' } as any)[status] || `A API respondeu com erro ${status}.`;
  }
  P.apiRequest = request;

  // -------------------------------------------------------------------------
  // Login: só contas com papel ADMIN entram
  // -------------------------------------------------------------------------
  P.apiLogin = async (email: string, password: string) => {
    const res = await request('POST', '/auth/login', { email, password }, { noAuth: true, retries: 3 });
    const token = res && res.accessToken;
    const payload = token && decodeJwt(token);
    if (!payload) throw new Error('Resposta de login inesperada da API.');
    const scopes = String(payload.scope || '').split(/\s+/);
    if (!scopes.includes('ADMIN')) { const e: ApiError = new Error('restrito'); e.restricted = true; throw e; }
    const exp = payload.exp || Math.floor(Date.now() / 1000) + (res.expiresIn || 1440);
    writeSession({ token, userId: payload.sub, exp, name: email.split('@')[0], email });
    try {
      const u = await request('GET', '/user/' + encodeURIComponent(payload.sub), undefined, { retries: 1 });
      if (u && u.name) { const s = readSession(); s.name = u.name; s.email = u.email || email; writeSession(s); }
      if (u && u.company) applyCompanyFromApi(u.company);
    } catch { /* nome é opcional */ }
    try {
      const co = await request('GET', '/company/me', undefined, { retries: 1 });
      if (co) applyCompanyFromApi(co);
    } catch { /* fallback local caso backend ainda não tenha endpoint /company/me implantado */ }
    P.sessionExpired = false;
    await P.syncNow(true);
    startPolling();
  };

  // -------------------------------------------------------------------------
  // Conversão: formato da API -> formato usado pelas páginas do portal
  // -------------------------------------------------------------------------
  const RS: Record<string, string> = { CREATED: 'CREATED', ASSIGNED: 'ASSIGNED', IN_PROGRESS: 'IN_PROGRESS', COMPLETED: 'COMPLETED', CANCELLED: 'CANCELLED' };
  const DS: Record<string, string> = { TO_BE_DELIVERED: 'PENDING', IN_TRANSIT: 'IN_TRANSIT', OUT_FOR_DELIVERY: 'IN_TRANSIT', DELIVERED: 'COMPLETED', SKIPPED: 'SKIPPED', CANCELLED: 'CANCELLED' };
  const iso = (v: any) => (v ? (/[zZ]|[+-]\d\d:?\d\d$/.test(v) ? v : v + (CONFIG.apiTimesUtc === false ? '' : 'Z')) : null);
  const code = (id: any) => 'RT-' + String(id).padStart(3, '0');
  function loadDriverMeta(): Record<string, any> {
    try { return JSON.parse(localStorage.getItem(DRIVER_META_KEY) || '{}') || {}; } catch { return {}; }
  }
  function saveDriverMeta(meta: Record<string, any>) {
    try { localStorage.setItem(DRIVER_META_KEY, JSON.stringify(meta)); } catch { /* ignora */ }
  }
  function stopFrom(d: any, route: any, idx?: number, totalCount?: number) {
    const st = DS[d.status] || 'PENDING';
    const at = d.deliveredAt || (['SKIPPED', 'CANCELLED'].includes(st) ? (d.pickedUpAt || route.finalizedAt || null) : null);
    const hasEndpoints = (totalCount || 0) >= 3;
    const isPickup = hasEndpoints && idx === 0;
    const isReturn = hasEndpoints && idx === (totalCount! - 1);
    const isDelivery = !isPickup && !isReturn;
    const deliveryOrder = isDelivery ? (hasEndpoints ? idx! : (idx != null ? idx + 1 : d.order)) : null;
    const badgeLabel = isPickup ? 'P' : isReturn ? 'C' : String(deliveryOrder || d.order || 1);
    const recipient = isPickup
      ? 'Ponto de Partida · Retirada'
      : isReturn
        ? 'Ponto de Chegada · Retorno'
        : (d.recipientEmail || 'Destinatário');

    let originalOrder = d.originalOrder != null ? Number(d.originalOrder) : null;
    if (originalOrder == null && route && typeof window !== 'undefined') {
      try {
        const stored = sessionStorage.getItem(`orbi_orig_order_${route.id}`) ||
          sessionStorage.getItem(`orbi_orig_order_${route.code}`) ||
          (route.name ? sessionStorage.getItem(`orbi_orig_order_${route.name}`) : null) ||
          sessionStorage.getItem('orbi_last_orig_order');
        if (stored) {
          const mapList: any[] = JSON.parse(stored);
          const match = mapList.find(m =>
            (m.address && d.address && m.address.trim().toLowerCase() === d.address.trim().toLowerCase()) ||
            (isFinite(Number(m.lat)) && isFinite(Number(d.latitude)) && Math.abs(Number(m.lat) - Number(d.latitude)) < 1e-4 && Math.abs(Number(m.lng) - Number(d.longitude)) < 1e-4)
          );
          if (match && match.originalIndex != null) {
            originalOrder = Number(match.originalIndex);
          }
        }
      } catch { /* ignora */ }
    }

    return {
      id: 'd' + d.id, apiId: d.id, order: d.order,
      originalOrder,
      isPickup, isReturn, isDelivery,
      pointRole: isPickup ? 'PICKUP' : isReturn ? 'RETURN' : 'DELIVERY',
      deliveryOrder, badgeLabel,
      rawStatus: d.status, status: st,
      recipient, phone: '', street: d.address || 'Endereço não informado', number: '', district: '', city: '',
      lat: Number(d.latitude), lng: Number(d.longitude), x: 0, y: 0,
      reason: ['SKIPPED', 'CANCELLED'].includes(st) ? (d.details || null) : null,
      details: d.details || null, at: iso(at), pickedUpAt: iso(d.pickedUpAt), deliveredAt: iso(d.deliveredAt),
      proof: null, packages: [{ desc: isPickup ? 'Retirada' : isReturn ? 'Retorno' : (d.details && st === 'COMPLETED' ? d.details : 'Entrega'), weight: 0 }]
    };
  }
  function routeFrom(r: any, deliveries: any[]) {
    const drv = r.driverId && typeof r.driverId === 'object' ? r.driverId : null;
    const sorted = (deliveries || []).slice().sort((a, b) => a.order - b.order);
    const stops = sorted.map((d, idx) => stopFrom(d, r, idx, sorted.length));
    const firstPick = stops.map(s => s.pickedUpAt).filter(Boolean).sort()[0] || null;
    const created = iso(r.createdAt);
    const routeCode = r.name && String(r.name).trim() ? String(r.name).trim() : code(r.id);
    const estSec = r.estimatedDurationSeconds ?? r.durationSeconds ?? r.estimatedDuration ?? null;
    const compSec = r.completedDurationSeconds ?? r.actualDurationSeconds ?? r.completedDuration ?? null;
    return {
      id: String(r.id), apiId: r.id, name: r.name || null, code: routeCode, driverId: drv ? drv.userId : null, driverName: r.driverName || (drv && drv.driverName) || null,
      status: RS[r.status] || r.status, window: created ? `Criada em ${new Date(created).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })} às ${new Date(created).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}` : '—',
      createdAt: created, assignedAt: iso(r.assignedAt), startedAt: r.status === 'IN_PROGRESS' || r.status === 'COMPLETED' ? (firstPick || iso(r.assignedAt)) : null, finishedAt: iso(r.finalizedAt),
      apiDistance: r.totalDistance || 0, apiCost: r.totalCost || 0,
      estimatedDurationSeconds: estSec != null && Number(estSec) > 0 ? Number(estSec) : null,
      completedDurationSeconds: compSec != null && Number(compSec) >= 0 ? Number(compSec) : null,
      stops, priority: null
    };
  }
  function usersFrom(list: any[], routes: any[]) {
    const users: any[] = [];
    const seen = new Set();
    const dMeta = loadDriverMeta();
    (list || []).forEach(u => {
      const roles = (u.role || u.roles || []).map((x: any) => x && (x.name || x)).filter(Boolean);
      const m = dMeta[u.id] || (u.email && dMeta[String(u.email).toLowerCase()]) || null;
      const role = roles.includes('ADMIN') ? 'ADMIN' : (roles.includes('DRIVER') || (m && m.role === 'DRIVER')) ? 'DRIVER' : 'BASIC';
      if (role === 'DRIVER' && !roles.includes('DRIVER')) roles.push('DRIVER');
      users.push({
        id: u.id,
        name: u.name || (m && m.name) || 'Usuário',
        email: u.email || (m && m.email) || '',
        role,
        roles,
        phone: u.phone || (m && m.phone) || '',
        cnh: u.cnh || (m && m.cnh) || '',
        since: iso(u.createdAt),
        rating: 0,
        ratingsCount: 0,
        vehicle: (m && m.vehicle) || '—',
        vehicleInfo: (m && m.vehicleInfo) || undefined,
        title: role === 'ADMIN' ? 'Gestor' : ''
      });
      seen.add(u.id);
    });
    // motoristas que aparecem nas rotas (traz telefone; inclui quem não veio na listagem)
    (routes || []).forEach(r => {
      const d = r.driverId && typeof r.driverId === 'object' ? r.driverId : null;
      if (!d) return;
      const ex = users.find(u => u.id === d.userId);
      if (ex) { ex.role = 'DRIVER'; ex.phone = d.phone || ex.phone; ex.cnh = d.cnh || ex.cnh; if (!ex.name) ex.name = d.driverName; }
      else if (!seen.has(d.userId)) {
        const m = dMeta[d.userId] || null;
        users.push({ id: d.userId, name: d.driverName || (m && m.name) || 'Motorista', email: (m && m.email) || '', role: 'DRIVER', phone: d.phone || (m && m.phone) || '', cnh: d.cnh || (m && m.cnh) || '', since: iso(d.profileCreatedAt), rating: 0, ratingsCount: 0, vehicle: (m && m.vehicle) || '—', vehicleInfo: (m && m.vehicleInfo) || undefined });
        seen.add(d.userId);
      }
    });
    const me = P.me();
    if (me && !users.some(u => u.id === me.id)) users.push({ id: me.id, name: me.name, email: me.email, role: 'ADMIN', title: 'Gestor' });
    return users;
  }
  function loadGoals() { try { return JSON.parse(localStorage.getItem(GOALS_KEY) || 'null') || { successRate: 92, onTime: 90 }; } catch { return { successRate: 92, onTime: 90 }; } }
  function loadCompany() {
    try {
      const saved = JSON.parse(localStorage.getItem(COMPANY_KEY) || 'null');
      return Object.assign({}, DEFAULT_COMPANY, saved || {}, { goals: loadGoals(), fleetInsurance: {} });
    } catch {
      return Object.assign({}, DEFAULT_COMPANY, { goals: loadGoals(), fleetInsurance: {} });
    }
  }
  function saveCompanyLocal(c: any) {
    try {
      const { goals: _g, fleetInsurance: _fi, ...rest } = c || {};
      localStorage.setItem(COMPANY_KEY, JSON.stringify(rest));
    } catch { /* ignora */ }
  }
  function applyCompanyFromApi(apiCo: any) {
    if (!apiCo || typeof apiCo !== 'object') return;
    const addr = apiCo.address || [
      apiCo.street ? `${apiCo.street}${apiCo.number ? ', ' + apiCo.number : ''}` : '',
      apiCo.district || '',
      apiCo.city ? `${apiCo.city}${apiCo.state ? ' - ' + apiCo.state : ''}` : '',
      apiCo.cep ? `CEP ${apiCo.cep}` : ''
    ].filter(Boolean).join(', ') || P.S.company.address || DEFAULT_COMPANY.address;

    P.S.company = Object.assign({}, P.S.company, {
      id: apiCo.id ?? P.S.company.id,
      name: apiCo.name || P.S.company.name || DEFAULT_COMPANY.name,
      cnpj: apiCo.cnpj || P.S.company.cnpj || DEFAULT_COMPANY.cnpj,
      address: addr,
      depot: addr,
      cep: apiCo.cep ?? P.S.company.cep ?? DEFAULT_COMPANY.cep,
      street: apiCo.street ?? P.S.company.street ?? DEFAULT_COMPANY.street,
      number: apiCo.number ?? P.S.company.number ?? DEFAULT_COMPANY.number,
      district: apiCo.district ?? P.S.company.district ?? DEFAULT_COMPANY.district,
      city: apiCo.city ?? P.S.company.city ?? DEFAULT_COMPANY.city,
      state: apiCo.state ?? P.S.company.state ?? DEFAULT_COMPANY.state,
      lat: apiCo.latitude != null ? Number(apiCo.latitude) : (apiCo.lat != null ? Number(apiCo.lat) : P.S.company.lat),
      lng: apiCo.longitude != null ? Number(apiCo.longitude) : (apiCo.lng != null ? Number(apiCo.lng) : P.S.company.lng)
    });
    saveCompanyLocal(P.S.company);
  }
  function loadNotifs() { try { return JSON.parse(localStorage.getItem(NOTIF_KEY) || '[]'); } catch { return []; } }
  function saveNotifs(n: any[]) { try { localStorage.setItem(NOTIF_KEY, JSON.stringify(n.slice(0, 80))); } catch { /* ignora */ } }

  P.S = { version: 1, users: [], routes: [], chats: {}, chatRead: {}, incidents: [], notifications: loadNotifs(), reviews: [], company: loadCompany(), routeCounter: 0 };
  P.reload = () => { };
  P.mutate = (fn: any) => { const out = fn(P.S); P.emit(); return out; };
  P.resetDemo = () => { };

  // -------------------------------------------------------------------------
  // Sincronização periódica (o app grava na API; o portal lê a cada N segundos)
  // -------------------------------------------------------------------------
  let timer: any = null, running: Promise<void> | null = null, lastSig = '', polls = 0, muteToasts = false;
  const finishedCache: Record<string, any> = {};
  // uma sincronização por vez; se uma ação pedir dados novos durante outra, espera e roda de novo
  P.syncNow = async (force?: boolean): Promise<void> => {
    if (running) { const cur = running; await cur.catch(() => { }); if (!force) return; if (running && running !== cur) return running; }
    if (!readSession()) return;
    running = doSync(force);
    try { await running; } finally { running = null; }
  };
  async function doSync(force?: boolean) {
    setSyncState(P.sync.last ? 'syncing' : 'loading');
    try {
      const routes = await request('GET', '/route');
      let users = null;
      if (force || polls % 6 === 0 || !P.S.users.length) {
        try { const u = await request('GET', '/user?page=0&pageSize=200', undefined, { retries: 1 }); users = u && u.users; } catch { users = null; }
        try {
          const co = await request('GET', '/company/me', undefined, { retries: 1 });
          if (co) applyCompanyFromApi(co);
        } catch {
          const s = readSession();
          if (s && s.userId) {
            try {
              const meUser = await request('GET', '/user/' + encodeURIComponent(s.userId), undefined, { retries: 1 });
              if (meUser && meUser.company) applyCompanyFromApi(meUser.company);
            } catch { /* ignora */ }
          }
        }
      }
      // entregas: rotas ativas a cada ciclo; finalizadas só uma vez
      const list = Array.isArray(routes) ? routes : [];
      const out: any[] = [];
      const queue = list.slice();
      const worker = async () => {
        while (queue.length) {
          const r = queue.shift();
          const done = ['COMPLETED', 'CANCELLED'].includes(r.status);
          const key = r.id + ':' + r.status + ':' + (r.finalizedAt || '');
          let ds;
          if (done && finishedCache[r.id] && finishedCache[r.id].key === key && !force) ds = finishedCache[r.id].ds;
          else { ds = await request('GET', '/deliveries/route/' + r.id, undefined, { retries: 2 }); if (done) finishedCache[r.id] = { key, ds }; }
          out.push(routeFrom(r, ds));
        }
      };
      await Promise.all([worker(), worker(), worker(), worker()]);
      out.sort((a, b) => b.apiId - a.apiId);
      const prev = P.S.routes;
      P.S.routes = out;
      if (users) P.S.users = usersFrom(users, list);
      else P.S.users = usersFrom(P.S.users.map((u: any) => ({ id: u.id, name: u.name, email: u.email, createdAt: u.since, role: (u.roles || [u.role]).map((n: any) => ({ name: n })) })), list);
      P.S.routeCounter = out.length ? Math.max(...out.map(r => r.apiId)) + 1 : 1;
      if (prev.length || P.sync.last) diffAndNotify(prev, out);
      else rememberSnapshot(out);
      const hadData = !!P.sync.last;
      P.sync.last = new Date().toISOString(); polls++;
      const sig = JSON.stringify(out.map(r => [r.id, r.code, r.status, r.driverId, r.estimatedDurationSeconds, r.completedDurationSeconds, r.stops.map((s: any) => s.rawStatus + (s.details || ''))])) + '|' + P.S.users.length;
      if (sig !== lastSig) { if (lastSig && hadData) { P.sync.flash = true; setTimeout(() => { P.sync.flash = false; P.emit(); }, 2500); } lastSig = sig; }
      setSyncState('ok');
    } catch (e: any) {
      setSyncState(e.status === 401 ? 'idle' : 'error', e.message);
    }
  }
  // Atualização automática só se o gestor ligar (Configurações → Conexão). Por padrão é manual:
  // cada consulta ao /api/route também busca as entregas de cada rota ativa, então evitamos chamadas à toa.
  function startPolling() {
    stopPolling();
    const every = autoRefreshSeconds();
    if (!every) return;
    const tick = () => { P.syncNow(); timer = setTimeout(tick, Math.max(every, document.hidden ? 120 : every) * 1000); };
    timer = setTimeout(tick, every * 1000);
  }
  function stopPolling() { if (timer) clearTimeout(timer); timer = null; }
  P.startPolling = startPolling;
  P.isPolling = () => !!timer || !autoRefreshSeconds();
  P.autoRefresh = () => autoRefreshSeconds();
  P.setAutoRefresh = (seconds: number) => { saveAutoRefresh(seconds); if (readSession()) startPolling(); P.emit(); };
  /** Botão "Atualizar": busca rotas e entregas agora (entregas de rotas já finalizadas vêm do cache). */
  P.refresh = async () => { await P.syncNow(); if (P.sync.state === 'ok') P.toast('Dados atualizados', 'refresh'); };
  P.stopPolling = stopPolling;
  // ao voltar para a aba, atualiza na hora (só no modo automático)
  document.addEventListener('visibilitychange', () => { if (!document.hidden && autoRefreshSeconds() && readSession() && P.sync.last) { P.syncNow(); startPolling(); } });

  // notificações locais geradas a partir do que mudou na API (ex.: motorista entregou pelo app)
  function rememberSnapshot(routes: any[]) {
    try { localStorage.setItem(SNAP_KEY, JSON.stringify(routes.map(r => ({ id: r.id, s: r.status, d: r.driverId, st: r.stops.map((x: any) => [x.id, x.rawStatus]) })))); } catch { /* ignora */ }
  }
  function diffAndNotify(prevRoutes: any[], routes: any[]) {
    let prev = prevRoutes;
    if (!prev.length) { try { prev = JSON.parse(localStorage.getItem(SNAP_KEY) || '[]').map((r: any) => ({ id: r.id, status: r.s, driverId: r.d, stops: r.st.map((x: any) => ({ id: x[0], rawStatus: x[1] })) })); } catch { prev = []; } }
    const me = P.me(); if (!me) return;
    const pm = new Map(prev.map(r => [r.id, r]));
    const news: any[] = [];
    const add = (title: string, text: string, rid: any, toastIt: boolean) => news.push({ id: uid('n'), userId: me.id, title, text, at: new Date().toISOString(), read: false, link: '/routes/' + rid, toast: toastIt });
    routes.forEach(r => {
      const o: any = pm.get(r.id);
      const dn = (P.S.users.find((u: any) => u.id === r.driverId) || {}).name || r.driverName || 'O motorista';
      if (!o) { if (prev.length) add('Nova rota na API', `${r.code} com ${r.stops.length} paradas.`, r.id, true); return; }
      if (o.status !== r.status) {
        const msg = ({ IN_PROGRESS: `${dn} iniciou a rota ${r.code}.`, COMPLETED: `${dn} concluiu a rota ${r.code}.`, CANCELLED: `A rota ${r.code} foi cancelada.`, ASSIGNED: `${r.code} foi atribuída a ${dn}.` } as any)[r.status];
        if (msg) add(r.status === 'COMPLETED' ? 'Rota concluída' : r.status === 'CANCELLED' ? 'Rota cancelada' : 'Rota atualizada', msg, r.id, true);
      }
      const os = new Map((o.stops || []).map((s: any) => [s.id, s.rawStatus]));
      r.stops.forEach((s: any, i: number) => {
        const before = os.get(s.id);
        if (before && before !== s.rawStatus) {
          const n = `#${String(i + 1).padStart(2, '0')}`;
          if (s.status === 'COMPLETED') add('Entrega concluída', `${dn} entregou a parada ${n} da ${r.code}.`, r.id, true);
          else if (s.status === 'SKIPPED') add('Parada pulada', `${dn} pulou a parada ${n} da ${r.code}${s.reason ? ': ' + s.reason : ''}.`, r.id, true);
          else if (s.status === 'CANCELLED' && r.status !== 'CANCELLED') add('Entrega cancelada', `${dn} cancelou a parada ${n} da ${r.code}${s.reason ? ': ' + s.reason : ''}.`, r.id, true);
          else if (s.status === 'IN_TRANSIT' && before === 'TO_BE_DELIVERED') add('A caminho', `${dn} saiu para a parada ${n} da ${r.code}.`, r.id, false);
        }
      });
    });
    if (news.length) {
      P.S.notifications = news.concat(P.S.notifications).slice(0, 80);
      saveNotifs(P.S.notifications);
      if (!muteToasts) news.filter(n => n.toast).slice(0, 3).forEach(n => P.toast(n.text, 'refresh'));
    }
    rememberSnapshot(routes);
  }

  // -------------------------------------------------------------------------
  // Regras adaptadas aos dados reais
  // -------------------------------------------------------------------------
  const R = 6371;
  function hav(a: any, b: any) { const dLa = ((b.lat - a.lat) * Math.PI) / 180, dLo = ((b.lng - a.lng) * Math.PI) / 180; const x = Math.sin(dLa / 2) ** 2 + Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLo / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(x)); }
  P.geoKm = (stops: any[]) => { let k = 0; for (let i = 1; i < stops.length; i++) if (isFinite(stops[i].lat) && isFinite(stops[i - 1].lat)) k += hav(stops[i - 1], stops[i]); return k * 1.3; }; // 1,3 = fator de ruas sobre a linha reta
  const FUEL_PRICE_BRL = 6.10;
  const KM_PER_LITER = 9.5;
  const IDLE_LITERS_PER_HOUR = 0.85;

  P.routeInfo = (r: any) => {
    const allStops = r.stops || [];
    const deliveryStops = allStops.filter((s: any) => !s.isPickup && !s.isReturn);
    const effectiveStops = deliveryStops.length > 0 ? deliveryStops : allStops;
    const total = effectiveStops.length;
    const c = (k: string) => effectiveStops.filter((s: any) => s.status === k).length;
    const done = c('COMPLETED'), skipped = c('SKIPPED'), cancelled = c('CANCELLED');
    const handled = done + skipped + cancelled;
    const rawDist = r.apiDistance > 0 ? Number(r.apiDistance) : 0;
    const km = rawDist > 0 ? rawDist : P.geoKm(allStops);

    const pickup = allStops.find((s: any) => s.isPickup);
    const ret = allStops.find((s: any) => s.isReturn);
    const deliveriesSorted = deliveryStops.slice().sort((a: any, b: any) => {
      const orderA = a.originalOrder != null ? Number(a.originalOrder) : (a.deliveryOrder ?? 0);
      const orderB = b.originalOrder != null ? Number(b.originalOrder) : (b.deliveryOrder ?? 0);
      return orderA - orderB;
    });
    const preOptStops: any[] = [];
    if (pickup) preOptStops.push(pickup);
    preOptStops.push(...deliveriesSorted);
    if (ret) preOptStops.push(ret);
    const preOptKm = preOptStops.length >= 2 ? P.geoKm(preOptStops) : km;
    const baselineKm = preOptKm > km ? preOptKm : km;
    const savedKm = Math.max(0, baselineKm - km);
    const savedKmPct = baselineKm > 0 ? Math.round((savedKm / baselineKm) * 100) : 0;

    const fallbackEstMinutes = Math.max(1, Math.round((km / 28) * 60 + total * 4));
    const estimatedDurationSeconds = r.estimatedDurationSeconds != null && r.estimatedDurationSeconds > 0
      ? Number(r.estimatedDurationSeconds)
      : fallbackEstMinutes * 60;
    const estimatedMinutes = Math.max(1, Math.round(estimatedDurationSeconds / 60));

    const isCompleted = r.status === 'COMPLETED';
    let completedDurationSeconds: number | null = null;
    if (isCompleted) {
      if (r.completedDurationSeconds != null && Number(r.completedDurationSeconds) >= 0) {
        completedDurationSeconds = Number(r.completedDurationSeconds);
      } else if (r.startedAt && r.finishedAt && Date.parse(r.finishedAt) > Date.parse(r.startedAt)) {
        completedDurationSeconds = Math.max(1, Math.round((Date.parse(r.finishedAt) - Date.parse(r.startedAt)) / 1000));
      }
    }
    const completedMinutes = completedDurationSeconds != null ? Math.max(1, Math.round(completedDurationSeconds / 60)) : null;
    const completedDurationLabel = completedDurationSeconds != null ? fmtDurationSec(completedDurationSeconds) : '—';

    // Cálculo de custo e economia de combustível baseado na distância e no tempo (duração real quando concluída, ou estimativa)
    const activeDurationSeconds = (isCompleted && completedDurationSeconds != null && completedDurationSeconds > 0)
      ? completedDurationSeconds
      : estimatedDurationSeconds;
    const fuelLiters = (km / KM_PER_LITER) + ((activeDurationSeconds / 3600) * IDLE_LITERS_PER_HOUR);
    const fuelCost = fuelLiters * FUEL_PRICE_BRL;

    const baselineDurationSeconds = activeDurationSeconds + (savedKm / 28) * 3600;
    const baselineFuelLiters = (baselineKm / KM_PER_LITER) + ((baselineDurationSeconds / 3600) * IDLE_LITERS_PER_HOUR);
    const fuelSavedLiters = Math.max(0, baselineFuelLiters - fuelLiters);
    const fuelSavings = fuelSavedLiters * FUEL_PRICE_BRL;
    const fuelSavingsPct = baselineFuelLiters > 0 ? Math.round((fuelSavedLiters / baselineFuelLiters) * 100) : 0;

    const cost = r.apiCost > 0 ? r.apiCost : fuelCost + total * 2.5;
    return {
      total, done, skipped, cancelled, handled, left: total - handled, units: 0, km,
      baselineKm,
      savedKm,
      savedKmPct,
      minutes: estimatedMinutes,
      estimatedMinutes,
      estimatedDurationSeconds,
      estimatedDurationLabel: `~${fmtMin(estimatedMinutes)}`,
      isCompleted,
      completedDurationSeconds,
      completedMinutes,
      completedDurationLabel,
      fuelLiters,
      fuelCost,
      fuelSavedLiters,
      fuelSavings,
      fuelSavingsPct,
      pct: pct(handled, total),
      cost
    };
  };
  P.stopAddr = (s: any) => s.street;
  P.livePos = () => null;
  P.windowStart = () => null;
  P.driverState = (d: any): [string, string] => {
    if (P.S.routes.some((r: any) => r.driverId === d.id && r.status === 'IN_PROGRESS')) return ['Em rota', 'blue'];
    if (P.S.routes.some((r: any) => r.driverId === d.id && r.status === 'ASSIGNED')) return ['Escalado', 'neutral'];
    return ['Disponível', 'green'];
  };
  P.health = (r: any) => {
    const checks: Check[] = []; const d = P.user(r.driverId);
    checks.push(d ? ['ok', 'Motorista atribuído', d.name] : (r.status === 'CANCELLED' ? ['ok', 'Rota cancelada', ''] : ['bad', 'Sem motorista', 'Atribua alguém para a rota sair']));
    if (r.status === 'COMPLETED') checks.push(['ok', 'Rota concluída', `Finalizada ${rel(r.finishedAt)}`]);
    else if (r.status === 'IN_PROGRESS') {
      const last = r.stops.map((s: any) => s.deliveredAt || s.pickedUpAt).filter(Boolean).sort().pop();
      const mins = last ? Math.round((Date.now() - Date.parse(last)) / 60000) : null;
      checks.push(mins != null && mins > 60 ? ['warn', 'Sem atividade recente', `Última atualização há ${fmtMin(mins)}`] : ['ok', 'Em andamento', last ? `Última atualização ${rel(last)}` : 'Aguardando a primeira entrega']);
    } else if (r.status === 'ASSIGNED') {
      const hrs = r.assignedAt ? (Date.now() - Date.parse(r.assignedAt)) / 3600000 : 0;
      checks.push(hrs > 12 ? ['warn', 'Ainda não iniciada', `Atribuída ${rel(r.assignedAt)}`] : ['ok', 'Aguardando início', r.assignedAt ? `Atribuída ${rel(r.assignedAt)}` : '']);
    }
    const iss = (r.stops || []).filter((s: any) => !s.isPickup && !s.isReturn && (s.status === 'SKIPPED' || (s.status === 'CANCELLED' && r.status !== 'CANCELLED'))).length;
    checks.push(iss ? ['warn', plural(iss, 'ocorrência', 'ocorrências'), 'Paradas puladas ou canceladas'] : ['ok', 'Sem ocorrências', 'Nenhuma parada pulada ou cancelada']);
    const worst = checks.some(c => c[0] === 'bad') ? 'bad' : checks.some(c => c[0] === 'warn') ? 'warn' : 'ok';
    return { checks, worst, inc: null, rev: 0 };
  };

  // histórico real a partir dos horários das entregas (excluindo pontos de partida P e chegada C)
  function dayKey(d: any) { const x = new Date(d); x.setHours(0, 0, 0, 0); return x.getTime(); }
  function buildDays(days: number, includeToday: boolean) {
    const today0 = new Date(); today0.setHours(0, 0, 0, 0);
    const out: any[] = [];
    const from = includeToday ? days - 1 : days;
    for (let i = from; i >= (includeToday ? 0 : 1); i--) {
      const dt = new Date(today0.getTime() - i * 86400000);
      out.push({ date: dt, key: dt.getTime(), label: dt.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }), wd: dt.toLocaleDateString('pt-BR', { weekday: 'short' }).replace('.', ''), dow: dt.getDay(), routes: 0, stops: 0, delivered: 0, skipped: 0, cancelled: 0, km: 0, minutes: 0, onTime: 0, reasons: {}, hours: new Array(24).fill(0), drivers: {} });
    }
    const byKey = new Map(out.map(d => [d.key, d]));
    const drv = (day: any, id: any) => (day.drivers[id] = day.drivers[id] || { routes: 0, stops: 0, delivered: 0, skipped: 0, cancelled: 0, km: 0, minutes: 0, onTime: 0, rating: 0 });
    P.S.routes.forEach((r: any) => {
      const rd = r.createdAt && byKey.get(dayKey(r.createdAt));
      const inf = P.routeInfo(r);
      if (rd) { rd.routes++; rd.onTime++; rd.km += inf.km; rd.minutes += inf.minutes; if (r.driverId) { const x = drv(rd, r.driverId); x.routes++; x.onTime++; x.km += inf.km; x.minutes += inf.minutes; } }
      if (r.status === 'CANCELLED') return;
      (r.stops || []).forEach((s: any) => {
        if (s.isPickup || s.isReturn) return;
        if (!TERMINAL.includes(s.status)) return;
        const when = s.at || r.finishedAt || r.createdAt; const day = when && byKey.get(dayKey(when)); if (!day) return;
        day.stops++;
        const k = s.status === 'COMPLETED' ? 'delivered' : s.status === 'SKIPPED' ? 'skipped' : 'cancelled';
        day[k]++;
        if (s.status === 'COMPLETED' && s.at) day.hours[new Date(s.at).getHours()]++;
        if (s.status !== 'COMPLETED') { const rs = s.reason || 'Motivo não informado'; day.reasons[rs] = (day.reasons[rs] || 0) + 1; }
        if (r.driverId) { const x = drv(day, r.driverId); x.stops++; x[k]++; }
      });
    });
    return out;
  }
  P.history = (days: number) => buildDays(days, false);
  P.todayStats = () => {
    const rs = P.S.routes.filter(P.isToday).filter((r: any) => r.status !== 'CANCELLED');
    const st = rs.flatMap((r: any) => {
      const all = r.stops || [];
      const deliv = all.filter((s: any) => !s.isPickup && !s.isReturn);
      return deliv.length > 0 ? deliv : all;
    });
    const c = (k: string) => st.filter((s: any) => s.status === k).length;
    const reasons: any = {}; st.filter((s: any) => s.status === 'SKIPPED' || s.status === 'CANCELLED').forEach((s: any) => { const k = s.reason || 'Motivo não informado'; reasons[k] = (reasons[k] || 0) + 1; });
    const hours = new Array(24).fill(0); st.filter((s: any) => s.status === 'COMPLETED' && s.at).forEach((s: any) => { hours[new Date(s.at).getHours()]++; });
    const infos = rs.map((r: any) => P.routeInfo(r));
    const fuelLiters = infos.reduce((a: number, i: any) => a + (i.fuelLiters || 0), 0);
    const fuelCost = infos.reduce((a: number, i: any) => a + (i.fuelCost || 0), 0);
    const fuelSavedLiters = infos.reduce((a: number, i: any) => a + (i.fuelSavedLiters || 0), 0);
    const fuelSavings = infos.reduce((a: number, i: any) => a + (i.fuelSavings || 0), 0);
    const baselineLiters = fuelLiters + fuelSavedLiters;
    const fuelSavingsPct = baselineLiters > 0 ? Math.round((fuelSavedLiters / baselineLiters) * 100) : 0;
    const estimatedMinutes = infos.reduce((a: number, i: any) => a + (i.estimatedMinutes || 0), 0);
    const completedSeconds = infos.reduce((a: number, i: any) => a + (i.completedDurationSeconds || 0), 0);
    return {
      routes: rs.length, stops: st.length, delivered: c('COMPLETED'), skipped: c('SKIPPED'), cancelled: c('CANCELLED'), pending: st.filter((s: any) => !TERMINAL.includes(s.status)).length,
      km: infos.reduce((a: number, i: any) => a + i.km, 0),
      cost: infos.reduce((a: number, i: any) => a + i.cost, 0),
      fuelLiters, fuelCost, fuelSavedLiters, fuelSavings, fuelSavingsPct,
      estimatedMinutes, completedSeconds,
      reasons, hours, live: rs.filter((r: any) => r.status === 'IN_PROGRESS').length, delayed: 0, onTimePct: 100
    };
  };
  // "hoje" = rotas ativas ou finalizadas nas últimas 16 h
  P.isToday = (r: any) => !r.finishedAt || (Date.now() - Date.parse(r.finishedAt)) < 16 * 3600000;

  // -------------------------------------------------------------------------
  // Ações (gravam na API; o app do motorista vê na próxima atualização dele)
  // -------------------------------------------------------------------------
  const routeApiId = (rid: any) => { const r = P.route(rid); return r ? r.apiId : rid; };
  const unavailable = () => { P.toast('Recurso ainda não disponível na Orbi API', 'info'); };
  async function run(fn: () => Promise<any>, okMsg?: string) {
    try { await fn(); if (okMsg) P.toast(okMsg, 'check'); muteToasts = true; await P.syncNow(true); muteToasts = false; return true; }
    catch (e: any) { P.toast(e.message || 'Falha ao falar com a API', 'alert'); return false; }
  }
  P.act = Object.assign({}, P.act, {
    assign: (rid: any, did: any) => run(() => request('PATCH', `/route/${routeApiId(rid)}/assign-driver`, { driverId: did }), 'Motorista atribuído · o app recebe na próxima atualização'),
    updateRouteName: (rid: any, name: string) => run(() => request('PATCH', `/route/${routeApiId(rid)}`, { name }), 'Nome da rota atualizado'),
    cancelRoute: (rid: any) => run(() => request('PATCH', `/route/${routeApiId(rid)}/cancel`, {}), 'Rota cancelada'),
    deleteRoute: (rid: any) => run(() => request('DELETE', `/route/${routeApiId(rid)}`), 'Rota excluída'),
    createRouteApi: async (
      stops: any[],
      driverId: any,
      name?: string,
      endpoints?: {
        startLocation?: { address: string; lat: number; lng: number } | null;
        endLocation?: { address: string; lat: number; lng: number } | null;
        separateReturn?: boolean;
      }
    ) => {
      const startLoc = endpoints?.startLocation
        ? { address: endpoints.startLocation.address, latitude: endpoints.startLocation.lat, longitude: endpoints.startLocation.lng, recipientEmail: null, originalIndex: 0 }
        : null;
      const endLoc = endpoints?.endLocation
        ? { address: endpoints.endLocation.address, latitude: endpoints.endLocation.lat, longitude: endpoints.endLocation.lng, recipientEmail: null, originalIndex: stops.length + 1 }
        : null;
      const isSeparate = Boolean(endpoints?.separateReturn);

      // Monta a lista de locations incluindo também os pontos de partida e chegada quando aplicável,
      // garantindo que mesmo se o servidor da API ainda não tiver sido reiniciado (ou seja uma versão anterior),
      // os pontos sejam considerados, enquanto a API atualizada deduplica e fixa startLocation e endLocation como primeira e última entrega no banco.
      const isSameCoord = (a: { latitude: number; longitude: number }, b: { latitude: number; longitude: number }) =>
        Math.abs(a.latitude - b.latitude) < 1e-5 && Math.abs(a.longitude - b.longitude) < 1e-5;

      const deliveryLocations = stops.map((s, idx) => ({
        address: s.address,
        latitude: Number(s.lat),
        longitude: Number(s.lng),
        recipientEmail: s.email || null,
        originalIndex: idx + 1
      }));

      // Salva mapeamento original pré-otimização para consulta imediata no portal
      try {
        if (typeof window !== 'undefined') {
          const mapping = stops.map((s, idx) => ({
            address: s.address,
            lat: Number(s.lat),
            lng: Number(s.lng),
            originalIndex: idx + 1
          }));
          sessionStorage.setItem('orbi_last_orig_order', JSON.stringify(mapping));
          if (name) sessionStorage.setItem(`orbi_orig_order_${name}`, JSON.stringify(mapping));
        }
      } catch { /* ignora */ }

      // Para que funcione de forma idêntica tanto na Orbi API atualizada quanto numa instância da Orbi API ainda não reiniciada:
      // - Se for retorno separado (isSeparate && endLoc), adicionamos endLoc também ao final de locations (a API atualizada deduplica e o mantém no fim).
      // - Se for retorno igual à partida (!isSeparate && startLoc), incluímos apenas startLoc no início de locations, pois tanto a API legada (circuito fechado TSP) quanto a nova já adicionam o retorno a startLoc no final.
      const payloadLocations = deliveryLocations.slice();
      if (startLoc && !payloadLocations.some(l => isSameCoord(l, startLoc))) {
        payloadLocations.unshift(startLoc);
      }
      if (isSeparate && endLoc && (!startLoc || !isSameCoord(startLoc, endLoc)) && !payloadLocations.some(l => isSameCoord(l, endLoc))) {
        payloadLocations.push(endLoc);
      }

      const body: Record<string, any> = {
        name: name || null,
        driverId: driverId || null,
        locations: payloadLocations,
        startLocation: startLoc,
        endLocation: isSeparate ? endLoc : startLoc,
        separateReturn: isSeparate
      };
      const beforeIds = new Set(P.S.routes.map((r: any) => r.id));
      const optimizedList = await request('POST', '/route/optimize', body, { retries: 1, timeout: 120000 });
      await P.syncNow(true);

      // Vincula o mapeamento ao id da rota recém-criada
      try {
        if (typeof window !== 'undefined') {
          const created = P.S.routes.find((r: any) => !beforeIds.has(r.id));
          if (created) {
            const mapping = stops.map((s, idx) => ({
              address: s.address,
              lat: Number(s.lat),
              lng: Number(s.lng),
              originalIndex: idx + 1
            }));
            sessionStorage.setItem(`orbi_orig_order_${created.id}`, JSON.stringify(mapping));
            sessionStorage.setItem(`orbi_orig_order_${created.code}`, JSON.stringify(mapping));
          }
        }
      } catch { /* ignora */ }

      return optimizedList;
    },
    priority: unavailable, clearPriority: unavailable, message: unavailable, comment: unavailable, seeIncident: () => { }, resolveIncident: unavailable,
    createDriver: async (data: any) => {
      const email = String(data.email || '').trim().toLowerCase();
      const name = String(data.name || '').trim();
      const phone = String(data.phone || '').trim();
      const cnh = String(data.cnh || '').replace(/\D/g, '');
      const password = String(data.password || 'orbi123').trim() || 'orbi123';

      // 1. Registra a conta de usuário em /api/auth/register
      await request('POST', '/auth/register', {
        name,
        email,
        password,
        phoneNumber: phone
      }, { retries: 1 });

      // 2. Busca a lista de usuários para obter o UUID recém-criado
      const usersRes = await request('GET', '/user?page=0&pageSize=200', undefined, { retries: 2 });
      const userList: any[] = (usersRes && usersRes.users) || [];
      const createdUser = userList.find(u => String(u.email || '').toLowerCase() === email);
      if (!createdUser || !createdUser.id) {
        throw new Error('Usuário registrado, mas não foi possível localizar o ID para vincular o perfil de motorista.');
      }

      // 3. Cria o perfil de motorista em /api/user/{userId}/driver-profile (atribui role DRIVER e grava tb_drivers)
      await request('POST', `/user/${encodeURIComponent(createdUser.id)}/driver-profile`, { cnh }, { retries: 1 });

      // 4. Persiste metadados complementares locais (telefone, CNH, veículo) para exibição imediata
      const meta = loadDriverMeta();
      const entry = {
        id: createdUser.id,
        name,
        email,
        phone,
        cnh,
        role: 'DRIVER',
        vehicle: data.vehicle || '—',
        vehicleInfo: data.vehicleInfo || undefined
      };
      meta[createdUser.id] = entry;
      meta[email] = entry;
      saveDriverMeta(meta);

      // 5. Atualiza o estado local e sincroniza com a API
      const newDriver = {
        id: createdUser.id,
        name,
        email,
        role: 'DRIVER',
        roles: ['DRIVER'],
        phone,
        cnh,
        since: new Date().toISOString(),
        rating: 5,
        ratingsCount: 0,
        vehicle: data.vehicle || '—',
        vehicleInfo: data.vehicleInfo || undefined
      };
      const existingIdx = P.S.users.findIndex((u: any) => u.id === createdUser.id);
      if (existingIdx >= 0) P.S.users[existingIdx] = Object.assign({}, P.S.users[existingIdx], newDriver);
      else P.S.users.push(newDriver);
      P.emit();
      muteToasts = true;
      await P.syncNow(true).catch(() => { });
      muteToasts = false;
      return newDriver;
    },
    updateVehicle: (id: any, vi: any) => {
      const u = P.user(id);
      if (!u) return;
      vi.updatedAt = new Date().toISOString();
      u.vehicleInfo = vi;
      u.vehicle = `${vi.model} · ${vi.plate}`;
      const meta = loadDriverMeta();
      meta[id] = Object.assign({}, meta[id] || {}, { vehicle: u.vehicle, vehicleInfo: vi, role: 'DRIVER' });
      if (u.email) meta[String(u.email).toLowerCase()] = meta[id];
      saveDriverMeta(meta);
      P.emit();
    },
    fleetInsurance: () => 0, addManager: unavailable,
    company: async (data: any) => {
      if (!data) return;
      if (data.goals) {
        P.S.company.goals = data.goals;
        try { localStorage.setItem(GOALS_KEY, JSON.stringify(data.goals)); } catch { /* ignora */ }
      }
      const hasCompanyFields = ['name', 'cnpj', 'address', 'depot', 'cep', 'street', 'number', 'district', 'city', 'state', 'lat', 'lng'].some(k => data[k] !== undefined);
      if (hasCompanyFields) {
        const nextAddr = data.address || data.depot || P.S.company.address;
        Object.assign(P.S.company, data, {
          address: nextAddr,
          depot: nextAddr
        });
        saveCompanyLocal(P.S.company);
        try {
          const updated = await request('PUT', '/company/me', {
            name: P.S.company.name,
            cnpj: P.S.company.cnpj,
            address: P.S.company.address,
            cep: P.S.company.cep,
            street: P.S.company.street,
            number: P.S.company.number,
            district: P.S.company.district,
            city: P.S.company.city,
            state: P.S.company.state,
            latitude: P.S.company.lat,
            longitude: P.S.company.lng
          }, { retries: 1 });
          if (updated) applyCompanyFromApi(updated);
        } catch {
          // Mantém salvo localmente se a API remota estiver offline
        }
      }
      P.emit();
    },
    readChat: () => { },
    readNotif: (id: any) => { const n = P.S.notifications.find((x: any) => x.id === id); if (n) { n.read = true; saveNotifs(P.S.notifications); P.emit(); } },
    readAllNotifs: () => { P.S.notifications.forEach((n: any) => { n.read = true; }); saveNotifs(P.S.notifications); P.emit(); }
  });
  P.notifs = () => P.S.notifications;

  // cores das paradas no mapa real
  P.STOP_COLORS = { COMPLETED: '#0F9F6E', SKIPPED: '#E59A1A', CANCELLED: '#D64545', IN_TRANSIT: '#2557D6', PENDING: '#667085' };
  P.stopTooltip = (r: any, s: any) => {
    const label = s.isPickup
      ? 'Partida (P) · Retirada'
      : s.isReturn
        ? 'Chegada (C) · Retorno'
        : `Parada #${String(s.deliveryOrder ?? s.order).padStart(2, '0')}`;
    return `<b>${esc(r.code)} · ${label}</b><br>${esc(s.street)}<br>${STOP_STATUS[s.status][0]}${s.reason ? ' · ' + esc(s.reason) : ''}${s.at ? ' · ' + hhmm(s.at) : ''}`;
  };
}
