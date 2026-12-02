'use client';
/*
 * Detalhe da rota: mapa, situação, dados, paradas e linha do tempo; atribuir, cancelar, excluir.
 */
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import PageFrame, { NotFound } from '@/components/Shell';
import { Icon } from '@/components/Icon';
import { RouteFlags, StatusBadge } from '@/components/common';
import GeoMap from '@/components/maps/GeoMap';
import { RouteSvg } from '@/components/maps/LiveMap';
import { stopModal, assignModal, priorityModal, incidentModal, editRouteNameModal } from '@/components/modals';
import { useOrbi } from '@/lib/orbi/useOrbi';
import { confirmDialog, downloadCSV, downloadJSON, openModal, toast } from '@/lib/orbi/ui';
import { num, money, rel, hhmm, date, fmtMin, pad2, ROUTE_STATUS, STOP_STATUS, PRIORITY, OWNERSHIP } from '@/lib/orbi/format';

export default function RoutePage() {
  const P = useOrbi();
  const router = useRouter();
  const { id } = useParams<{ id: string }>();
  const r = P.route(decodeURIComponent(id));
  if (!r) return <NotFound />;
  const inf = P.routeInfo(r); const d = P.user(r.driverId); const h = P.health(r);
  const canDelete = ['CREATED', 'ASSIGNED', 'DELAYED'].concat(P.API ? ['CANCELLED'] : []).includes(r.status);
  const canCancel = P.API && !['COMPLETED', 'CANCELLED'].includes(r.status);
  const unread = P.unreadChat(r.id, P.me());

  const pickupStop = r.stops.find((s: any) => s.isPickup) || null;
  const returnStop = r.stops.find((s: any) => s.isReturn) || null;
  const samePC =
    Boolean(pickupStop && returnStop) &&
    ((Math.abs(Number(pickupStop.lat) - Number(returnStop.lat)) < 0.00015 &&
      Math.abs(Number(pickupStop.lng) - Number(returnStop.lng)) < 0.00015) ||
      String(pickupStop.street || '').trim().toLowerCase() === String(returnStop.street || '').trim().toLowerCase());

  const stopLabel = (s: any, i: number) =>
    s.isPickup ? 'Ponto de Partida (P)' : s.isReturn ? 'Ponto de Chegada (C)' : `Parada #${pad2(s.deliveryOrder ?? i + 1)}`;

  const log: [string, string, string][] = [];
  if (r.createdAt) log.push([r.createdAt, 'Rota criada', 'route']);
  if (r.startedAt) log.push([r.startedAt, 'Rota iniciada após retirada (P)', 'truck']);
  r.stops.forEach((s: any, i: number) => {
    if (s.at)
      log.push([
        s.at,
        `${stopLabel(s, i)} · ${STOP_STATUS[s.status][0].toLowerCase()}${s.reason ? ' · ' + s.reason : ''}`,
        s.status === 'COMPLETED' ? 'check' : s.status === 'SKIPPED' ? 'skip' : 'xcircle'
      ]);
  });
  P.chatOf(r.id).filter((m: any) => m.kind !== 'text').forEach((m: any) => log.push([m.at, m.kind === 'priority' ? 'Alerta de prioridade enviado' : m.kind === 'ack' ? 'Motorista confirmou “Ciente”' : m.kind === 'sos' ? 'Alerta de segurança: ' + m.text : m.text, m.kind === 'sos' ? 'shield' : m.kind === 'priority' ? 'zap' : 'info']));
  if (r.finishedAt) log.push([r.finishedAt, 'Rota concluída', 'check']);
  log.sort((a, b) => Date.parse(b[0]) - Date.parse(a[0]));

  const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

  // Obtém paradas separadas com entregas na ordem original de preenchimento (pré-otimização)
  const getPreOptimizationStops = () => {
    const pickup = r.stops.find((s: any) => s.isPickup);
    const ret = r.stops.find((s: any) => s.isReturn);
    const deliveries = r.stops.filter((s: any) => !s.isPickup && !s.isReturn);

    // Ordena as entregas pela sequência original de preenchimento pré-otimização
    const sortedDeliveries = deliveries.slice().sort((a: any, b: any) => {
      const orderA = a.originalOrder != null ? Number(a.originalOrder) : (a.deliveryOrder ?? 0);
      const orderB = b.originalOrder != null ? Number(b.originalOrder) : (b.deliveryOrder ?? 0);
      return orderA - orderB;
    });

    return { pickup, ret, deliveries: sortedDeliveries };
  };

  // Exporta a rota em CSV na ordem original de preenchimento pré-otimização (ordem;tipo;endereco;latitude;longitude;email;status;horario;motivo)
  const exportRouteCsv = () => {
    const { pickup, ret, deliveries } = getPreOptimizationStops();
    const header = ['ordem', 'tipo', 'endereco', 'latitude', 'longitude', 'email', 'status', 'horario', 'motivo'];

    const formatRow = (s: any, orderVal: string | number, roleVal: string) => {
      const addrVal = P.stopAddr(s);
      const latVal = isFinite(Number(s.lat)) ? Number(s.lat).toFixed(6) : '';
      const lngVal = isFinite(Number(s.lng)) ? Number(s.lng).toFixed(6) : '';
      const emailVal = !s.isPickup && !s.isReturn && EMAIL_RE.test(String(s.recipient || '')) ? String(s.recipient) : (s.email || '');
      const statusVal = STOP_STATUS[s.status] ? STOP_STATUS[s.status][0] : s.status;
      const timeVal = s.at ? hhmm(s.at) : '';
      const reasonVal = s.reason || '';
      return [orderVal, roleVal, addrVal, latVal, lngVal, emailVal, statusVal, timeVal, reasonVal];
    };

    const rows: (string | number)[][] = [];

    // 1. Ponto de Partida (P)
    if (pickup) {
      rows.push(formatRow(pickup, 'P', 'PARTIDA'));
    }

    // 2. Paradas de entrega na ordem original pré-otimização
    deliveries.forEach((s: any, idx: number) => {
      const originalNum = s.originalOrder != null && s.originalOrder > 0 ? s.originalOrder : idx + 1;
      rows.push(formatRow(s, originalNum, 'ENTREGA'));
    });

    // 3. Ponto de Chegada (C)
    if (ret) {
      rows.push(formatRow(ret, 'C', 'CHEGADA'));
    }

    // Fallback caso não haja separação de endpoints
    if (!pickup && !ret && deliveries.length === 0) {
      r.stops.forEach((s: any, i: number) => {
        const orderVal = s.isPickup ? 'P' : s.isReturn ? 'C' : (s.originalOrder ?? s.deliveryOrder ?? i + 1);
        const roleVal = s.isPickup ? 'PARTIDA' : s.isReturn ? 'CHEGADA' : 'ENTREGA';
        rows.push(formatRow(s, orderVal, roleVal));
      });
    }

    downloadCSV(`orbi-${r.code}.csv`, [header].concat(rows as any));
    toast('Rota exportada em .CSV (ordem original de preenchimento)', 'download');
  };

  // Exporta a rota em JSON na ordem original de preenchimento pré-otimização (startLocation, endLocation, separateReturn, stops)
  const exportRouteJson = () => {
    const { pickup, ret, deliveries } = getPreOptimizationStops();

    const deliveryStops = deliveries.map((s: any, idx: number) => {
      const addr = P.stopAddr(s);
      const emailVal = EMAIL_RE.test(String(s.recipient || '')) ? String(s.recipient) : (s.email || '');
      const originalNum = s.originalOrder != null && s.originalOrder > 0 ? s.originalOrder : idx + 1;
      return {
        id: idx,
        originalIndex: idx,
        order: originalNum,
        role: 'ENTREGA',
        name: addr.split(',')[0] || `Parada ${idx + 1}`,
        address: addr,
        formattedAddress: addr,
        latitude: Number(s.lat),
        longitude: Number(s.lng),
        recipientEmail: emailVal || null
      };
    });

    const payload = {
      name: r.name || r.code,
      separateReturn: !samePC && Boolean(pickup && ret),
      startLocation: pickup
        ? {
            role: 'PARTIDA',
            address: P.stopAddr(pickup),
            latitude: Number(pickup.lat),
            longitude: Number(pickup.lng)
          }
        : null,
      endLocation: ret
        ? {
            role: 'CHEGADA',
            address: P.stopAddr(ret),
            latitude: Number(ret.lat),
            longitude: Number(ret.lng)
          }
        : null,
      stops: deliveryStops
    };
    downloadJSON(`orbi-${r.code}.json`, payload);
    toast('Rota exportada em .JSON (ordem original de preenchimento)', 'download');
  };

  const openExportModal = () => {
    openModal(`Exportar rota · ${r.code}`, close => (
      <div className="row wrap" style={{ gap: 10 }}>
        <button
          type="button"
          className="btn primary grow"
          onClick={() => {
            exportRouteCsv();
            close();
          }}
        >
          <Icon name="download" size="sm" /> Exportar para .csv
        </button>
        <button
          type="button"
          className="btn ghost grow"
          onClick={() => {
            exportRouteJson();
            close();
          }}
        >
          <Icon name="download" size="sm" /> Exportar para .json
        </button>
      </div>
    ));
  };
  // volta para a lista antes de excluir (senão a página mostraria "não encontrado" por um instante)
  const del = () => confirmDialog(`Excluir ${r.code}?`, 'A rota e as paradas serão removidas. O motorista deixa de ver esta rota.', 'Excluir', true, () => {
    router.push('/routes');
    P.act.deleteRoute(r.id).then(() => { if (!P.API) toast('Rota excluída', 'trash'); });
  });
  const cancel = () => confirmDialog(`Cancelar ${r.code}?`, 'A rota e as entregas pendentes ficam canceladas. O motorista verá a mudança no app.', 'Cancelar rota', true, () => P.act.cancelRoute(r.id));

  return (
    <PageFrame active="routes" title={`Rota ${r.code}`} path={[{ href: '/routes', label: 'Rotas' }]} noHead>
      <div className="page-head">
        <Link className="icon-btn" href="/routes" aria-label="Voltar"><Icon name="back" /></Link>
        <div className="ph-main">
          <div className="row wrap align-center" style={{ gap: 8 }}>
            <h2>{r.code}</h2>
            <button className="icon-btn sm" aria-label="Editar nome da rota" data-tip="Editar nome da rota" onClick={() => editRouteNameModal(P, r)}>
              <Icon name="edit" size="sm" />
            </button>
          </div>
          <span className="row wrap" style={{ gap: 6 }}><StatusBadge map={ROUTE_STATUS} st={r.status} /><RouteFlags P={P} r={r} /></span>
        </div>
        <div className="row wrap ph-actions">
          <button className="btn ghost" onClick={() => editRouteNameModal(P, r)}><Icon name="edit" size="sm" /> Renomear</button>
          {!P.API && <>
            <button className="btn ghost" disabled={!d || r.status === 'COMPLETED'} onClick={() => priorityModal(P, r)}><Icon name="zap" size="sm" /> Prioridade</button>
            <Link className={`btn ghost ${d ? '' : 'disabled'}`} href={'/messages/' + r.id}><Icon name="chat" size="sm" /> Mensagem{unread ? <> <em className="pill-n">{unread}</em></> : null}</Link>
          </>}
          <button className="btn ghost" disabled={['COMPLETED', 'CANCELLED'].includes(r.status)} onClick={() => assignModal(P, r)}><Icon name="users" size="sm" /> {d ? 'Trocar motorista' : 'Atribuir'}</button>
          <button className="btn ghost" aria-label="Exportar rota" data-tip="Exportar rota (.CSV / .JSON)" onClick={openExportModal}><Icon name="download" size="sm" /> Exportar</button>
          {canCancel && <button className="btn ghost danger-t" onClick={cancel}><Icon name="xcircle" size="sm" /> Cancelar rota</button>}
          {canDelete && <button className="btn ghost danger-t" aria-label="Excluir rota" data-tip="Excluir rota" onClick={del}><Icon name="trash" size="sm" /></button>}
        </div>
      </div>
      {r.priority && r.status !== 'COMPLETED' && (
        <div className={`callout ${r.priority.level === 'URGENT' ? 'red' : 'amber'}`}><Icon name="zap" size="sm" /><span><b>{PRIORITY[r.priority.level][0]}</b> · “{r.priority.message}” · enviado {rel(r.priority.at)} · {r.priority.requireAck ? (r.priority.ackAt ? `motorista ciente às ${hhmm(r.priority.ackAt)}` : 'aguardando “Ciente”') : 'sem confirmação'}</span></div>
      )}
      <div className="grid g-2-1">
        <section className="card pad0"><GeoMap P={P} routes={[r]} className="map-host tall" /></section>
        <div className="stack">
          <section className={`card health ${h.worst}`}>
            <div className="card-head"><h3><span className={`hdot ${h.worst}`} /> Situação da rota</h3><span className={`badge ${h.worst === 'ok' ? 'green' : h.worst === 'warn' ? 'amber' : 'red'}`}>{({ ok: 'Tudo certo', warn: 'Atenção', bad: 'Ação necessária' } as any)[h.worst]}</span></div>
            {h.checks.map((c: any, i: number) => <div key={i} className={`hc-row ${c[0]}`}><Icon name={c[0] === 'ok' ? 'check' : 'alert'} size="sm" /><span><b>{c[1]}</b><small>{c[2]}</small></span></div>)}
            {h.inc ? <button className="btn danger block sm" style={{ marginTop: 10 }} onClick={() => incidentModal(P, h.inc)}><Icon name="shield" size="sm" /> Ver alerta de segurança</button>
              : r.status === 'DELAYED' && !r.priority ? <button className="btn primary block sm" style={{ marginTop: 10 }} onClick={() => priorityModal(P, r)}><Icon name="zap" size="sm" /> Enviar alerta de prioridade</button>
                : !d && r.status !== 'CANCELLED' ? <button className="btn primary block sm" style={{ marginTop: 10 }} onClick={() => assignModal(P, r)}>Atribuir motorista</button> : null}
          </section>
          <section className="card"><div className="kv compact">
            <div><span>Motorista</span><b>{d ? <Link href={'/drivers/' + d.id}>{d.name}</Link> : '—'}</b></div>
            {P.API ? <div><span>Telefone</span><b>{d && d.phone ? d.phone : '—'}</b></div>
              : <div><span>Veículo</span><b>{d ? `${d.vehicle} · ${OWNERSHIP[P.vehicleOf(d).ownership][0].toLowerCase()}` : '—'}</b></div>}
            <div><span>{P.API ? 'Criação' : 'Janela'}</span><b>{r.window}</b></div>
            <div><span>Paradas</span><b>{inf.handled}/{inf.total} · {inf.done} entregues</b></div>
            <div><span>Distância</span><b>{num(inf.km, 1)} km</b></div>
            {inf.baselineKm > 0 && <div><span>Distância original</span><b>{num(inf.baselineKm, 1)} km</b></div>}
            {inf.savedKm > 0 && <div><span>Km economizados</span><b><span className="txt-green">−{num(inf.savedKm, 1)} km</span> (-{inf.savedKmPct}%)</b></div>}
            <div><span>Tempo de rota estimada</span><b>~{fmtMin(inf.estimatedMinutes)}</b></div>
            <div><span>Duração da rota</span><b>{r.status === 'COMPLETED' ? inf.completedDurationLabel : <span className="muted">Ao finalizar a rota</span>}</b></div>
            <div><span>Custo de combustível</span><b>{money(inf.fuelCost)} · {num(inf.fuelLiters, 1)} L</b></div>
            <div><span>Economia de combustível</span><b><span className="txt-green">{money(inf.fuelSavings)}</span> · {num(inf.fuelSavedLiters, 1)} L (-{inf.fuelSavingsPct}%)</b></div>
            <div><span>Custo operacional total</span><b>{money(inf.cost)}</b></div>
            <div><span>Criada</span><b>{rel(r.createdAt)}{r.startedAt ? ' · iniciada às ' + hhmm(r.startedAt) : ''}</b></div>
          </div></section>
        </div>
      </div>
      <div className="grid g-2-1">
        <section className="card pad0">
          <div className="card-head pad">
            <h3>Trajeto · Partida (P), Paradas ({inf.total}) &amp; Chegada (C)</h3>
            <span className="muted small">P e C não entram na contagem de paradas</span>
          </div>
          <table className="tbl"><thead><tr><th>#</th><th>Endereço</th><th>Papel / Destinatário</th><th>Status</th><th>Registro</th><th /></tr></thead>
            <tbody>{r.stops.map((s: any, i: number) => (
              <tr
                key={s.id}
                tabIndex={0}
                style={s.isPickup || s.isReturn ? { background: 'var(--card-2)' } : undefined}
                onClick={() => stopModal(r, s)}
                onKeyDown={e => { if (e.key === 'Enter') stopModal(r, s); }}
              >
                <td data-l="#">
                  {s.isPickup ? (
                    <span className={samePC ? 'sl-n pc' : 'sl-n start'} title="Ponto de Partida · Retirada">
                      {samePC ? 'P/C' : 'P'}
                    </span>
                  ) : s.isReturn ? (
                    <span className="sl-n end" title="Ponto de Chegada · Retorno">C</span>
                  ) : (
                    <b className="mono-tag">{pad2(s.deliveryOrder ?? i + 1)}</b>
                  )}
                </td>
                <td data-l="Endereço">
                  <b>{P.stopAddr(s)}</b>
                  {s.district && <small className="block muted">{s.district}</small>}
                </td>
                <td data-l="Papel / Destinatário">
                  {s.isPickup ? (
                    <span className="badge blue">Partida · Retirada</span>
                  ) : s.isReturn ? (
                    <span className="badge neutral">Chegada · Retorno</span>
                  ) : (
                    s.recipient
                  )}
                </td>
                <td data-l="Status">
                  <span className="row wrap" style={{ gap: 4 }}>
                    <StatusBadge map={STOP_STATUS} st={s.status} />
                    {s.review && s.review.status === 'REQUESTED' && <span className="badge violet">Revisão</span>}
                    {(s.comments || []).length > 0 && <span className="badge neutral"><Icon name="chat" size="xs" /> {s.comments.length}</span>}
                  </span>
                </td>
                <td data-l="Registro">{s.at ? hhmm(s.at) : '—'}{s.reason ? <small className={`block txt-${STOP_STATUS[s.status][1]}`}>{s.reason}</small> : s.proof ? <small className="block muted">por {s.proof.receiver}</small> : null}</td>
                <td className="chev"><Icon name="chev" size="sm" /></td>
              </tr>
            ))}</tbody></table></section>
        <section className="card"><div className="card-head"><h3>Linha do tempo</h3></div>
          <div className="timeline">{log.length ? log.map((l, i) => (
            <div key={i} className="tl"><span className="tl-ic"><Icon name={l[2]} size="xs" /></span><span><b>{l[1]}</b><small>{date(l[0])} às {hhmm(l[0])} · {rel(l[0])}</small></span></div>
          )) : <p className="muted small">Sem eventos.</p>}</div></section>
      </div>
    </PageFrame>
  );
}
