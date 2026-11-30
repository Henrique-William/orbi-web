'use client';
/*
 * Nova rota (Orbi Design System · Brand Book 2026 Minimal Edition).
 * - Ponto de Partida (P) e Ponto de Chegada/Retorno (C) opcionais, vinculados à Company do usuário.
 * - Marcadores P, C e P/C (quando partida e chegada compartilham o mesmo local), sem contabilizá-los como paradas.
 * - Importação de rota em .CSV e .JSON com geocodificação automática de fallback.
 * - Modal rico de confirmação de criação de rota com caixas visuais de Partida, Retorno, número de paradas e métricas.
 */
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import PageFrame from '@/components/Shell';
import { Icon } from '@/components/Icon';
import GeoMap from '@/components/maps/GeoMap';
import { newDriverModal } from '@/components/modals';
import { useOrbi } from '@/lib/orbi/useOrbi';
import { openModal, toast } from '@/lib/orbi/ui';
import { num, plural, initials, pad2, fmtMin } from '@/lib/orbi/format';

const PATH = [{ href: '/routes', label: 'Rotas' }];
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export default function NewRoutePage() {
  const P = useOrbi();
  return <NewRouteApi P={P} />;
}

function DriverPicker({ P, value, onPick, sub }: { P: any; value: any; onPick: (id: any) => void; sub: (d: any) => string }) {
  return (
    <div className="pick-list">
      {P.drivers().map((d: any) => {
        const st = P.driverState(d);
        return (
          <button key={d.id} type="button" className={`pick ${value === d.id ? 'on' : ''}`} onClick={() => onPick(d.id)}>
            <span className="avatar">{initials(d.name)}</span>
            <span>
              <b>{d.name}</b>
              <small>{sub(d)}</small>
            </span>
            <span className={`badge ${st[1]}`}>{st[0]}</span>
          </button>
        );
      })}
      <button type="button" className={`pick ${!value ? 'on' : ''}`} onClick={() => onPick(null)}>
        <span className="avatar">?</span>
        <span>
          <b>Atribuir depois</b>
          <small>Sem motorista definido agora</small>
        </span>
      </button>
    </div>
  );
}

export type EndpointPoint = {
  address: string;
  lat: number;
  lng: number;
  isCompanyDefault?: boolean;
};

type MapTarget = 'stop' | 'start' | 'end';

type StopDraftItem = {
  address: string;
  lat: number;
  lng: number;
  email: string;
};

type ApiDraft = {
  name: string;
  stops: StopDraftItem[];
  driverId: any;
  chosen: { lat: number; lng: number } | null;
  cep: string;
  street: string;
  number: string;
  district: string;
  city: string;
  state: string;
  email: string;
  separateReturn: boolean;
  startPoint: EndpointPoint | null;
  endPoint: EndpointPoint | null;
  endpointsInitialized: boolean;
};

type FormErrors = {
  search?: string;
  cep?: string;
  street?: string;
  number?: string;
  district?: string;
  city?: string;
  state?: string;
  chosen?: string;
  email?: string;
  startPoint?: string;
  endPoint?: string;
};

function getCompanyDefaultEndpoint(P: any): EndpointPoint | null {
  const co = P?.S?.company;
  if (!co) return null;
  const addr = (
    co.address ||
    co.depot ||
    [
      co.street ? `${co.street}${co.number ? ', ' + co.number : ''}` : '',
      co.district || '',
      co.city ? `${co.city}${co.state ? ' - ' + co.state : ''}` : '',
      co.cep ? `CEP ${co.cep}` : ''
    ]
      .filter(Boolean)
      .join(', ')
  ).trim();
  if (!addr) return null;
  const lat = isFinite(Number(co.lat)) && Number(co.lat) !== 0 ? Number(co.lat) : -22.9056;
  const lng = isFinite(Number(co.lng)) && Number(co.lng) !== 0 ? Number(co.lng) : -47.0608;
  return {
    address: addr,
    lat,
    lng,
    isCompanyDefault: true
  };
}

const newApiDraft = (P?: any): ApiDraft => {
  const companyEp = getCompanyDefaultEndpoint(P);
  return {
    name: '',
    stops: [],
    driverId: null,
    chosen: null,
    cep: '',
    street: '',
    number: '',
    district: '',
    city: '',
    state: '',
    email: '',
    separateReturn: false,
    startPoint: companyEp ? { ...companyEp } : null,
    endPoint: companyEp ? { ...companyEp } : null,
    endpointsInitialized: !!companyEp
  };
};

const drafts: { api: ApiDraft | null } = { api: null };

function extractHouseNumber(query: string): string {
  if (!query) return '';
  let text = query.replace(/\b\d{5}-?\d{3}\b/g, '');
  const explicit = text.match(/\b(?:n[ºo°.]?|num(?:ero)?)\s*(\d+[a-zA-Z]?)\b/i);
  if (explicit) return explicit[1];
  const afterComma = text.match(/,\s*(\d+[a-zA-Z]?)\b/);
  if (afterComma) return afterComma[1];
  text = text.replace(/\b\d+\s+de\s+[a-zA-ZçÇãÃõÕáÁéÉíÍóÓúÚ]+/gi, '');
  const isolated = text.match(/\b(\d{1,5}[a-zA-Z]?)\b/);
  return isolated ? isolated[1] : '';
}

function splitCsvLine(line: string, delimiter: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function isSameEndpointCoord(a: EndpointPoint | null, b: EndpointPoint | null): boolean {
  if (!a || !b) return false;
  return (
    (Math.abs(a.lat - b.lat) < 0.00015 && Math.abs(a.lng - b.lng) < 0.00015) ||
    a.address.trim().toLowerCase() === b.address.trim().toLowerCase()
  );
}

function NewRouteApi({ P }: { P: any }) {
  const router = useRouter();
  const [draft, setDraftState] = useState<ApiDraft>(() => {
    if (drafts.api) return drafts.api;
    const initial = newApiDraft(P);
    drafts.api = initial;
    return initial;
  });

  const setDraft = (patch: Partial<ApiDraft> | ((prev: ApiDraft) => ApiDraft)) =>
    setDraftState(d => {
      const updated = typeof patch === 'function' ? patch(d) : { ...d, ...patch };
      drafts.api = updated;
      return updated;
    });

  const companyName = P?.S?.company?.name || 'Empresa';
  const companyDefault = getCompanyDefaultEndpoint(P);

  const [startText, setStartText] = useState<string>(() => draft.startPoint?.address || companyDefault?.address || '');
  const [endText, setEndText] = useState<string>(() => draft.endPoint?.address || companyDefault?.address || '');
  const [searchingStart, setSearchingStart] = useState(false);
  const [searchingEnd, setSearchingEnd] = useState(false);
  const [startSuggestions, setStartSuggestions] = useState<any[] | null>(null);
  const [endSuggestions, setEndSuggestions] = useState<any[] | null>(null);
  const [mapTarget, setMapTarget] = useState<MapTarget>('stop');

  useEffect(() => {
    const coEp = getCompanyDefaultEndpoint(P);
    if (!coEp) return;
    if (!draft.endpointsInitialized) {
      setDraft(prev => ({
        ...prev,
        startPoint: prev.startPoint || { ...coEp },
        endPoint: prev.endPoint || { ...coEp },
        endpointsInitialized: true
      }));
      setStartText(prev => prev || coEp.address);
      setEndText(prev => prev || coEp.address);
    } else if (draft.startPoint?.isCompanyDefault && draft.startPoint.address !== coEp.address) {
      setDraft(prev => ({
        ...prev,
        startPoint: { ...coEp },
        endPoint: !prev.separateReturn || prev.endPoint?.isCompanyDefault ? { ...coEp } : prev.endPoint
      }));
      setStartText(coEp.address);
      if (!draft.separateReturn || draft.endPoint?.isCompanyDefault) {
        setEndText(coEp.address);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [P?.S?.company?.address, P?.S?.company?.lat, P?.S?.company?.lng]);

  const [searchQuery, setSearchQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [suggestions, setSuggestions] = useState<any[] | null>(null);
  const [locating, setLocating] = useState(false);
  const [creating, setCreating] = useState(false);
  const [importing, setImporting] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [errors, setErrors] = useState<FormErrors>({});

  const mapRef = useRef<{ map: any; L: any; temp?: any } | null>(null);
  const numberInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const effectiveStart = draft.startPoint;
  const effectiveEnd = draft.separateReturn ? draft.endPoint : draft.startPoint;
  const samePC = isSameEndpointCoord(effectiveStart, effectiveEnd);

  // Pré-visualização no mapa: P (Partida) -> 1..N (Entregas) -> C (Chegada)
  // Se Partida e Chegada forem o mesmo ponto, o GeoMap renderiza automaticamente como P/C.
  const previewStops: any[] = [];
  if (effectiveStart) {
    previewStops.push({
      id: 'ep-start',
      order: 'P',
      badgeLabel: 'P',
      isPickup: true,
      isReturn: false,
      lat: effectiveStart.lat,
      lng: effectiveStart.lng,
      street: effectiveStart.address,
      status: 'IN_TRANSIT'
    });
  }
  draft.stops.forEach((s, i) => {
    previewStops.push({
      id: 'n' + i,
      order: i + 1,
      deliveryOrder: i + 1,
      badgeLabel: String(i + 1),
      isPickup: false,
      isReturn: false,
      lat: s.lat,
      lng: s.lng,
      street: s.address,
      status: 'PENDING'
    });
  });
  if (effectiveEnd) {
    previewStops.push({
      id: 'ep-end',
      order: 'C',
      badgeLabel: 'C',
      isPickup: false,
      isReturn: true,
      lat: effectiveEnd.lat,
      lng: effectiveEnd.lng,
      street: effectiveEnd.address,
      status: 'COMPLETED'
    });
  }

  // OBS: Partida (P) e Chegada (C) NUNCA são contabilizados como paradas de entrega
  const n = draft.stops.length;
  const totalWaypointsCount =
    n + (effectiveStart ? 1 : 0) + (effectiveEnd && !samePC ? 1 : 0);
  const est = totalWaypointsCount ? 1 + totalWaypointsCount * 3 : 0;

  const pseudo = {
    id: 'novo',
    code: draft.name ? draft.name.trim() : 'Nova rota',
    status: 'CREATED',
    stops: previewStops
  };

  const estKm = previewStops.length > 1 ? P.geoKm(previewStops) : 0;
  const estMinutes = n > 0 ? Math.max(5, Math.round((estKm / 28) * 60 + n * 4)) : 0;

  const centerMap = (lat: number, lng: number, zoom = 16) => {
    const m = mapRef.current?.map;
    if (!m) return;
    if (typeof m.setCenter === 'function') {
      m.setCenter({ lat, lng });
      if (typeof m.setZoom === 'function') m.setZoom(zoom);
    } else if (typeof m.setView === 'function') {
      m.setView([lat, lng], zoom);
    }
  };

  const drawTemp = (c: { lat: number; lng: number } | null) => {
    if (c) centerMap(c.lat, c.lng);
  };

  const toggleSeparateReturn = () => {
    setDraft(prev => {
      const nextSeparate = !prev.separateReturn;
      const nextEnd = nextSeparate
        ? prev.endPoint || prev.startPoint || companyDefault || null
        : prev.startPoint;
      setEndText(nextEnd?.address || '');
      return {
        ...prev,
        separateReturn: nextSeparate,
        endPoint: nextEnd
      };
    });
    setErrors(prev => ({ ...prev, startPoint: undefined, endPoint: undefined }));
    if (mapTarget === 'end') setMapTarget('stop');
  };

  const restoreCompanyEndpoint = (which: 'start' | 'end' | 'both') => {
    const coEp = getCompanyDefaultEndpoint(P);
    if (!coEp) {
      toast('Configure o endereço da empresa em Configurações', 'info');
      return;
    }
    if (which === 'both' || !draft.separateReturn) {
      setDraft(prev => ({ ...prev, startPoint: { ...coEp }, endPoint: { ...coEp } }));
      setStartText(coEp.address);
      setEndText(coEp.address);
      setErrors(prev => ({ ...prev, startPoint: undefined, endPoint: undefined }));
    } else if (which === 'start') {
      setDraft(prev => ({ ...prev, startPoint: { ...coEp } }));
      setStartText(coEp.address);
      setErrors(prev => ({ ...prev, startPoint: undefined }));
    } else {
      setDraft(prev => ({ ...prev, endPoint: { ...coEp } }));
      setEndText(coEp.address);
      setErrors(prev => ({ ...prev, endPoint: undefined }));
    }
    centerMap(coEp.lat, coEp.lng, 16);
  };

  const clearEndpoint = (which: 'start' | 'end' | 'both') => {
    if (which === 'both' || !draft.separateReturn) {
      setDraft(prev => ({ ...prev, startPoint: null, endPoint: null }));
      setStartText('');
      setEndText('');
      setStartSuggestions(null);
      setEndSuggestions(null);
      setErrors(prev => ({ ...prev, startPoint: undefined, endPoint: undefined }));
    } else if (which === 'start') {
      setDraft(prev => ({ ...prev, startPoint: null }));
      setStartText('');
      setStartSuggestions(null);
      setErrors(prev => ({ ...prev, startPoint: undefined }));
    } else {
      setDraft(prev => ({ ...prev, endPoint: null }));
      setEndText('');
      setEndSuggestions(null);
      setErrors(prev => ({ ...prev, endPoint: undefined }));
    }
  };

  const applyEndpointResult = (which: 'start' | 'end', item: any, rawQuery?: string): EndpointPoint => {
    const extractedNum = extractHouseNumber(rawQuery || '');
    const number = item.number || extractedNum || '';
    const formatted =
      [
        item.street ? `${item.street}${number ? ', ' + number : ''}` : '',
        item.district || '',
        item.city ? `${item.city}${item.state ? ' - ' + item.state.toUpperCase() : ''}` : '',
        item.cep ? `CEP ${item.cep}` : ''
      ]
        .filter(Boolean)
        .join(', ') ||
      item.formattedAddress ||
      rawQuery ||
      '';

    const point: EndpointPoint = {
      address: formatted,
      lat: Number(item.lat),
      lng: Number(item.lng),
      isCompanyDefault: false
    };

    if (which === 'start') {
      setStartText(formatted);
      setStartSuggestions(null);
      setDraft(prev => ({
        ...prev,
        startPoint: point,
        endPoint: prev.separateReturn ? prev.endPoint : point
      }));
      if (!draft.separateReturn) setEndText(formatted);
      setErrors(prev => ({ ...prev, startPoint: undefined }));
    } else {
      setEndText(formatted);
      setEndSuggestions(null);
      setDraft(prev => ({ ...prev, endPoint: point }));
      setErrors(prev => ({ ...prev, endPoint: undefined }));
    }
    centerMap(point.lat, point.lng, 17);
    return point;
  };

  const searchEndpoint = async (which: 'start' | 'end', customQuery?: string): Promise<EndpointPoint | null> => {
    const q = (customQuery !== undefined ? customQuery : which === 'start' ? startText : endText).trim();
    if (!q) {
      clearEndpoint(which);
      return null;
    }

    if (which === 'start') {
      setSearchingStart(true);
      setErrors(prev => ({ ...prev, startPoint: undefined }));
      setStartSuggestions(null);
    } else {
      setSearchingEnd(true);
      setErrors(prev => ({ ...prev, endPoint: undefined }));
      setEndSuggestions(null);
    }

    try {
      const gRes = await fetch(`/geocode?q=${encodeURIComponent(q)}`);
      const gData = await gRes.json();

      if (!gData || !gData.configured || !gData.success) {
        const errMsg = gData?.errorMessage || 'Endereço não encontrado.';
        setErrors(prev => ({
          ...prev,
          [which === 'start' ? 'startPoint' : 'endPoint']: errMsg
        }));
        return null;
      }

      const appliedPoint = applyEndpointResult(which, gData, q);
      if (gData.allResults && gData.allResults.length > 1) {
        if (which === 'start') setStartSuggestions(gData.allResults);
        else setEndSuggestions(gData.allResults);
      }
      return appliedPoint;
    } catch {
      setErrors(prev => ({
        ...prev,
        [which === 'start' ? 'startPoint' : 'endPoint']: 'Erro ao consultar o Google Maps.'
      }));
      return null;
    } finally {
      if (which === 'start') setSearchingStart(false);
      else setSearchingEnd(false);
    }
  };

  // =========================================================================
  // IMPORTAÇÃO DE ROTA (.CSV E .JSON)
  // =========================================================================
  const resolveImportedItem = async (raw: any): Promise<{
    address: string;
    lat: number;
    lng: number;
    email: string;
    role: 'PICKUP' | 'RETURN' | 'DELIVERY';
  } | null> => {
    if (!raw || typeof raw !== 'object') return null;
    const roleRaw = String(raw.role || raw.type || raw.tipo || raw.ponto || raw.ordem || raw.order || '').trim().toUpperCase();
    const role: 'PICKUP' | 'RETURN' | 'DELIVERY' =
      ['P', 'PARTIDA', 'RETIRADA', 'PICKUP', 'START', 'ORIGEM', 'PARTIDA / RETIRADA'].includes(roleRaw) || roleRaw.startsWith('PARTIDA')
        ? 'PICKUP'
        : ['C', 'R', 'CHEGADA', 'RETORNO', 'RETURN', 'END', 'DESTINO_FINAL', 'CHEGADA / RETORNO'].includes(roleRaw) || roleRaw.startsWith('CHEGADA') || roleRaw.startsWith('RETORNO')
          ? 'RETURN'
          : 'DELIVERY';

    const street = String(raw.street || raw.rua || raw.logradouro || '').trim();
    const number = String(raw.number || raw.numero || '').trim();
    const district = String(raw.district || raw.bairro || '').trim();
    const city = String(raw.city || raw.cidade || '').trim();
    const state = String(raw.state || raw.uf || '').trim();
    const cep = String(raw.cep || raw.postalCode || '').trim();
    const email = String(raw.recipientEmail || raw.email || raw.destinatario || '').trim();

    let address = String(
      raw.formattedAddress ||
        raw.address ||
        raw.endereco ||
        [
          street ? `${street}${number ? ', ' + number : ''}` : '',
          district,
          city ? `${city}${state ? ' - ' + state : ''}` : '',
          cep ? `CEP ${cep}` : ''
        ]
          .filter(Boolean)
          .join(', ') ||
        raw.name ||
        ''
    ).trim();

    let lat = Number(raw.latitude ?? raw.lat ?? NaN);
    let lng = Number(raw.longitude ?? raw.lng ?? raw.lon ?? NaN);

    const hasValidCoords = isFinite(lat) && isFinite(lng) && (lat !== 0 || lng !== 0);
    if (!hasValidCoords) {
      const q = address || cep;
      if (!q) return null;
      try {
        const gRes = await fetch(`/geocode?q=${encodeURIComponent(q)}`);
        const gData = await gRes.json();
        if (gData && gData.success && isFinite(Number(gData.lat)) && isFinite(Number(gData.lng))) {
          lat = Number(gData.lat);
          lng = Number(gData.lng);
          if (!address) {
            address =
              [
                gData.street ? `${gData.street}${gData.number ? ', ' + gData.number : ''}` : '',
                gData.district || '',
                gData.city ? `${gData.city}${gData.state ? ' - ' + gData.state : ''}` : ''
              ]
                .filter(Boolean)
                .join(', ') || gData.formattedAddress || q;
          }
        } else {
          return null;
        }
      } catch {
        return null;
      }
    }

    if (!address) {
      address = `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
    }

    return {
      address,
      lat,
      lng,
      email: EMAIL.test(email) ? email : '',
      role
    };
  };

  const parseCsvToObjects = (text: string): any[] => {
    const lines = text
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n')
      .split('\n')
      .map(l => l.trim())
      .filter(l => l && !l.startsWith('#'));
    if (!lines.length) return [];

    const first = lines[0];
    const semiCount = (first.match(/;/g) || []).length;
    const commaCount = (first.match(/,/g) || []).length;
    const delimiter = semiCount >= commaCount && semiCount > 0 ? ';' : ',';

    const firstCols = splitCsvLine(first, delimiter);
    const lowerCols = firstCols.map(c =>
      c
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9_]/g, '')
    );

    const hasHeader = lowerCols.some(c =>
      [
        'address',
        'endereco',
        'rua',
        'street',
        'lat',
        'latitude',
        'lng',
        'lon',
        'longitude',
        'cep',
        'email',
        'recipientemail',
        'tipo',
        'role'
      ].includes(c)
    );

    if (hasHeader) {
      return lines.slice(1).map(line => {
        const vals = splitCsvLine(line, delimiter);
        const obj: Record<string, string> = {};
        lowerCols.forEach((col, idx) => {
          obj[col] = vals[idx] || '';
        });
        return {
          address: obj.address || obj.endereco || obj.formattedaddress || '',
          street: obj.street || obj.rua || obj.logradouro || '',
          number: obj.number || obj.numero || '',
          district: obj.district || obj.bairro || '',
          city: obj.city || obj.cidade || '',
          state: obj.state || obj.uf || '',
          cep: obj.cep || '',
          latitude: obj.latitude || obj.lat || '',
          longitude: obj.longitude || obj.lng || obj.lon || '',
          email: obj.recipientemail || obj.email || obj.destinatario || '',
          role: obj.role || obj.tipo || obj.type || obj.ponto || obj.ordem || obj.order || ''
        };
      });
    }

    // CSV posicional sem cabeçalho:
    // 1 col: address
    // 2 cols: address, email
    // 3+ cols: address, lat, lng, [email], [role]
    return lines.map(line => {
      const vals = splitCsvLine(line, delimiter);
      if (vals.length >= 3 && isFinite(Number(vals[1])) && isFinite(Number(vals[2]))) {
        return {
          address: vals[0],
          latitude: vals[1],
          longitude: vals[2],
          email: vals[3] || '',
          role: vals[4] || ''
        };
      }
      return {
        address: vals[0],
        email: vals[1] || ''
      };
    });
  };

  const handleImportFile = async (file: File) => {
    if (!file) return;
    setImporting(true);
    try {
      const text = await file.text();
      const isJson = file.name.toLowerCase().endsWith('.json') || text.trim().startsWith('[') || text.trim().startsWith('{');

      let rawItems: any[] = [];
      let importedRouteName = '';
      let explicitStartRaw: any = null;
      let explicitEndRaw: any = null;

      if (isJson) {
        const parsed = JSON.parse(text);
        if (Array.isArray(parsed)) {
          rawItems = parsed;
        } else if (parsed && typeof parsed === 'object') {
          importedRouteName = String(parsed.name || parsed.routeName || '').trim();
          explicitStartRaw = parsed.startLocation || parsed.startPoint || parsed.partida || null;
          explicitEndRaw = parsed.endLocation || parsed.endPoint || parsed.chegada || parsed.retorno || null;
          rawItems = parsed.stops || parsed.locations || parsed.deliveries || parsed.paradas || [];
        }
      } else {
        rawItems = parseCsvToObjects(text);
      }

      let nextStart: EndpointPoint | null = null;
      let nextEnd: EndpointPoint | null = null;
      const importedStops: StopDraftItem[] = [];

      if (explicitStartRaw) {
        const s = await resolveImportedItem({ ...explicitStartRaw, role: 'PICKUP' });
        if (s) nextStart = { address: s.address, lat: s.lat, lng: s.lng, isCompanyDefault: false };
      }
      if (explicitEndRaw) {
        const e = await resolveImportedItem({ ...explicitEndRaw, role: 'RETURN' });
        if (e) nextEnd = { address: e.address, lat: e.lat, lng: e.lng, isCompanyDefault: false };
      }

      for (const item of rawItems) {
        const resolved = await resolveImportedItem(item);
        if (!resolved) continue;
        if (resolved.role === 'PICKUP') {
          nextStart = { address: resolved.address, lat: resolved.lat, lng: resolved.lng, isCompanyDefault: false };
        } else if (resolved.role === 'RETURN') {
          nextEnd = { address: resolved.address, lat: resolved.lat, lng: resolved.lng, isCompanyDefault: false };
        } else {
          importedStops.push({
            address: resolved.address,
            lat: resolved.lat,
            lng: resolved.lng,
            email: resolved.email
          });
        }
      }

      if (!importedStops.length && !nextStart && !nextEnd) {
        toast('Nenhuma parada válida encontrada no arquivo importado.', 'alert');
        return;
      }

      setDraft(prev => {
        const updatedStart = nextStart || prev.startPoint;
        const hasDifferentEnd = Boolean(nextEnd && (!updatedStart || !isSameEndpointCoord(updatedStart, nextEnd)));
        const hasSameEnd = Boolean(nextStart && nextEnd && isSameEndpointCoord(nextStart, nextEnd));
        const updatedSeparate = hasDifferentEnd ? true : hasSameEnd ? false : prev.separateReturn;
        const updatedEnd = nextEnd || (updatedSeparate ? prev.endPoint : updatedStart);

        if (nextStart) setStartText(nextStart.address);
        if (nextEnd) setEndText(nextEnd.address);
        else if (!updatedSeparate && updatedStart) setEndText(updatedStart.address);

        return {
          ...prev,
          name: importedRouteName || prev.name,
          startPoint: updatedStart,
          endPoint: updatedEnd,
          separateReturn: updatedSeparate,
          stops: prev.stops.concat(importedStops)
        };
      });

      if (importedStops.length > 0) {
        centerMap(importedStops[0].lat, importedStops[0].lng, 14);
      }
      toast(
        `${plural(importedStops.length, 'parada importada', 'paradas importadas')} de ${file.name}`,
        'check'
      );
    } catch (err: any) {
      toast('Falha ao ler arquivo (.csv ou .json): ' + (err?.message || 'formato inválido'), 'alert');
    } finally {
      setImporting(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const clearAll = () => {
    setSearchQuery('');
    setDraft(prev => ({
      ...prev,
      cep: '',
      street: '',
      number: '',
      district: '',
      city: '',
      state: '',
      email: '',
      chosen: null
    }));
    setErrors(prev => ({
      ...prev,
      search: undefined,
      cep: undefined,
      street: undefined,
      number: undefined,
      district: undefined,
      city: undefined,
      state: undefined,
      chosen: undefined,
      email: undefined
    }));
    setSuggestions(null);
    drawTemp(null);
  };

  const applyGoogleSuggestion = (item: any, originalQuery?: string) => {
    const extractedNum = extractHouseNumber(originalQuery || '');
    const houseNumber = item.number || extractedNum || '';
    const c = { lat: Number(item.lat), lng: Number(item.lng) };

    setDraft(prev => ({
      ...prev,
      street: item.street || prev.street,
      number: houseNumber || prev.number,
      district: item.district || prev.district,
      city: item.city || prev.city,
      state: (item.state || prev.state || '').toUpperCase(),
      cep: item.cep || prev.cep,
      chosen: c
    }));

    setErrors(prev => ({
      ...prev,
      search: undefined,
      street: item.street ? undefined : prev.street,
      number: houseNumber ? undefined : prev.number,
      district: item.district ? undefined : prev.district,
      city: item.city ? undefined : prev.city,
      state: item.state ? undefined : prev.state,
      chosen: undefined
    }));

    drawTemp(c);
    centerMap(c.lat, c.lng, 18);
    setSuggestions(null);
    if (!houseNumber) {
      setTimeout(() => numberInputRef.current?.focus(), 100);
    }
  };

  const handleSearch = async () => {
    const q = searchQuery.trim();
    if (!q) {
      setErrors(prev => ({ ...prev, search: 'Informe um CEP ou endereço.' }));
      return;
    }

    setSearching(true);
    setErrors(prev => ({ ...prev, search: undefined }));
    setSuggestions(null);

    try {
      const gRes = await fetch(`/geocode?q=${encodeURIComponent(q)}`);
      const gData = await gRes.json();

      if (!gData || !gData.configured) {
        setErrors(prev => ({ ...prev, search: 'GOOGLE_API_KEY não configurada no .env.' }));
        setSearching(false);
        return;
      }

      if (!gData.success) {
        setErrors(prev => ({ ...prev, search: gData.errorMessage || 'Endereço não localizado.' }));
        setSearching(false);
        return;
      }

      const digits = q.replace(/\D/g, '');
      const isCepOnly = digits.length === 8 && (q.length <= 10 || /^\d{5}-?\d{3}$/.test(q));
      const extractedNum = isCepOnly ? '' : extractHouseNumber(q);
      const numVal = gData.number || extractedNum || '';
      const c = { lat: Number(gData.lat), lng: Number(gData.lng) };

      setDraft(prev => ({
        ...prev,
        street: gData.street || prev.street,
        number: numVal,
        district: gData.district || prev.district,
        city: gData.city || prev.city,
        state: (gData.state || prev.state || '').toUpperCase(),
        cep: gData.cep || prev.cep,
        chosen: c
      }));

      setErrors(prev => ({
        ...prev,
        search: undefined,
        street: gData.street ? undefined : prev.street,
        number: numVal ? undefined : prev.number,
        district: gData.district ? undefined : prev.district,
        city: gData.city ? undefined : prev.city,
        state: gData.state ? undefined : prev.state,
        chosen: undefined
      }));

      drawTemp(c);
      centerMap(c.lat, c.lng, 18);

      if (gData.allResults && gData.allResults.length > 1) {
        setSuggestions(gData.allResults);
      }

      if (!numVal) {
        setTimeout(() => numberInputRef.current?.focus(), 100);
      }
    } catch {
      setErrors(prev => ({ ...prev, search: 'Erro ao consultar o Google Maps.' }));
    } finally {
      setSearching(false);
    }
  };

  const mark = async (lat: number, lng: number) => {
    const c = { lat, lng };

    if (mapTarget === 'start' || mapTarget === 'end') {
      const target = mapTarget;
      let addrLabel = `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
      try {
        const res = await fetch(`/geocode?lat=${lat}&lng=${lng}`);
        const data = await res.json();
        if (data && data.success) {
          addrLabel =
            [
              data.street ? `${data.street}${data.number ? ', ' + data.number : ''}` : '',
              data.district || '',
              data.city ? `${data.city}${data.state ? ' - ' + data.state.toUpperCase() : ''}` : '',
              data.cep ? `CEP ${data.cep}` : ''
            ]
              .filter(Boolean)
              .join(', ') ||
            data.formattedAddress ||
            addrLabel;
        }
      } catch {
        /* ignora */
      }

      const point: EndpointPoint = { address: addrLabel, lat, lng, isCompanyDefault: false };
      if (target === 'start') {
        setStartText(addrLabel);
        if (!draft.separateReturn) setEndText(addrLabel);
        setDraft(prev => ({
          ...prev,
          startPoint: point,
          endPoint: prev.separateReturn ? prev.endPoint : point
        }));
        setErrors(prev => ({ ...prev, startPoint: undefined }));
      } else {
        setEndText(addrLabel);
        setDraft(prev => ({ ...prev, endPoint: point }));
        setErrors(prev => ({ ...prev, endPoint: undefined }));
      }
      setMapTarget('stop');
      toast(target === 'start' ? 'Ponto de partida (P) definido' : 'Ponto de chegada (C) definido', 'pin');
      return;
    }

    setDraft(prev => ({ ...prev, chosen: c }));
    setErrors(prev => ({ ...prev, chosen: undefined }));
    drawTemp(c);

    try {
      const res = await fetch(`/geocode?lat=${lat}&lng=${lng}`);
      const data = await res.json();
      if (data && data.success) {
        setDraft(prev => ({
          ...prev,
          chosen: c,
          street: data.street || prev.street,
          number: data.number || prev.number,
          district: data.district || prev.district,
          city: data.city || prev.city,
          state: (data.state || prev.state || '').toUpperCase(),
          cep: data.cep || prev.cep
        }));
      }
    } catch {
      /* ignora */
    }
  };

  const locateAddress = async (overrideNumber?: string) => {
    const street = draft.street.trim();
    const numVal = (overrideNumber !== undefined ? overrideNumber : draft.number).trim();
    const district = draft.district.trim();
    const city = draft.city.trim();
    const state = draft.state.trim();
    const cep = draft.cep.trim();

    if (!street || !city) {
      setErrors(prev => ({ ...prev, chosen: 'Preencha Rua e Cidade.' }));
      return null;
    }

    setLocating(true);
    setErrors(prev => ({ ...prev, chosen: undefined }));

    const query = [street + (numVal ? `, ${numVal}` : ''), district, `${city}${state ? ' - ' + state : ''}`, cep, 'Brasil']
      .filter(Boolean)
      .join(', ');

    try {
      const gRes = await fetch(`/geocode?q=${encodeURIComponent(query)}`);
      const gData = await gRes.json();
      if (gData && gData.configured && gData.success) {
        const c = { lat: Number(gData.lat), lng: Number(gData.lng) };
        setDraft(prev => ({
          ...prev,
          chosen: c,
          cep: prev.cep || gData.cep || ''
        }));
        drawTemp(c);
        centerMap(c.lat, c.lng, 18);
        return c;
      } else {
        setErrors(prev => ({ ...prev, chosen: 'Não localizado. Clique no mapa.' }));
      }
    } catch {
      setErrors(prev => ({ ...prev, chosen: 'Falha ao localizar. Clique no mapa.' }));
    } finally {
      setLocating(false);
    }
    return null;
  };

  const add = async () => {
    const street = draft.street.trim();
    const number = draft.number.trim();
    const district = draft.district.trim();
    const city = draft.city.trim();
    const state = draft.state.trim().toUpperCase();
    const cep = draft.cep.trim();
    const email = draft.email.trim();

    const newErrors: FormErrors = {};
    if (!street) newErrors.street = 'Obrigatório';
    if (!number) newErrors.number = 'Obrigatório';
    if (!district) newErrors.district = 'Obrigatório';
    if (!city) newErrors.city = 'Obrigatório';
    if (!state) newErrors.state = 'UF';
    if (email && !EMAIL.test(email)) newErrors.email = 'E-mail inválido';

    if (Object.keys(newErrors).length > 0) {
      setErrors(prev => ({ ...prev, ...newErrors }));
      return;
    }

    let chosen = draft.chosen;
    const fullQuery = [`${street}, ${number}`, district, `${city} - ${state}`, cep, 'Brasil'].filter(Boolean).join(', ');

    try {
      const gRes = await fetch(`/geocode?q=${encodeURIComponent(fullQuery)}`);
      const gData = await gRes.json();
      if (gData && gData.configured && gData.success) {
        chosen = { lat: Number(gData.lat), lng: Number(gData.lng) };
      }
    } catch {
      /* mantém chosen */
    }

    if (!chosen) {
      setErrors(prev => ({ ...prev, chosen: 'Marque o ponto no mapa.' }));
      return;
    }

    const fullAddress = [`${street}, ${number}`, district, `${city} - ${state}`, cep ? `CEP ${cep}` : '']
      .filter(Boolean)
      .join(', ');

    setDraft(prev => ({
      ...prev,
      stops: prev.stops.concat([
        {
          address: fullAddress,
          lat: chosen!.lat,
          lng: chosen!.lng,
          email
        }
      ]),
      chosen: null,
      cep: '',
      street: '',
      number: '',
      district: '',
      city: '',
      state: '',
      email: ''
    }));
    setSearchQuery('');
    setErrors(prev => ({
      ...prev,
      search: undefined,
      cep: undefined,
      street: undefined,
      number: undefined,
      district: undefined,
      city: undefined,
      state: undefined,
      chosen: undefined,
      email: undefined
    }));
    setSuggestions(null);
    drawTemp(null);
  };

  const move = (i: number) => {
    const s = draft.stops.slice();
    [s[i - 1], s[i]] = [s[i], s[i - 1]];
    setDraft({ stops: s });
  };

  const minStopsRequired = effectiveStart || effectiveEnd ? 1 : 2;

  const executeRouteCreation = async (
    resolvedStart: EndpointPoint | null,
    resolvedEnd: EndpointPoint | null,
    closeModal?: () => void
  ) => {
    if (closeModal) closeModal();
    setCreating(true);
    const before = new Set(P.S.routes.map((r: any) => r.id));
    try {
      await P.act.createRouteApi(draft.stops, draft.driverId, draft.name, {
        startLocation: resolvedStart ? { address: resolvedStart.address, lat: resolvedStart.lat, lng: resolvedStart.lng } : null,
        endLocation: resolvedEnd ? { address: resolvedEnd.address, lat: resolvedEnd.lat, lng: resolvedEnd.lng } : null,
        separateReturn: draft.separateReturn
      });
      const created = P.S.routes.find((r: any) => !before.has(r.id));
      const clean = newApiDraft(P);
      drafts.api = clean;
      setDraftState(clean);
      setStartText(clean.startPoint?.address || '');
      setEndText(clean.endPoint?.address || '');
      setSearchQuery('');
      setErrors({});
      setSuggestions(null);
      drawTemp(null);
      toast(`Rota ${created ? created.code : ''} criada e otimizada`, 'check');
      router.push(created ? '/routes/' + created.id : '/routes');
    } catch (e: any) {
      toast(e.message || 'Não foi possível criar a rota', 'alert');
      setCreating(false);
    }
  };

  // Modal Rico de Confirmação de Criação de Rota (Brand Book 2026 Minimal Edition)
  const create = async () => {
    let resolvedStart = draft.startPoint;
    let resolvedEnd = draft.separateReturn ? draft.endPoint : draft.startPoint;

    if (startText.trim() && (!resolvedStart || resolvedStart.address !== startText.trim())) {
      const res = await searchEndpoint('start', startText.trim());
      if (!res) return;
      resolvedStart = { address: res.address, lat: res.lat, lng: res.lng, isCompanyDefault: res.isCompanyDefault };
      if (!draft.separateReturn) resolvedEnd = resolvedStart;
    } else if (!startText.trim()) {
      resolvedStart = null;
      if (!draft.separateReturn) resolvedEnd = null;
    }

    if (draft.separateReturn) {
      if (endText.trim() && (!resolvedEnd || resolvedEnd.address !== endText.trim())) {
        const res = await searchEndpoint('end', endText.trim());
        if (!res) return;
        resolvedEnd = { address: res.address, lat: res.lat, lng: res.lng, isCompanyDefault: res.isCompanyDefault };
      } else if (!endText.trim()) {
        resolvedEnd = null;
      }
    }

    const isSameReturn = isSameEndpointCoord(resolvedStart, resolvedEnd);
    const assignedDriver = draft.driverId ? P.user(draft.driverId) : null;

    openModal(
      'Confirmar criação da rota',
      close => (
        <div className="rc-modal">
          {/* Grid Visual: Paradas de Entrega e Motorista */}
          <div className="rc-kpi-grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
            <div className="rc-kpi-box">
              <span>Paradas de Entrega</span>
              <b>{pad2(n)}</b>
            </div>
            <div className="rc-kpi-box">
              <span>Motorista</span>
              <b style={{ fontSize: 15, fontFamily: 'var(--font)' }}>{assignedDriver ? assignedDriver.name : 'Em aberto'}</b>
            </div>
          </div>

          {/* Caixas Visuais de Ponto de Partida (P) e Ponto de Retorno (C) */}
          <div className="rc-ep-grid">
            <div className="rc-ep-card pickup">
              <div className="rc-ep-top">
                <span className="rc-ep-title">
                  <span className="sl-n start">P</span>
                  Ponto de Partida
                </span>
              </div>
              <div className="rc-ep-addr">
                {resolvedStart ? resolvedStart.address : 'Início direto na 1ª parada'}
              </div>
            </div>

            <div className="rc-ep-card return">
              <div className="rc-ep-top">
                <span className="rc-ep-title">
                  <span className={isSameReturn ? 'sl-n pc' : 'sl-n end'}>{isSameReturn ? 'P/C' : 'C'}</span>
                  Ponto de Retorno
                </span>
              </div>
              <div className="rc-ep-addr">
                {resolvedEnd ? resolvedEnd.address : 'Encerra na última entrega'}
              </div>
            </div>
          </div>

          <div className="callout neutral" style={{ marginBottom: 16 }}>
            <Icon name="route" size="sm" />
            <span>Ao confirmar, a rota será otimizada e salva, com as informações acima</span>
          </div>

          <div className="row end wrap" style={{ gap: 10 }}>
            <button type="button" className="btn ghost" onClick={close}>
              Voltar e revisar
            </button>
            <button
              type="button"
              className="btn primary"
              onClick={() => executeRouteCreation(resolvedStart, resolvedEnd, close)}
            >
              <Icon name="check" size="sm" /> Confirmar e criar rota
            </button>
          </div>
        </div>
      ),
      { wide: true }
    );
  };

  return (
    <PageFrame
      active="routes"
      title="Nova rota"
      path={PATH}
      actions={
        <>
          <input
            ref={fileInputRef}
            type="file"
            accept=".csv,.json,application/json,text/csv"
            style={{ display: 'none' }}
            onChange={e => {
              const f = e.target.files?.[0];
              if (f) handleImportFile(f);
            }}
          />
          <button
            type="button"
            className="btn ghost"
            disabled={importing}
            onClick={() => fileInputRef.current?.click()}
          >
            {importing ? (
              <>
                <Icon name="refresh" size="sm spin" /> Importando…
              </>
            ) : (
              <>
                <Icon name="upload" size="sm" /> Importar .CSV / .JSON
              </>
            )}
          </button>
        </>
      }
    >
      <div className="grid g-1-1 new-route">
        <section className="card">
          {/* Barra visual de métricas em tempo real (Brand Book 2026) */}
          <div className="nr-metrics-strip">
            <div className="nr-metric">
              <span>Paradas de Entrega</span>
              <b>{pad2(n)}</b>
            </div>
            <div className="nr-metric">
              <span>Distância Estimada</span>
              <b>{num(estKm, 1)} km</b>
            </div>
            <div className="nr-metric">
              <span>Tempo Estimado</span>
              <b>{estMinutes ? `~${fmtMin(estMinutes)}` : '—'}</b>
            </div>
          </div>

          {/* =================================================================
              SEÇÃO: PONTO DE PARTIDA (P) E CHEGADA (C)
              ================================================================= */}
          <div className="ep-panel">
            <div className="ep-head">
              <div className="ep-title">
                <span className={ !draft.separateReturn ? 'sl-n pc' : 'sl-n start'}>
                  {!draft.separateReturn ? 'P/C' : 'P'}
                </span>
                <b>Partida &amp; Chegada</b>
                <span className="badge blue">{companyName}</span>
              </div>

              <button
                type="button"
                role="switch"
                aria-checked={draft.separateReturn}
                className={`toggle-btn ${draft.separateReturn ? 'on' : ''}`}
                onClick={toggleSeparateReturn}
              >
                <span className="toggle-track">
                  <span className="toggle-thumb" />
                </span>
                <span>Retorno diferente</span>
              </button>
            </div>

            {!draft.separateReturn ? (
              <div className={`ep-box ${mapTarget === 'start' ? 'active-target' : ''}`}>
                <div className="ep-box-top">
                  <span className="ep-label">
                    <span className="sl-n pc">P/C</span>
                    Partida e Chegada no mesmo ponto
                  </span>
                  <div className="ep-actions">
                    {companyDefault && (!draft.startPoint || draft.startPoint.address !== companyDefault.address) && (
                      <button
                        type="button"
                        className="link small"
                        style={{ fontSize: 12 }}
                        onClick={() => restoreCompanyEndpoint('both')}
                      >
                        <Icon name="building" size="xs" /> Empresa
                      </button>
                    )}
                    <button
                      type="button"
                      className="link small"
                      style={{ fontSize: 12, color: mapTarget === 'start' ? 'var(--primary)' : 'var(--muted)' }}
                      onClick={() => setMapTarget(mapTarget === 'start' ? 'stop' : 'start')}
                    >
                      <Icon name="target" size="xs" /> {mapTarget === 'start' ? 'Clique no mapa…' : 'Mapa'}
                    </button>
                    {(startText || draft.startPoint) && (
                      <button
                        type="button"
                        className="link small"
                        style={{ fontSize: 12, color: 'var(--muted)' }}
                        onClick={() => clearEndpoint('both')}
                      >
                        <Icon name="close" size="xs" /> Limpar
                      </button>
                    )}
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', gap: 8 }}>
                  <div className={`input ${errors.startPoint ? 'err' : ''}`}>
                    <Icon name="building" size="sm" />
                    <input
                      id="unifiedEndpointInput"
                      placeholder="CEP ou endereço de partida/chegada"
                      value={startText}
                      onChange={e => {
                        const val = e.target.value;
                        setStartText(val);
                        setEndText(val);
                        if (!val.trim()) {
                          setDraft(prev => ({ ...prev, startPoint: null, endPoint: null }));
                        }
                        if (errors.startPoint) setErrors(prev => ({ ...prev, startPoint: undefined }));
                      }}
                      onBlur={e => {
                        const val = e.target.value.trim();
                        if (val && (!draft.startPoint || draft.startPoint.address !== val)) {
                          searchEndpoint('start', val);
                        }
                      }}
                      onKeyDown={e => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          searchEndpoint('start');
                        }
                      }}
                    />
                  </div>
                  <button
                    className="btn ghost"
                    type="button"
                    onClick={() => searchEndpoint('start')}
                    disabled={searchingStart || !startText.trim()}
                  >
                    {searchingStart ? <Icon name="refresh" size="xs spin" /> : <Icon name="search" size="sm" />}
                  </button>
                </div>

                {errors.startPoint && <div style={{ fontSize: 11.5, color: 'var(--red)' }}>{errors.startPoint}</div>}

                {startSuggestions && startSuggestions.length > 0 && (
                  <div className="sug" style={{ marginTop: 2 }}>
                    {startSuggestions.map((item: any, i: number) => (
                      <button key={i} type="button" onClick={() => applyEndpointResult('start', item, startText)}>
                        <Icon name="pin" size="sm" />
                        <span>
                          {item.formattedAddress || `${item.street || ''}, ${item.number || ''}`}
                          <small>{[item.district, item.city, item.state].filter(Boolean).join(' · ')}</small>
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <div className="ep-split-grid">
                {/* Ponto de Partida (P) */}
                <div className={`ep-box ${mapTarget === 'start' ? 'active-target' : ''}`}>
                  <div className="ep-box-top">
                    <span className="ep-label">
                      <span className="sl-n start">P</span>
                      Ponto de Partida (Retirada)
                    </span>
                    <div className="ep-actions">
                      {companyDefault && (!draft.startPoint || draft.startPoint.address !== companyDefault.address) && (
                        <button
                          type="button"
                          className="link small"
                          style={{ fontSize: 12 }}
                          onClick={() => restoreCompanyEndpoint('start')}
                        >
                          <Icon name="building" size="xs" /> Empresa
                        </button>
                      )}
                      <button
                        type="button"
                        className="link small"
                        style={{ fontSize: 12, color: mapTarget === 'start' ? 'var(--primary)' : 'var(--muted)' }}
                        onClick={() => setMapTarget(mapTarget === 'start' ? 'stop' : 'start')}
                      >
                        <Icon name="target" size="xs" /> {mapTarget === 'start' ? 'Clique no mapa…' : 'Mapa'}
                      </button>
                      {(startText || draft.startPoint) && (
                        <button
                          type="button"
                          className="link small"
                          style={{ fontSize: 12, color: 'var(--muted)' }}
                          onClick={() => clearEndpoint('start')}
                        >
                          <Icon name="close" size="xs" />
                        </button>
                      )}
                    </div>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', gap: 8 }}>
                    <div className={`input ${errors.startPoint ? 'err' : ''}`}>
                      <Icon name="pin" size="sm" />
                      <input
                        id="splitStartInput"
                        placeholder="CEP ou endereço de partida (P)"
                        value={startText}
                        onChange={e => {
                          const val = e.target.value;
                          setStartText(val);
                          if (!val.trim()) setDraft(prev => ({ ...prev, startPoint: null }));
                          if (errors.startPoint) setErrors(prev => ({ ...prev, startPoint: undefined }));
                        }}
                        onBlur={e => {
                          const val = e.target.value.trim();
                          if (val && (!draft.startPoint || draft.startPoint.address !== val)) {
                            searchEndpoint('start', val);
                          }
                        }}
                        onKeyDown={e => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            searchEndpoint('start');
                          }
                        }}
                      />
                    </div>
                    <button
                      className="btn ghost"
                      type="button"
                      onClick={() => searchEndpoint('start')}
                      disabled={searchingStart || !startText.trim()}
                    >
                      {searchingStart ? <Icon name="refresh" size="xs spin" /> : <Icon name="search" size="sm" />}
                    </button>
                  </div>

                  {errors.startPoint && <div style={{ fontSize: 11.5, color: 'var(--red)' }}>{errors.startPoint}</div>}

                  {startSuggestions && startSuggestions.length > 0 && (
                    <div className="sug" style={{ marginTop: 2 }}>
                      {startSuggestions.map((item: any, i: number) => (
                        <button key={i} type="button" onClick={() => applyEndpointResult('start', item, startText)}>
                          <Icon name="pin" size="sm" />
                          <span>
                            {item.formattedAddress || `${item.street || ''}, ${item.number || ''}`}
                            <small>{[item.district, item.city, item.state].filter(Boolean).join(' · ')}</small>
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {/* Ponto de Chegada / Retorno (C) */}
                <div className={`ep-box ${mapTarget === 'end' ? 'active-target' : ''}`}>
                  <div className="ep-box-top">
                    <span className="ep-label">
                      <span className="sl-n end">C</span>
                      Ponto de Chegada (Retorno)
                    </span>
                    <div className="ep-actions">
                      {companyDefault && (!draft.endPoint || draft.endPoint.address !== companyDefault.address) && (
                        <button
                          type="button"
                          className="link small"
                          style={{ fontSize: 12 }}
                          onClick={() => restoreCompanyEndpoint('end')}
                        >
                          <Icon name="building" size="xs" /> Empresa
                        </button>
                      )}
                      <button
                        type="button"
                        className="link small"
                        style={{ fontSize: 12, color: mapTarget === 'end' ? 'var(--primary)' : 'var(--muted)' }}
                        onClick={() => setMapTarget(mapTarget === 'end' ? 'stop' : 'end')}
                      >
                        <Icon name="target" size="xs" /> {mapTarget === 'end' ? 'Clique no mapa…' : 'Mapa'}
                      </button>
                      {(endText || draft.endPoint) && (
                        <button
                          type="button"
                          className="link small"
                          style={{ fontSize: 12, color: 'var(--muted)' }}
                          onClick={() => clearEndpoint('end')}
                        >
                          <Icon name="close" size="xs" />
                        </button>
                      )}
                    </div>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', gap: 8 }}>
                    <div className={`input ${errors.endPoint ? 'err' : ''}`}>
                      <Icon name="pin" size="sm" />
                      <input
                        id="splitEndInput"
                        placeholder="CEP ou endereço de chegada/retorno (C)"
                        value={endText}
                        onChange={e => {
                          const val = e.target.value;
                          setEndText(val);
                          if (!val.trim()) setDraft(prev => ({ ...prev, endPoint: null }));
                          if (errors.endPoint) setErrors(prev => ({ ...prev, endPoint: undefined }));
                        }}
                        onBlur={e => {
                          const val = e.target.value.trim();
                          if (val && (!draft.endPoint || draft.endPoint.address !== val)) {
                            searchEndpoint('end', val);
                          }
                        }}
                        onKeyDown={e => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            searchEndpoint('end');
                          }
                        }}
                      />
                    </div>
                    <button
                      className="btn ghost"
                      type="button"
                      onClick={() => searchEndpoint('end')}
                      disabled={searchingEnd || !endText.trim()}
                    >
                      {searchingEnd ? <Icon name="refresh" size="xs spin" /> : <Icon name="search" size="sm" />}
                    </button>
                  </div>

                  {errors.endPoint && <div style={{ fontSize: 11.5, color: 'var(--red)' }}>{errors.endPoint}</div>}

                  {endSuggestions && endSuggestions.length > 0 && (
                    <div className="sug" style={{ marginTop: 2 }}>
                      {endSuggestions.map((item: any, i: number) => (
                        <button key={i} type="button" onClick={() => applyEndpointResult('end', item, endText)}>
                          <Icon name="pin" size="sm" />
                          <span>
                            {item.formattedAddress || `${item.street || ''}, ${item.number || ''}`}
                            <small>{[item.district, item.city, item.state].filter(Boolean).join(' · ')}</small>
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* =================================================================
              SEÇÃO: PARADAS DE ENTREGA + IMPORTADOR CSV/JSON
              ================================================================= */}
          <div className="card-head" style={{ marginBottom: 10 }}>
            <h3>Paradas de Entrega</h3>
            <span className="badge neutral mono-tag">{n} PARADAS</span>
          </div>

          {/* Faixa visual de Importação Drag & Drop / Arquivo (.CSV / .JSON) */}
          <div
            className={`nr-import-row ${dragOver ? 'drag-over' : ''}`}
            onDragOver={e => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={e => {
              e.preventDefault();
              setDragOver(false);
              const f = e.dataTransfer.files?.[0];
              if (f) handleImportFile(f);
            }}
          >
            <div className="nr-import-info">
              <Icon name="upload" size="sm" />
              <span>
                Importar paradas via <code>.CSV</code> ou <code>.JSON</code>
              </span>
            </div>
            <button
              type="button"
              className="btn ghost sm"
              disabled={importing}
              onClick={() => fileInputRef.current?.click()}
            >
              {importing ? 'Processando…' : 'Selecionar arquivo'}
            </button>
          </div>

          {/* Busca rápida de parada */}
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto auto', gap: 8, alignItems: 'center' }}>
              <div className={`input ${errors.search ? 'err' : ''}`}>
                <Icon name="search" size="sm" />
                <input
                  id="mainSearch"
                  placeholder="Buscar CEP ou endereço da parada…"
                  value={searchQuery}
                  onChange={e => {
                    setSearchQuery(e.target.value);
                    if (errors.search) setErrors(prev => ({ ...prev, search: undefined }));
                  }}
                  onKeyDown={e => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleSearch();
                    }
                  }}
                />
              </div>
              <button className="btn primary" type="button" onClick={handleSearch} disabled={searching}>
                {searching ? <Icon name="refresh" size="xs spin" /> : <Icon name="search" size="sm" />} Buscar
              </button>
              <button className="btn ghost" type="button" onClick={clearAll} title="Limpar campos">
                <Icon name="close" size="sm" />
              </button>
            </div>
            {errors.search && (
              <div style={{ marginTop: 4, fontSize: 11.5, color: 'var(--red)' }}>{errors.search}</div>
            )}

            {suggestions && suggestions.length > 0 && (
              <div className="sug" style={{ marginTop: 4, marginBottom: 8 }}>
                {suggestions.map((item: any, i: number) => (
                  <button key={i} type="button" onClick={() => applyGoogleSuggestion(item, searchQuery)}>
                    <Icon name="pin" size="sm" />
                    <span>
                      {item.formattedAddress || `${item.street || ''}, ${item.number || ''}`}
                      <small>{[item.district, item.city, item.state].filter(Boolean).join(' · ')}</small>
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Rua e Número */}
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 110px', gap: 10, marginTop: 10 }}>
            <div>
              <label className="lbl" htmlFor="street" style={{ marginTop: 0 }}>
                Rua / Logradouro *
              </label>
              <div className={`input ${errors.street ? 'err' : ''}`}>
                <input
                  id="street"
                  placeholder="Av. Francisco Glicério"
                  value={draft.street}
                  onChange={e => {
                    setDraft({ street: e.target.value });
                    if (errors.street) setErrors(prev => ({ ...prev, street: undefined }));
                  }}
                />
              </div>
            </div>

            <div>
              <label className="lbl" htmlFor="number" style={{ marginTop: 0 }}>
                Número *
              </label>
              <div className={`input ${errors.number ? 'err' : ''}`}>
                <input
                  ref={numberInputRef}
                  id="number"
                  placeholder="900"
                  value={draft.number}
                  onChange={e => {
                    setDraft({ number: e.target.value });
                    if (errors.number) setErrors(prev => ({ ...prev, number: undefined }));
                  }}
                  onBlur={e => {
                    const val = e.target.value.trim();
                    if (val && draft.street.trim() && draft.city.trim()) {
                      locateAddress(val);
                    }
                  }}
                  onKeyDown={e => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      const val = (e.target as HTMLInputElement).value.trim();
                      if (val && draft.street.trim() && draft.city.trim()) {
                        locateAddress(val);
                      }
                    }
                  }}
                />
              </div>
            </div>
          </div>

          {/* Bairro, Cidade e UF */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 72px', gap: 10, marginTop: 10 }}>
            <div>
              <label className="lbl" htmlFor="district" style={{ marginTop: 0 }}>
                Bairro *
              </label>
              <div className={`input ${errors.district ? 'err' : ''}`}>
                <input
                  id="district"
                  placeholder="Centro"
                  value={draft.district}
                  onChange={e => {
                    setDraft({ district: e.target.value });
                    if (errors.district) setErrors(prev => ({ ...prev, district: undefined }));
                  }}
                />
              </div>
            </div>

            <div>
              <label className="lbl" htmlFor="city" style={{ marginTop: 0 }}>
                Cidade *
              </label>
              <div className={`input ${errors.city ? 'err' : ''}`}>
                <input
                  id="city"
                  placeholder="Campinas"
                  value={draft.city}
                  onChange={e => {
                    setDraft({ city: e.target.value });
                    if (errors.city) setErrors(prev => ({ ...prev, city: undefined }));
                  }}
                />
              </div>
            </div>

            <div>
              <label className="lbl" htmlFor="state" style={{ marginTop: 0 }}>
                UF *
              </label>
              <div className={`input ${errors.state ? 'err' : ''}`}>
                <input
                  id="state"
                  placeholder="SP"
                  maxLength={2}
                  style={{ textTransform: 'uppercase' }}
                  value={draft.state}
                  onChange={e => {
                    setDraft({ state: e.target.value.toUpperCase() });
                    if (errors.state) setErrors(prev => ({ ...prev, state: undefined }));
                  }}
                />
              </div>
            </div>
          </div>

          {/* CEP, E-mail e Coordenada compactos */}
          <div style={{ display: 'grid', gridTemplateColumns: '125px 1fr 1fr', gap: 10, marginTop: 10 }}>
            <div>
              <label className="lbl" htmlFor="detailCep" style={{ marginTop: 0 }}>
                CEP
              </label>
              <div className={`input ${errors.cep ? 'err' : ''}`}>
                <input
                  id="detailCep"
                  placeholder="00000-000"
                  maxLength={9}
                  value={draft.cep}
                  onChange={e => {
                    let v = e.target.value.replace(/\D/g, '');
                    if (v.length > 8) v = v.slice(0, 8);
                    if (v.length > 5) v = v.replace(/^(\d{5})(\d{1,3})$/, '$1-$2');
                    setDraft({ cep: v });
                  }}
                />
              </div>
            </div>

            <div>
              <label className="lbl" htmlFor="em" style={{ marginTop: 0 }}>
                E-mail destinatário
              </label>
              <div className={`input ${errors.email ? 'err' : ''}`}>
                <input
                  id="em"
                  type="email"
                  placeholder="Opcional"
                  value={draft.email}
                  onChange={e => {
                    setDraft({ email: e.target.value });
                    if (errors.email) setErrors(prev => ({ ...prev, email: undefined }));
                  }}
                />
              </div>
            </div>

            <div>
              <div className="row between" style={{ marginBottom: 4 }}>
                <label className="lbl" style={{ margin: 0 }}>
                  Coordenada *
                </label>
                <button
                  type="button"
                  className="link"
                  style={{ fontSize: 11.5 }}
                  onClick={() => locateAddress()}
                  disabled={locating}
                >
                  {locating ? '…' : 'Localizar'}
                </button>
              </div>
              <div className={`input ${errors.chosen ? 'err' : ''}`}>
                <Icon name="pin" size="sm" />
                <input
                  readOnly
                  className="mono-tag"
                  value={draft.chosen ? `${draft.chosen.lat.toFixed(4)}, ${draft.chosen.lng.toFixed(4)}` : ''}
                  placeholder="Mapa"
                />
              </div>
            </div>
          </div>

          <div style={{ marginTop: 12 }}>
            <button className="btn primary block" type="button" onClick={add}>
              <Icon name="plus" size="sm" /> Adicionar parada à lista
            </button>
          </div>

          {/* Lista visual do roteiro: P -> 1..N -> C */}
          <div className="stop-list" style={{ marginTop: 14 }}>
            {effectiveStart && (
              <div className="sl endpoint-sl">
                <span className={samePC ? 'sl-n pc' : 'sl-n start'} title="Ponto de Partida">
                  {samePC ? 'P/C' : 'P'}
                </span>
                <span className="sl-main">
                  <b>{effectiveStart.address}</b>
                  <small className="mono-tag">
                    {samePC ? 'PARTIDA & CHEGADA' : 'PONTO DE PARTIDA · RETIRADA'} · {effectiveStart.lat.toFixed(4)},{' '}
                    {effectiveStart.lng.toFixed(4)}
                  </small>
                </span>
                <button
                  type="button"
                  className="icon-btn sm"
                  aria-label="Remover partida"
                  onClick={() => clearEndpoint('start')}
                >
                  <Icon name="close" size="sm" />
                </button>
              </div>
            )}

            {n > 0 ? (
              draft.stops.map((s, i) => (
                <div key={i} className="sl">
                  <span className="sl-n mono-tag">{pad2(i + 1)}</span>
                  <span className="sl-main">
                    <b>{s.address}</b>
                    <small className="mono-tag">
                      {s.lat.toFixed(4)}, {s.lng.toFixed(4)}
                      {s.email ? ' · ' + s.email : ''}
                    </small>
                  </span>
                  <button type="button" className="icon-btn sm" aria-label="Subir" disabled={i === 0} onClick={() => move(i)}>
                    ▲
                  </button>
                  <button
                    type="button"
                    className="icon-btn sm"
                    aria-label="Remover"
                    onClick={() => setDraft(prev => ({ ...prev, stops: prev.stops.filter((_, k) => k !== i) }))}
                  >
                    <Icon name="trash" size="sm" />
                  </button>
                </div>
              ))
            ) : (
              <p className="muted small" style={{ textAlign: 'center', padding: '16px 12px' }}>
                Nenhuma parada de entrega adicionada. Busque acima ou importe um arquivo <b>.CSV</b> / <b>.JSON</b>.
              </p>
            )}

            {effectiveEnd && !samePC && (
              <div className="sl endpoint-sl">
                <span className="sl-n end" title="Ponto de Chegada">
                  C
                </span>
                <span className="sl-main">
                  <b>{effectiveEnd.address}</b>
                  <small className="mono-tag">
                    PONTO DE CHEGADA · RETORNO · {effectiveEnd.lat.toFixed(4)}, {effectiveEnd.lng.toFixed(4)}
                  </small>
                </span>
                <button
                  type="button"
                  className="icon-btn sm"
                  aria-label="Remover chegada"
                  onClick={() => clearEndpoint('end')}
                >
                  <Icon name="close" size="sm" />
                </button>
              </div>
            )}
          </div>
        </section>

        <div className="stack">
          <section className="card pad0">
            <div className="card-head pad">
              <h3>Mapa do Trajeto</h3>
              <span className="mono-tag muted">
                {mapTarget === 'start'
                  ? 'CLIQUE NO MAPA: PARTIDA (P)'
                  : mapTarget === 'end'
                    ? 'CLIQUE NO MAPA: CHEGADA (C)'
                    : `${n} PARADAS · ${num(estKm, 1)} KM`}
              </span>
            </div>
            <GeoMap
              P={P}
              routes={[pseudo]}
              scrollZoom
              tempMarker={draft.chosen}
              onMapClick={(lat, lng) => mark(lat, lng)}
              onReady={(map, LOrGoogle) => {
                mapRef.current = { map, L: LOrGoogle };
              }}
            />
          </section>

          <section className="card">
            <div className="card-head">
              <h3>Identificação &amp; Motorista</h3>
              <button
                type="button"
                className="btn ghost sm"
                onClick={() =>
                  newDriverModal(P, router, (createdDriver: any) => {
                    if (createdDriver && createdDriver.id) {
                      setDraft({ driverId: createdDriver.id });
                    }
                  })
                }
              >
                <Icon name="plus" size="xs" /> Cadastrar motorista
              </button>
            </div>

            <div style={{ marginBottom: 12 }}>
              <label className="lbl" htmlFor="routeName" style={{ marginTop: 0 }}>
                Nome da rota
              </label>
              <div className="input">
                <Icon name="route" size="sm" />
                <input
                  id="routeName"
                  placeholder="Opcional (ex.: Rota Campinas Centro)"
                  value={draft.name}
                  onChange={e => setDraft({ name: e.target.value })}
                />
              </div>
            </div>

            <DriverPicker
              P={P}
              value={draft.driverId}
              onPick={id => setDraft({ driverId: id })}
              sub={d => d.phone || d.email || 'Motorista'}
            />

            <button
              type="button"
              className="btn primary block lg"
              style={{ marginTop: 14 }}
              disabled={n < minStopsRequired || creating}
              onClick={create}
            >
              {creating ? (
                <>
                  <Icon name="refresh" size="sm spin" /> Otimizando rota…
                </>
              ) : (
                <>
                  <Icon name="check" size="sm" /> Revisar e criar rota ({plural(n, 'parada', 'paradas')})
                </>
              )}
            </button>
          </section>
        </div>
      </div>
    </PageFrame>
  );
}
