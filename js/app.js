/* =====================================================================
   SIMICH - app.js  (fase 1)
   Login · Inicio · Presupuestos · Clientes / Cta cte · Cobros · Cheques
   Productos y precios · Listas · Datos de la empresa
   ===================================================================== */
const sb = supabase.createClient(SIMICH_CONFIG.SUPABASE_URL, SIMICH_CONFIG.SUPABASE_KEY);

/* ---------------- utilidades ---------------- */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtMoney = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', minimumFractionDigits: 2 });
const money = n => fmtMoney.format(Number(n || 0));
const numFmt = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 2 });
const num = n => numFmt.format(Number(n || 0));
const hoy = () => new Date().toLocaleDateString('sv-SE');           // YYYY-MM-DD local
const fdate = d => d ? d.slice(0, 10).split('-').reverse().join('/') : '';
const parseNum = v => { if (v === '' || v == null) return 0; return Number(String(v).replace(/\./g, '').replace(',', '.')) || 0; };
const estadoBadge = e => `<span class="badge b-${e}">${esc(String(e).replace('_', ' '))}</span>`;

function toast(msg, err = false) {
  const t = $('#toast'); t.textContent = msg; t.className = 'toast show' + (err ? ' err' : '');
  clearTimeout(t._h); t._h = setTimeout(() => t.className = 'toast', err ? 5000 : 2500);
}
// Ejecuta una consulta de Supabase y lanza error legible
async function q(promise) {
  const { data, error } = await promise;
  if (error) { console.error(error); toast(error.message, true); throw error; }
  return data;
}
function modal(html, { wide = false } = {}) {
  const root = $('#modalRoot');
  root.innerHTML = `<div class="modal-bg"><div class="modal ${wide ? 'wide' : ''}">${html}</div></div>`;
  const bg = root.firstElementChild;
  bg.addEventListener('mousedown', e => { if (e.target === bg) closeModal(); });
  $$('[data-close]', bg).forEach(b => b.onclick = closeModal);
  return bg.firstElementChild;
}
const closeModal = () => $('#modalRoot').innerHTML = '';
const formData = form => Object.fromEntries(new FormData(form).entries());
const opts = (rows, sel, label = 'nombre', empty = null) =>
  (empty !== null ? `<option value="">${esc(empty)}</option>` : '') +
  rows.map(r => `<option value="${r.id}" ${String(r.id) === String(sel) ? 'selected' : ''}>${esc(r[label])}</option>`).join('');

/* ---------------- caché de maestros ---------------- */
const cache = {};
async function listas(force) { if (force || !cache.listas) cache.listas = await q(sb.from('listas_precios').select('*').order('id')); return cache.listas; }
async function clientes(force) { if (force || !cache.clientes) cache.clientes = await q(sb.from('clientes').select('*').eq('activo', true).order('nombre')); return cache.clientes; }
async function empresa() { if (!cache.empresa) cache.empresa = await q(sb.from('empresa').select('*').eq('id', 1).single()); return cache.empresa; }

/* ---------------- auth ---------------- */
async function initAuth() {
  const { data: { session } } = await sb.auth.getSession();
  showApp(!!session, session?.user?.email);
  sb.auth.onAuthStateChange((_e, s) => showApp(!!s, s?.user?.email));
}
function showApp(logged, email) {
  $('#login').classList.toggle('hidden', logged);
  $('#app').classList.toggle('hidden', !logged);
  if (logged) { $('#userEmail').textContent = email || ''; route(); }
}
$('#loginForm').onsubmit = async e => {
  e.preventDefault(); $('#loginError').textContent = '';
  const f = formData(e.target);
  const { error } = await sb.auth.signInWithPassword({ email: f.email, password: f.password });
  if (error) $('#loginError').textContent = 'Usuario o contraseña incorrectos';
};
$('#logout').onclick = () => sb.auth.signOut();
$('#cambiarPass').onclick = () => {
  const m = modal(`<h3>Cambiar contraseña</h3>
    <form id="f"><label>Nueva contraseña<input type="password" name="p1" required minlength="8" autocomplete="new-password"></label>
      <label style="margin-top:.6rem">Repetir contraseña<input type="password" name="p2" required minlength="8" autocomplete="new-password"></label>
      <p class="muted small">Mínimo 8 caracteres.</p>
      <div class="modal-actions"><button type="button" class="btn" data-close>Cancelar</button><button class="btn primary">Cambiar</button></div></form>`);
  $('#f', m).onsubmit = async e => {
    e.preventDefault(); const f = e.target;
    if (f.p1.value !== f.p2.value) { toast('Las contraseñas no coinciden', true); return; }
    const { error } = await sb.auth.updateUser({ password: f.p1.value });
    if (error) { toast(error.message, true); return; }
    closeModal(); toast('Contraseña cambiada');
  };
};
$('#menuBtn').onclick = () => $('.sidebar').classList.toggle('open');

/* ---------------- router ---------------- */
const routes = {};
async function route() {
  if ($('#app').classList.contains('hidden')) return;
  const [name, arg] = (location.hash.replace('#/', '') || 'inicio').split('/');
  $$('#nav a').forEach(a => a.classList.toggle('active', a.dataset.r === name));
  $('.sidebar').classList.remove('open');
  const main = $('#main');
  main.innerHTML = '<p class="muted">Cargando…</p>';
  try { await (routes[name] || routes.inicio)(main, arg); }
  catch (e) { main.innerHTML = `<p class="error">Error: ${esc(e.message || e)}</p>`; }
}
window.addEventListener('hashchange', route);
const go = h => { if (location.hash === h) route(); else location.hash = h; };

/* =====================================================================
   INICIO
   ===================================================================== */
routes.inicio = async main => {
  const [saldos, cheques, pend] = await Promise.all([
    q(sb.from('v_saldos_clientes').select('saldo')),
    q(sb.from('v_cheques_cartera').select('importe,dias_para_cobro')),
    q(sb.from('presupuestos').select('id', { count: 'exact' }).in('estado', ['borrador', 'enviado'])),
  ]);
  const aCobrar = saldos.reduce((a, r) => a + Math.max(0, +r.saldo), 0);
  const cartera = cheques.reduce((a, r) => a + +r.importe, 0);
  const prox = cheques.filter(c => c.dias_para_cobro <= 7);
  main.innerHTML = `
    <h2>Inicio</h2>
    <div class="kpis">
      <div class="kpi"><div class="muted small">Saldo a cobrar a clientes</div><div class="v">${money(aCobrar)}</div></div>
      <div class="kpi"><div class="muted small">Cheques en cartera (${cheques.length})</div><div class="v">${money(cartera)}</div></div>
      <div class="kpi"><div class="muted small">Cheques a cobrar en 7 días</div><div class="v">${money(prox.reduce((a, r) => a + +r.importe, 0))}</div></div>
      <div class="kpi"><div class="muted small">Presupuestos pendientes</div><div class="v">${pend.length}</div></div>
    </div>
    <div class="toolbar">
      <button class="btn primary" onclick="go('#/presupuesto/nuevo')">+ Nuevo presupuesto</button>
      <button class="btn" onclick="nuevoCobro()">+ Registrar cobro</button>
    </div>`;
};

/* =====================================================================
   LISTAS DE PRECIOS
   ===================================================================== */
routes.listas = async main => {
  const ls = await listas(true);
  main.innerHTML = `
    <h2>Listas de precios</h2>
    <div class="toolbar"><button class="btn primary" id="nl">+ Nueva lista</button></div>
    <div class="table-wrap"><table>
      <thead><tr><th>Nombre</th><th>Activa</th><th></th></tr></thead>
      <tbody>${ls.map(l => `<tr><td>${esc(l.nombre)}</td><td>${l.activa ? 'Sí' : 'No'}</td>
        <td class="right"><button class="btn small" data-ed="${l.id}">Editar</button></td></tr>`).join('')}</tbody>
    </table></div>
    <p class="muted small">Cada cliente tiene asignada una lista. Los precios se cargan en "Productos y precios".</p>`;
  const editar = l => {
    const m = modal(`<h3>${l ? 'Editar' : 'Nueva'} lista</h3>
      <form id="f"><label>Nombre<input name="nombre" required value="${esc(l?.nombre)}"></label>
      <label style="grid-template-columns:auto 1fr;align-items:center;margin-top:.6rem"><input type="checkbox" name="activa" ${!l || l.activa ? 'checked' : ''} style="width:auto"> Activa</label>
      <div class="modal-actions"><button type="button" class="btn" data-close>Cancelar</button><button class="btn primary">Guardar</button></div></form>`);
    $('#f', m).onsubmit = async e => {
      e.preventDefault();
      const row = { nombre: e.target.nombre.value.trim(), activa: e.target.activa.checked };
      await q(l ? sb.from('listas_precios').update(row).eq('id', l.id) : sb.from('listas_precios').insert(row));
      closeModal(); toast('Lista guardada'); route();
    };
  };
  $('#nl').onclick = () => editar(null);
  $$('[data-ed]').forEach(b => b.onclick = () => editar(ls.find(l => l.id == b.dataset.ed)));
};

/* =====================================================================
   PRODUCTOS Y PRECIOS
   ===================================================================== */
routes.productos = async main => {
  const [ls, prods, precios] = await Promise.all([
    listas(true),
    q(sb.from('productos').select('*').order('orden').order('nombre')),
    q(sb.from('producto_precios').select('*')),
  ]);
  const lsAct = ls.filter(l => l.activa);
  const pmap = {}; precios.forEach(p => pmap[p.producto_id + '_' + p.lista_id] = p.precio);
  const cats = [...new Set(prods.map(p => p.categoria).filter(Boolean))].sort();
  let mostrarInactivos = false;

  const render = () => {
    const rows = prods.filter(p => mostrarInactivos || p.activo);
    main.innerHTML = `
      <h2>Productos y precios</h2>
      <div class="toolbar">
        <button class="btn primary" id="np">+ Nuevo producto</button>
        <button class="btn" id="aum">Aumento masivo %</button>
        <span class="grow"></span>
        <label style="grid-template-columns:auto auto;align-items:center"><input type="checkbox" id="inac" style="width:auto" ${mostrarInactivos ? 'checked' : ''}> Ver inactivos</label>
      </div>
      <div class="table-wrap"><table>
        <thead><tr><th>Producto</th><th>Categoría</th><th class="num">Stock</th>
          ${lsAct.map(l => `<th class="num">${esc(l.nombre)}</th>`).join('')}<th></th></tr></thead>
        <tbody>${rows.map(p => `<tr ${p.activo ? '' : 'class="muted"'}>
          <td>${esc(p.nombre)}</td><td>${esc(p.categoria)}</td><td class="num">${num(p.stock_unidades)}</td>
          ${lsAct.map(l => `<td class="num"><input class="num" data-p="${p.id}" data-l="${l.id}" value="${pmap[p.id + '_' + l.id] ?? ''}" inputmode="decimal"></td>`).join('')}
          <td class="right" style="white-space:nowrap"><button class="btn small" data-hist="${p.id}">Historial</button>
            <button class="btn small" data-ed="${p.id}">Editar</button></td></tr>`).join('')}
        </tbody></table></div>
      <p class="muted small">Los precios se guardan solos al salir de la celda. Usá punto o coma para decimales (ej: 3500 o 3500,50).</p>`;

    $('#inac').onchange = e => { mostrarInactivos = e.target.checked; render(); };
    $('#np').onclick = () => editar(null);
    $('#aum').onclick = aumento;
    $$('[data-ed]').forEach(b => b.onclick = () => editar(prods.find(p => p.id == b.dataset.ed)));
    $$('[data-hist]').forEach(b => b.onclick = () => historial(prods.find(p => p.id == b.dataset.hist)));
    $$('input[data-p]').forEach(inp => inp.onchange = async () => {
      const v = inp.value.trim();
      if (v === '') return;
      const precio = Number(v.replace(',', '.'));
      if (isNaN(precio) || precio < 0) { toast('Precio inválido', true); return; }
      await q(sb.from('producto_precios').upsert({ producto_id: +inp.dataset.p, lista_id: +inp.dataset.l, precio }));
      pmap[inp.dataset.p + '_' + inp.dataset.l] = precio;
      inp.style.background = '#e3f2e8'; setTimeout(() => inp.style.background = '', 800);
    });
  };

  const editar = p => {
    const m = modal(`<h3>${p ? 'Editar' : 'Nuevo'} producto</h3>
      <form id="f">
        <label>Nombre<input name="nombre" required value="${esc(p?.nombre)}" placeholder="Ej: Piedra sanitaria x 4 kg"></label>
        <div class="grid2" style="margin-top:.6rem">
          <label>Categoría<input name="categoria" list="cats" value="${esc(p?.categoria)}" placeholder="arenas / piedras / pellets">
            <datalist id="cats">${cats.map(c => `<option value="${esc(c)}">`).join('')}</datalist></label>
          <label>Orden en la proforma<input name="orden" type="number" value="${p?.orden ?? 0}"></label>
        </div>
        <label style="grid-template-columns:auto 1fr;align-items:center;margin-top:.6rem"><input type="checkbox" name="activo" ${!p || p.activo ? 'checked' : ''} style="width:auto"> Activo (aparece en los presupuestos)</label>
        <p class="muted small">Material a granel, envase y kg por bolsa se configuran en la fase 2 (stock y envasado).</p>
        <div class="modal-actions"><button type="button" class="btn" data-close>Cancelar</button><button class="btn primary">Guardar</button></div>
      </form>`);
    $('#f', m).onsubmit = async e => {
      e.preventDefault(); const f = e.target;
      const row = { nombre: f.nombre.value.trim(), categoria: f.categoria.value.trim() || null, orden: +f.orden.value || 0, activo: f.activo.checked };
      await q(p ? sb.from('productos').update(row).eq('id', p.id) : sb.from('productos').insert(row));
      closeModal(); toast('Producto guardado'); route();
    };
  };

  const aumento = () => {
    const m = modal(`<h3>Aumento masivo de precios</h3>
      <form id="f">
        <div class="grid2">
          <label>Porcentaje (%)<input name="pct" required inputmode="decimal" placeholder="Ej: 8 o -5"></label>
          <label>Redondear a<select name="red"><option value="0">Sin redondeo</option><option value="10">Múltiplo de 10</option><option value="50">Múltiplo de 50</option><option value="100">Múltiplo de 100</option></select></label>
          <label>Lista<select name="lista">${opts(lsAct, '', 'nombre', 'Todas las listas')}</select></label>
          <label>Categoría<select name="cat"><option value="">Todas</option>${cats.map(c => `<option>${esc(c)}</option>`).join('')}</select></label>
        </div>
        <p class="muted small">Los presupuestos ya aprobados no cambian: su precio queda congelado.</p>
        <div class="modal-actions"><button type="button" class="btn" data-close>Cancelar</button><button class="btn primary">Aplicar aumento</button></div>
      </form>`);
    $('#f', m).onsubmit = async e => {
      e.preventDefault(); const f = formData(e.target);
      const pct = Number(String(f.pct).replace(',', '.'));
      if (!pct) { toast('Porcentaje inválido', true); return; }
      if (!confirm(`¿Aplicar ${pct}% a ${f.lista ? 'la lista elegida' : 'todas las listas'}${f.cat ? ' (categoría ' + f.cat + ')' : ''}?`)) return;
      const n = await q(sb.rpc('aumentar_precios', { p_pct: pct, p_lista_id: f.lista ? +f.lista : null, p_categoria: f.cat || null, p_redondeo: +f.red }));
      closeModal(); toast(`${n} precios actualizados`); route();
    };
  };

  const historial = async p => {
    const h = await q(sb.from('precio_historial').select('*').eq('producto_id', p.id).order('fecha', { ascending: false }).limit(100));
    const ln = id => ls.find(l => l.id === id)?.nombre || '';
    modal(`<h3>Historial de precios · ${esc(p.nombre)}</h3>
      <div class="table-wrap"><table><thead><tr><th>Fecha</th><th>Lista</th><th class="num">Antes</th><th class="num">Después</th><th>Motivo</th></tr></thead>
      <tbody>${h.map(r => `<tr><td>${new Date(r.fecha).toLocaleString('es-AR')}</td><td>${esc(ln(r.lista_id))}</td>
        <td class="num">${r.precio_anterior == null ? '-' : money(r.precio_anterior)}</td><td class="num">${money(r.precio_nuevo)}</td><td>${esc(r.motivo || 'Manual')}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">Sin cambios</td></tr>'}</tbody></table></div>
      <div class="modal-actions"><button class="btn" data-close>Cerrar</button></div>`, { wide: true });
  };

  render();
};

/* =====================================================================
   CLIENTES
   ===================================================================== */
routes.clientes = async main => {
  const [ls, saldos, cls] = await Promise.all([listas(), q(sb.from('v_saldos_clientes').select('*')), clientes(true)]);
  const smap = {}; saldos.forEach(s => smap[s.id] = s);
  let filtro = '';
  const render = () => {
    const rows = cls.filter(c => !filtro || c.nombre.toLowerCase().includes(filtro));
    const total = rows.reduce((a, c) => a + +(smap[c.id]?.saldo || 0), 0);
    $('#tb').innerHTML = rows.map(c => `<tr class="click" data-id="${c.id}">
      <td>${esc(c.nombre)}</td><td>${esc(c.telefono)}</td><td>${esc(c.localidad)}</td>
      <td>${esc(ls.find(l => l.id === c.lista_id)?.nombre)}</td>
      <td class="num ${+(smap[c.id]?.saldo) > 0 ? 'pos' : ''}">${money(smap[c.id]?.saldo)}</td></tr>`).join('')
      || '<tr><td colspan="5" class="muted">No hay clientes</td></tr>';
    $('#tot').textContent = money(total);
    $$('#tb tr[data-id]').forEach(tr => tr.onclick = () => go('#/cliente/' + tr.dataset.id));
  };
  main.innerHTML = `
    <h2>Clientes</h2>
    <div class="toolbar"><button class="btn primary" id="nc">+ Nuevo cliente</button>
      <input id="buscar" placeholder="Buscar cliente…" style="max-width:280px"></div>
    <div class="table-wrap"><table>
      <thead><tr><th>Nombre</th><th>Teléfono</th><th>Localidad</th><th>Lista</th><th class="num">Saldo</th></tr></thead>
      <tbody id="tb"></tbody><tfoot><tr><td colspan="4">Total</td><td class="num" id="tot"></td></tr></tfoot></table></div>`;
  $('#nc').onclick = () => editarCliente(null);
  $('#buscar').oninput = e => { filtro = e.target.value.toLowerCase(); render(); };
  render();
};

async function editarCliente(c) {
  const ls = (await listas()).filter(l => l.activa || l.id === c?.lista_id);
  const m = modal(`<h3>${c ? 'Editar' : 'Nuevo'} cliente</h3>
    <form id="f">
      <label>Nombre / Razón social<input name="nombre" required value="${esc(c?.nombre)}"></label>
      <div class="grid2" style="margin-top:.6rem">
        <label>CUIT / DNI<input name="cuit" value="${esc(c?.cuit)}"></label>
        <label>Teléfono<input name="telefono" value="${esc(c?.telefono)}"></label>
        <label>Dirección<input name="direccion" value="${esc(c?.direccion)}"></label>
        <label>Localidad<input name="localidad" value="${esc(c?.localidad)}"></label>
        <label>Lista de precios<select name="lista_id" required>${opts(ls, c?.lista_id ?? ls[0]?.id)}</select></label>
      </div>
      <label style="margin-top:.6rem">Notas<textarea name="notas" rows="2">${esc(c?.notas)}</textarea></label>
      ${c ? `<label style="grid-template-columns:auto 1fr;align-items:center;margin-top:.6rem"><input type="checkbox" name="activo" ${c.activo ? 'checked' : ''} style="width:auto"> Activo</label>` : ''}
      <div class="modal-actions"><button type="button" class="btn" data-close>Cancelar</button><button class="btn primary">Guardar</button></div>
    </form>`);
  $('#f', m).onsubmit = async e => {
    e.preventDefault(); const f = e.target;
    const row = { nombre: f.nombre.value.trim(), cuit: f.cuit.value.trim() || null, telefono: f.telefono.value.trim() || null,
      direccion: f.direccion.value.trim() || null, localidad: f.localidad.value.trim() || null,
      lista_id: +f.lista_id.value, notas: f.notas.value.trim() || null };
    if (c) row.activo = f.activo.checked;
    await q(c ? sb.from('clientes').update(row).eq('id', c.id) : sb.from('clientes').insert(row));
    cache.clientes = null; closeModal(); toast('Cliente guardado'); route();
  };
}

/* ---------- ficha de cliente + cuenta corriente ---------- */
routes.cliente = async (main, id) => {
  const [c, movs, ls] = await Promise.all([
    q(sb.from('clientes').select('*').eq('id', id).single()),
    q(sb.from('cta_cte_clientes').select('*').eq('cliente_id', id).order('fecha').order('id')),
    listas(),
  ]);
  let saldo = 0;
  const rows = movs.map(m => { saldo += +m.debe - +m.haber; return { ...m, saldo }; });
  main.innerHTML = `
    <div class="toolbar"><button class="btn link" onclick="go('#/clientes')">← Clientes</button></div>
    <h2>${esc(c.nombre)}</h2>
    <p class="muted">${[c.telefono, c.direccion, c.localidad, c.cuit && 'CUIT ' + c.cuit, 'Lista: ' + (ls.find(l => l.id === c.lista_id)?.nombre || '-')].filter(Boolean).map(esc).join(' · ')}</p>
    <div class="kpis"><div class="kpi"><div class="muted small">Saldo actual</div><div class="v ${saldo > 0 ? 'pos' : 'neg'}">${money(saldo)}</div>
      <div class="muted small">${saldo > 0 ? 'Nos debe' : saldo < 0 ? 'A favor del cliente' : 'Al día'}</div></div></div>
    <div class="toolbar">
      <button class="btn primary" id="np">+ Nuevo presupuesto</button>
      <button class="btn" id="nc">+ Registrar cobro</button>
      <button class="btn" id="aj">Ajuste / saldo inicial</button>
      <button class="btn" id="pr">Imprimir resumen</button>
      <button class="btn" id="ed">Editar datos</button>
    </div>
    <div class="table-wrap"><table>
      <thead><tr><th>Fecha</th><th>Concepto</th><th class="num">Debe</th><th class="num">Haber</th><th class="num">Saldo</th></tr></thead>
      <tbody>${rows.map(m => `<tr ${m.presupuesto_id ? `class="click" data-p="${m.presupuesto_id}"` : ''}>
        <td>${fdate(m.fecha)}</td><td>${esc(m.descripcion)}</td>
        <td class="num">${+m.debe ? money(m.debe) : ''}</td><td class="num">${+m.haber ? money(m.haber) : ''}</td>
        <td class="num">${money(m.saldo)}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">Sin movimientos</td></tr>'}</tbody>
    </table></div>`;
  $('#np').onclick = () => go('#/presupuesto/nuevo?c=' + c.id);
  $('#nc').onclick = () => nuevoCobro(c.id);
  $('#ed').onclick = () => editarCliente(c);
  $('#aj').onclick = () => ajusteCliente(c);
  $('#pr').onclick = () => imprimirResumen(c, rows, saldo);
  $$('tr[data-p]').forEach(tr => tr.onclick = () => go('#/presupuesto/' + tr.dataset.p));
};

function ajusteCliente(c) {
  const m = modal(`<h3>Ajuste en cuenta de ${esc(c.nombre)}</h3>
    <form id="f"><div class="grid2">
      <label>Tipo<select name="tipo"><option value="saldo_inicial">Saldo inicial (deuda anterior)</option><option value="ajuste">Ajuste</option></select></label>
      <label>Fecha<input type="date" name="fecha" value="${hoy()}" required></label>
      <label>Sentido<select name="sentido"><option value="debe">Aumenta la deuda (debe)</option><option value="haber">Disminuye la deuda (haber)</option></select></label>
      <label>Importe<input name="importe" required inputmode="decimal"></label></div>
      <label style="margin-top:.6rem">Descripción<input name="descripcion" required placeholder="Ej: Saldo al 30/11"></label>
      <div class="modal-actions"><button type="button" class="btn" data-close>Cancelar</button><button class="btn primary">Guardar</button></div></form>`);
  $('#f', m).onsubmit = async e => {
    e.preventDefault(); const f = formData(e.target);
    const imp = parseNum(f.importe); if (imp <= 0) { toast('Importe inválido', true); return; }
    await q(sb.from('cta_cte_clientes').insert({ cliente_id: c.id, fecha: f.fecha, tipo: f.tipo, descripcion: f.descripcion,
      debe: f.sentido === 'debe' ? imp : 0, haber: f.sentido === 'haber' ? imp : 0 }));
    closeModal(); toast('Ajuste registrado'); route();
  };
}

/* =====================================================================
   PRESUPUESTOS
   ===================================================================== */
routes.presupuestos = async main => {
  let estado = sessionStorage.getItem('fEstado') || 'pendientes';
  const render = async () => {
    let qy = sb.from('presupuestos').select('*, clientes(nombre)').order('numero', { ascending: false }).limit(300);
    if (estado === 'pendientes') qy = qy.in('estado', ['borrador', 'enviado']);
    else if (estado !== 'todos') qy = qy.eq('estado', estado);
    const rows = await q(qy);
    main.innerHTML = `
      <h2>Presupuestos</h2>
      <div class="toolbar"><button class="btn primary" onclick="go('#/presupuesto/nuevo')">+ Nuevo presupuesto</button></div>
      <div class="tabs">${['pendientes', 'aprobado', 'rechazado', 'anulado', 'todos'].map(e =>
        `<button data-e="${e}" class="${e === estado ? 'active' : ''}">${e === 'aprobado' ? 'aprobados (remitos)' : e === 'rechazado' ? 'rechazados' : e === 'anulado' ? 'anulados' : e}</button>`).join('')}</div>
      <div class="table-wrap"><table>
        <thead><tr><th>N°</th><th>Fecha</th><th>Cliente</th><th>Estado</th><th>Remito</th><th class="num">Total</th></tr></thead>
        <tbody>${rows.map(p => `<tr class="click" data-id="${p.id}"><td>${p.numero}</td><td>${fdate(p.fecha)}</td>
          <td>${esc(p.clientes?.nombre)}</td><td>${estadoBadge(p.estado)}</td><td>${p.remito_numero ?? ''}</td>
          <td class="num">${money(p.total)}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">No hay presupuestos</td></tr>'}</tbody>
      </table></div>`;
    $$('.tabs button').forEach(b => b.onclick = () => { estado = b.dataset.e; sessionStorage.setItem('fEstado', estado); render(); });
    $$('tr[data-id]').forEach(tr => tr.onclick = () => go('#/presupuesto/' + tr.dataset.id));
  };
  await render();
};

/* ---------- editor de presupuesto (proforma precargada) ---------- */
routes.presupuesto = async (main, arg) => {
  const [idPart, qs] = String(arg || 'nuevo').split('?');
  const esNuevo = idPart === 'nuevo';
  const preCliente = new URLSearchParams(qs || '').get('c');
  const [cls, ls, prods, precios] = await Promise.all([
    clientes(true), listas(),
    q(sb.from('productos').select('*').eq('activo', true).order('orden').order('nombre')),
    q(sb.from('producto_precios').select('*')),
  ]);
  const pmap = {}; precios.forEach(p => pmap[p.producto_id + '_' + p.lista_id] = +p.precio);

  let pres = { estado: 'borrador', fecha: hoy(), cliente_id: preCliente ? +preCliente : null, lista_id: null, observaciones: '' };
  let items = [];
  if (!esNuevo) {
    pres = await q(sb.from('presupuestos').select('*, clientes(*)').eq('id', idPart).single());
    items = await q(sb.from('presupuesto_items').select('*').eq('presupuesto_id', idPart).order('id'));
  }
  if (!pres.lista_id && pres.cliente_id) pres.lista_id = cls.find(c => c.id === pres.cliente_id)?.lista_id;
  if (!pres.lista_id) pres.lista_id = ls.find(l => l.activa)?.id;
  const editable = ['borrador', 'enviado'].includes(pres.estado);

  // Filas: en edición, todos los productos activos (proforma) + ítems guardados; si no es editable, solo los ítems
  let filas;
  if (editable) {
    filas = prods.map(p => {
      const it = items.find(i => i.producto_id === p.id);
      return { producto_id: p.id, descripcion: p.nombre, stock: p.stock_unidades, cantidad: it ? +it.cantidad : '',
        precio: it ? +it.precio_unitario : (pmap[p.id + '_' + pres.lista_id] ?? '') };
    });
    items.filter(i => !i.producto_id || !prods.some(p => p.id === i.producto_id))
      .forEach(i => filas.push({ producto_id: i.producto_id, descripcion: i.descripcion, cantidad: +i.cantidad, precio: +i.precio_unitario, libre: !i.producto_id }));
  } else {
    filas = items.map(i => ({ producto_id: i.producto_id, descripcion: i.descripcion, cantidad: +i.cantidad, precio: +i.precio_unitario }));
  }

  const titulo = pres.estado === 'aprobado' ? `Remito N° ${pres.remito_numero} <span class="muted small">(presupuesto ${pres.numero})</span>`
    : esNuevo ? 'Nuevo presupuesto' : `Presupuesto N° ${pres.numero}`;

  main.innerHTML = `
    <div class="toolbar"><button class="btn link" onclick="history.back()">← Volver</button></div>
    <h2>${titulo} ${esNuevo ? '' : estadoBadge(pres.estado)}</h2>
    <div class="card"><div class="grid3">
      <label>Cliente<select id="cli" ${editable ? '' : 'disabled'}>${opts(cls, pres.cliente_id, 'nombre', 'Elegir cliente…')}</select></label>
      <label>Lista de precios<select id="lis" ${editable ? '' : 'disabled'}>${opts(ls.filter(l => l.activa || l.id === pres.lista_id), pres.lista_id)}</select></label>
      <label>Fecha<input type="date" id="fec" value="${pres.fecha}" ${editable ? '' : 'disabled'}></label>
    </div>
    <label style="margin-top:.7rem">Observaciones<input id="obs" value="${esc(pres.observaciones)}" ${editable ? '' : 'disabled'}></label></div>
    ${editable ? `<div class="toolbar"><input id="filtro" placeholder="Filtrar productos…" style="max-width:260px">
      <label style="grid-template-columns:auto auto;align-items:center"><input type="checkbox" id="soloCant" style="width:auto"> Solo con cantidad</label></div>` : ''}
    <div class="table-wrap"><table>
      <thead><tr><th>Producto</th>${editable ? '<th class="num">Stock</th>' : ''}<th class="num">Cantidad</th><th class="num">Precio unit.</th><th class="num">Subtotal</th></tr></thead>
      <tbody id="items"></tbody>
      <tfoot><tr><td colspan="${editable ? 4 : 3}">Total</td><td class="num" id="total"></td></tr></tfoot>
    </table></div>
    ${editable ? '<div class="toolbar" style="margin-top:.6rem"><button class="btn small" id="libre">+ Línea libre</button></div>' : ''}
    <div class="toolbar" style="margin-top:1rem" id="acciones"></div>`;

  const tbody = $('#items');
  const renderFilas = () => {
    const f = ($('#filtro')?.value || '').toLowerCase(), solo = $('#soloCant')?.checked;
    tbody.innerHTML = filas.map((r, i) => {
      if (editable && ((f && !r.descripcion.toLowerCase().includes(f)) || (solo && !(+r.cantidad > 0)))) return '';
      const sub = (+r.cantidad || 0) * (+r.precio || 0);
      if (!editable) return `<tr><td>${esc(r.descripcion)}</td><td class="num">${num(r.cantidad)}</td><td class="num">${money(r.precio)}</td><td class="num">${money(sub)}</td></tr>`;
      return `<tr class="${+r.cantidad > 0 ? 'has-qty' : ''}">
        <td>${r.libre ? `<input data-i="${i}" data-k="descripcion" value="${esc(r.descripcion)}">` : esc(r.descripcion)}</td>
        <td class="num ${r.stock != null && +r.cantidad > +r.stock ? 'warn' : 'muted'}">${r.stock == null ? '' : num(r.stock)}</td>
        <td class="num"><input class="num" data-i="${i}" data-k="cantidad" value="${r.cantidad}" inputmode="decimal"></td>
        <td class="num"><input class="num" data-i="${i}" data-k="precio" value="${r.precio}" inputmode="decimal"></td>
        <td class="num" data-sub="${i}">${sub ? money(sub) : ''}</td></tr>`;
    }).join('');
    $$('input[data-i]', tbody).forEach(inp => inp.oninput = () => {
      const r = filas[inp.dataset.i];
      r[inp.dataset.k] = inp.dataset.k === 'descripcion' ? inp.value : inp.value.replace(',', '.');
      const sub = (+r.cantidad || 0) * (+r.precio || 0);
      $(`[data-sub="${inp.dataset.i}"]`).textContent = sub ? money(sub) : '';
      inp.closest('tr').classList.toggle('has-qty', +r.cantidad > 0);
      calcTotal();
    });
    calcTotal();
  };
  const calcTotal = () => $('#total').textContent = money(filas.reduce((a, r) => a + (+r.cantidad || 0) * (+r.precio || 0), 0));

  if (editable) {
    $('#filtro').oninput = renderFilas; $('#soloCant').onchange = renderFilas;
    $('#libre').onclick = () => { filas.push({ producto_id: null, descripcion: '', cantidad: '', precio: '', libre: true }); renderFilas(); };
    $('#cli').onchange = e => {
      const c = cls.find(x => x.id == e.target.value);
      if (c?.lista_id && c.lista_id != $('#lis').value) { $('#lis').value = c.lista_id; cambiarLista(); }
    };
    $('#lis').onchange = cambiarLista;
  }
  function cambiarLista() {
    const lid = +$('#lis').value;
    filas.forEach(r => { if (r.producto_id && pmap[r.producto_id + '_' + lid] != null) r.precio = pmap[r.producto_id + '_' + lid]; });
    renderFilas(); toast('Precios actualizados a la lista elegida');
  }

  // Guardar (devuelve id)
  async function guardar(nuevoEstado) {
    const cliente_id = +$('#cli').value;
    if (!cliente_id) { toast('Elegí un cliente', true); throw new Error('sin cliente'); }
    const its = filas.filter(r => +r.cantidad > 0);
    if (!its.length) { toast('Cargá al menos una cantidad', true); throw new Error('sin items'); }
    if (its.some(r => r.precio === '' || isNaN(+r.precio))) { toast('Hay ítems sin precio', true); throw new Error('sin precio'); }
    if (its.some(r => !r.descripcion.trim())) { toast('Hay líneas libres sin descripción', true); throw new Error('sin desc'); }
    const total = its.reduce((a, r) => a + Math.round(+r.cantidad * +r.precio * 100) / 100, 0);
    const cab = { cliente_id, lista_id: +$('#lis').value, fecha: $('#fec').value, observaciones: $('#obs').value.trim() || null, total };
    if (nuevoEstado) cab.estado = nuevoEstado;
    let id = pres.id;
    if (esNuevo) id = (await q(sb.from('presupuestos').insert(cab).select('id').single())).id;
    else await q(sb.from('presupuestos').update(cab).eq('id', id));
    await q(sb.from('presupuesto_items').delete().eq('presupuesto_id', id));
    await q(sb.from('presupuesto_items').insert(its.map(r => ({ presupuesto_id: id, producto_id: r.producto_id, descripcion: r.descripcion.trim(),
      cantidad: +r.cantidad, precio_unitario: +r.precio }))));
    return id;
  }

  const acc = $('#acciones');
  const btn = (txt, cls, fn) => { const b = document.createElement('button'); b.className = 'btn ' + cls; b.textContent = txt;
    b.onclick = async () => { b.disabled = true; try { await fn(); } catch (e) { /* ya avisado */ } finally { b.disabled = false; } }; acc.append(b); };

  if (editable) {
    btn('Guardar', 'primary', async () => { const id = await guardar(); toast('Presupuesto guardado'); go('#/presupuesto/' + id); });
    btn('Guardar y aprobar (genera remito)', '', async () => {
      if (!confirm('Al aprobar se genera el remito, se carga en la cuenta corriente y se descuenta el stock. ¿Continuar?')) return;
      const id = await guardar();
      const rem = await q(sb.rpc('aprobar_presupuesto', { p_id: id }));
      toast('Aprobado. Remito N° ' + rem); go('#/presupuesto/' + id);
    });
    if (!esNuevo) {
      btn('Imprimir presupuesto', '', async () => { await guardar(); imprimirDoc(idPart); });
      if (pres.estado === 'borrador') btn('Marcar enviado', '', async () => { await guardar('enviado'); toast('Marcado como enviado'); route(); });
      btn('Rechazado', 'danger', async () => {
        if (!confirm('¿Marcar el presupuesto como rechazado por el cliente?')) return;
        await q(sb.from('presupuestos').update({ estado: 'rechazado' }).eq('id', pres.id)); toast('Marcado como rechazado'); route();
      });
    }
  } else if (pres.estado === 'aprobado') {
    btn('Imprimir remito', 'primary', async () => imprimirDoc(pres.id));
    btn('Anular remito', 'danger', async () => {
      const motivo = prompt('Motivo de la anulación (se devuelve el stock y se acredita la cuenta corriente):');
      if (motivo === null) return;
      await q(sb.rpc('anular_presupuesto', { p_id: pres.id, p_motivo: motivo })); toast('Remito anulado'); route();
    });
  } else if (pres.estado === 'rechazado') {
    btn('Reabrir como borrador', '', async () => { await q(sb.from('presupuestos').update({ estado: 'borrador' }).eq('id', pres.id)); route(); });
  }
  renderFilas();
};

/* ---------- impresión ---------- */
function ventanaImpresion(titulo, cuerpo) {
  const w = window.open('', '_blank');
  if (!w) { toast('El navegador bloqueó la ventana. Permití ventanas emergentes.', true); return; }
  w.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(titulo)}</title><style>
    body{font-family:Arial,sans-serif;font-size:13px;color:#111;margin:24px}
    .head{display:flex;justify-content:space-between;border-bottom:2px solid #111;padding-bottom:10px;margin-bottom:14px}
    h1{font-size:20px;margin:0} .doc{text-align:right} .doc b{font-size:18px}
    table{width:100%;border-collapse:collapse;margin-top:12px} th,td{border-bottom:1px solid #ccc;padding:6px;text-align:left}
    th{background:#f0f0f0} .num{text-align:right} tfoot td{font-weight:bold;font-size:15px;border-top:2px solid #111}
    .pie{margin-top:24px;font-size:11px;color:#555} .nv{margin-top:6px;font-size:11px;text-align:center;color:#777}
    @media print{body{margin:10mm}}</style></head><body>${cuerpo}
    <script>window.onload=()=>{window.print()}<\/script></body></html>`);
  w.document.close();
}

async function imprimirDoc(id) {
  const [p, its, emp] = await Promise.all([
    q(sb.from('presupuestos').select('*, clientes(*)').eq('id', id).single()),
    q(sb.from('presupuesto_items').select('*').eq('presupuesto_id', id).order('id')),
    empresa(),
  ]);
  const esRemito = p.estado === 'aprobado';
  const c = p.clientes;
  ventanaImpresion(`${esRemito ? 'Remito' : 'Presupuesto'} ${esRemito ? p.remito_numero : p.numero}`, `
    <div class="head"><div><h1>${esc(emp.nombre)}</h1><div>${esc(emp.direccion || '')}</div><div>${esc(emp.telefono || '')}</div></div>
      <div class="doc"><b>${esRemito ? 'REMITO' : 'PRESUPUESTO'}</b><br>N° ${String(esRemito ? p.remito_numero : p.numero).padStart(6, '0')}<br>Fecha: ${fdate(esRemito ? p.fecha_aprobacion : p.fecha)}</div></div>
    <div><b>Cliente:</b> ${esc(c.nombre)}${c.cuit ? ' · CUIT/DNI ' + esc(c.cuit) : ''}<br>
      ${esc([c.direccion, c.localidad].filter(Boolean).join(', '))}${c.telefono ? ' · Tel. ' + esc(c.telefono) : ''}</div>
    <table><thead><tr><th>Descripción</th><th class="num">Cantidad</th><th class="num">Precio unit.</th><th class="num">Subtotal</th></tr></thead>
      <tbody>${its.map(i => `<tr><td>${esc(i.descripcion)}</td><td class="num">${num(i.cantidad)}</td><td class="num">${money(i.precio_unitario)}</td><td class="num">${money(i.subtotal)}</td></tr>`).join('')}</tbody>
      <tfoot><tr><td colspan="3">TOTAL</td><td class="num">${money(p.total)}</td></tr></tfoot></table>
    ${p.observaciones ? `<p><b>Observaciones:</b> ${esc(p.observaciones)}</p>` : ''}
    ${!esRemito && emp.pie_presupuesto ? `<div class="pie">${esc(emp.pie_presupuesto)}</div>` : ''}
    ${esRemito ? '<p style="margin-top:40px">Recibí conforme: ______________________ &nbsp; Aclaración: ______________________</p>' : ''}
    <div class="nv">Documento no válido como factura</div>`);
}

async function imprimirResumen(c, rows, saldo) {
  const emp = await empresa();
  ventanaImpresion('Resumen de cuenta ' + c.nombre, `
    <div class="head"><div><h1>${esc(emp.nombre)}</h1><div>${esc(emp.telefono || '')}</div></div>
      <div class="doc"><b>RESUMEN DE CUENTA</b><br>Al ${fdate(hoy())}</div></div>
    <div><b>Cliente:</b> ${esc(c.nombre)}</div>
    <table><thead><tr><th>Fecha</th><th>Concepto</th><th class="num">Debe</th><th class="num">Haber</th><th class="num">Saldo</th></tr></thead>
    <tbody>${rows.map(m => `<tr><td>${fdate(m.fecha)}</td><td>${esc(m.descripcion)}</td><td class="num">${+m.debe ? money(m.debe) : ''}</td>
      <td class="num">${+m.haber ? money(m.haber) : ''}</td><td class="num">${money(m.saldo)}</td></tr>`).join('')}</tbody>
    <tfoot><tr><td colspan="4">SALDO</td><td class="num">${money(saldo)}</td></tr></tfoot></table>
    <div class="nv">Documento no válido como factura</div>`);
}

/* =====================================================================
   COBROS
   ===================================================================== */
routes.cobros = async main => {
  const rows = await q(sb.from('cobros').select('*, clientes(nombre), cobro_medios(medio,importe)').order('fecha', { ascending: false }).order('id', { ascending: false }).limit(300));
  main.innerHTML = `
    <h2>Cobros</h2>
    <div class="toolbar"><button class="btn primary" onclick="nuevoCobro()">+ Registrar cobro</button></div>
    <div class="table-wrap"><table>
      <thead><tr><th>N°</th><th>Fecha</th><th>Cliente</th><th>Medios</th><th class="num">Total</th><th></th></tr></thead>
      <tbody>${rows.map(c => `<tr ${c.anulado ? 'class="muted"' : ''}><td>${c.id}</td><td>${fdate(c.fecha)}</td><td>${esc(c.clientes?.nombre)}</td>
        <td>${c.cobro_medios.map(m => esc(m.medio) + ' ' + money(m.importe)).join(' · ')}</td>
        <td class="num">${money(c.total)}</td>
        <td class="right">${c.anulado ? '<span class="badge b-anulado">anulado</span>' : `<button class="btn small danger" data-an="${c.id}">Anular</button>`}</td></tr>`).join('')
        || '<tr><td colspan="6" class="muted">Sin cobros</td></tr>'}</tbody>
    </table></div>`;
  $$('[data-an]').forEach(b => b.onclick = async () => {
    if (!confirm('¿Anular el cobro? Se vuelve a cargar la deuda en la cuenta del cliente y se borran sus cheques (si siguen en cartera).')) return;
    await q(sb.rpc('anular_cobro', { p_id: +b.dataset.an })); toast('Cobro anulado'); route();
  });
};

async function nuevoCobro(clienteId) {
  const [cls, saldos] = await Promise.all([clientes(), q(sb.from('v_saldos_clientes').select('id,saldo'))]);
  const smap = {}; saldos.forEach(s => smap[s.id] = s.saldo);
  const m = modal(`<h3>Registrar cobro</h3>
    <form id="f">
      <div class="grid2">
        <label>Cliente<select name="cliente" required>${opts(cls, clienteId, 'nombre', 'Elegir cliente…')}</select></label>
        <label>Fecha<input type="date" name="fecha" value="${hoy()}" required></label>
      </div>
      <p class="muted small" id="saldoCli"></p>
      <div id="medios"></div>
      <button type="button" class="btn small" id="addMedio">+ Agregar medio de pago</button>
      <p style="text-align:right;font-weight:700">Total: <span id="totCobro">$ 0</span></p>
      <label>Observaciones<input name="obs"></label>
      <div class="modal-actions"><button type="button" class="btn" data-close>Cancelar</button><button class="btn primary">Registrar cobro</button></div>
    </form>`, { wide: true });
  const cont = $('#medios', m);
  const showSaldo = () => { const s = smap[$('[name=cliente]', m).value]; $('#saldoCli', m).textContent = s != null ? 'Saldo actual del cliente: ' + money(s) : ''; };
  $('[name=cliente]', m).onchange = showSaldo; showSaldo();
  const recalc = () => $('#totCobro', m).textContent = money($$('.medio-row', cont).reduce((a, r) => a + parseNum($('[name=importe]', r).value), 0));
  const addMedio = () => {
    const d = document.createElement('div'); d.className = 'medio-row';
    d.innerHTML = `<div class="grid3">
        <label>Medio<select name="medio"><option value="efectivo">Efectivo</option><option value="transferencia">Transferencia</option><option value="cheque">Cheque</option></select></label>
        <label>Importe<input name="importe" inputmode="decimal" required></label>
        <div style="display:flex;align-items:end"><button type="button" class="btn small danger" data-rm>Quitar</button></div></div>
      <div class="grid3 chq hidden">
        <label>Banco<input name="banco"></label><label>N° de cheque<input name="numero"></label>
        <label>Fecha de cobro<input type="date" name="fecha_pago"></label>
        <label>Librador<input name="librador"></label><label>CUIT librador<input name="cuit_librador"></label>
        <label>Fecha de emisión<input type="date" name="fecha_emision"></label></div>`;
    $('[name=medio]', d).onchange = e => $('.chq', d).classList.toggle('hidden', e.target.value !== 'cheque');
    $('[name=importe]', d).oninput = recalc;
    $('[data-rm]', d).onclick = () => { d.remove(); recalc(); };
    cont.append(d);
  };
  $('#addMedio', m).onclick = addMedio; addMedio();
  $('#f', m).onsubmit = async e => {
    e.preventDefault();
    const cliente = +$('[name=cliente]', m).value; if (!cliente) { toast('Elegí un cliente', true); return; }
    const medios = [];
    for (const r of $$('.medio-row', cont)) {
      const medio = $('[name=medio]', r).value, importe = parseNum($('[name=importe]', r).value);
      if (importe <= 0) { toast('Hay un importe inválido', true); return; }
      const x = { medio, importe };
      if (medio === 'cheque') {
        x.cheque = Object.fromEntries(['banco', 'numero', 'fecha_pago', 'librador', 'cuit_librador', 'fecha_emision'].map(k => [k, $(`[name=${k}]`, r).value.trim()]));
        if (!x.cheque.banco || !x.cheque.numero || !x.cheque.fecha_pago) { toast('Cheque: banco, número y fecha de cobro son obligatorios', true); return; }
      }
      medios.push(x);
    }
    if (!medios.length) { toast('Agregá un medio de pago', true); return; }
    const btn = $('button.primary', m); btn.disabled = true;
    try {
      const id = await q(sb.rpc('registrar_cobro', { p_cliente_id: cliente, p_fecha: $('[name=fecha]', m).value, p_medios: medios, p_obs: $('[name=obs]', m).value.trim() || null }));
      closeModal(); toast('Cobro N° ' + id + ' registrado'); route();
    } catch { btn.disabled = false; }
  };
}

/* =====================================================================
   CHEQUES
   ===================================================================== */
routes.cheques = async main => {
  let estado = sessionStorage.getItem('fCheque') || 'en_cartera';
  const render = async () => {
    let qy = sb.from('cheques').select('*, clientes(nombre), proveedores(nombre)').order('fecha_pago');
    if (estado !== 'todos') qy = qy.eq('estado', estado);
    const rows = await q(qy);
    const hoyD = new Date(hoy());
    const dias = f => Math.round((new Date(f) - hoyD) / 86400000);
    main.innerHTML = `
      <h2>Cheques</h2>
      <div class="tabs">${[['en_cartera', 'En cartera'], ['depositado', 'Depositados'], ['entregado', 'Entregados a proveedor'], ['rechazado', 'Rechazados'], ['todos', 'Todos']]
        .map(([k, t]) => `<button data-e="${k}" class="${k === estado ? 'active' : ''}">${t}</button>`).join('')}</div>
      <div class="table-wrap"><table>
        <thead><tr><th>Fecha cobro</th><th>Banco</th><th>N°</th><th>Librador</th><th>Recibido de</th><th>Estado</th><th>Destino</th><th class="num">Importe</th><th></th></tr></thead>
        <tbody>${rows.map(c => {
          const d = dias(c.fecha_pago);
          return `<tr><td>${fdate(c.fecha_pago)}${c.estado === 'en_cartera' ? `<div class="small ${d < 0 ? 'pos' : d <= 7 ? 'warn' : 'muted'}">${d < 0 ? 'vencido hace ' + -d + ' d' : d === 0 ? 'hoy' : 'en ' + d + ' d'}</div>` : ''}</td>
          <td>${esc(c.banco)}</td><td>${esc(c.numero)}</td><td>${esc(c.librador)}</td><td>${esc(c.clientes?.nombre)}</td>
          <td>${estadoBadge(c.estado)}</td>
          <td class="small">${c.estado === 'entregado' ? esc(c.proveedores?.nombre) + ' · ' + fdate(c.fecha_salida) : c.estado === 'depositado' ? 'Depositado ' + fdate(c.fecha_salida) : c.estado === 'rechazado' ? 'Rechazado ' + fdate(c.fecha_rechazo) : ''}</td>
          <td class="num">${money(c.importe)}</td>
          <td class="right" style="white-space:nowrap">
            ${c.estado === 'en_cartera' ? `<button class="btn small" data-dep="${c.id}">Depositar</button>` : ''}
            ${c.estado !== 'rechazado' ? `<button class="btn small danger" data-rech="${c.id}">Rechazado</button>` : ''}</td></tr>`;
        }).join('') || '<tr><td colspan="9" class="muted">No hay cheques</td></tr>'}</tbody>
        <tfoot><tr><td colspan="7">Total (${rows.length})</td><td class="num">${money(rows.reduce((a, r) => a + +r.importe, 0))}</td><td></td></tr></tfoot>
      </table></div>
      <p class="muted small">Para entregar un cheque a un proveedor se usa "Pagos a proveedores" (fase 2).</p>`;
    $$('.tabs button').forEach(b => b.onclick = () => { estado = b.dataset.e; sessionStorage.setItem('fCheque', estado); render(); });
    $$('[data-dep]').forEach(b => b.onclick = async () => {
      const f = prompt('Fecha de depósito (AAAA-MM-DD):', hoy()); if (!f) return;
      await q(sb.rpc('depositar_cheque', { p_id: +b.dataset.dep, p_fecha: f })); toast('Cheque depositado'); render();
    });
    $$('[data-rech]').forEach(b => b.onclick = async () => {
      if (!confirm('¿Marcar el cheque como RECHAZADO? Se vuelve a cargar la deuda al cliente (y al proveedor, si se le había entregado).')) return;
      const obs = prompt('Motivo del rechazo (opcional):', '') ?? '';
      await q(sb.rpc('rechazar_cheque', { p_id: +b.dataset.rech, p_fecha: hoy(), p_obs: obs || null })); toast('Cheque rechazado y cargado en cuenta'); render();
    });
  };
  await render();
};

/* =====================================================================
   DATOS DE LA EMPRESA
   ===================================================================== */
routes.config = async main => {
  cache.empresa = null;
  const e = await empresa();
  main.innerHTML = `
    <h2>Datos de la empresa</h2>
    <form id="f" class="card" style="max-width:600px">
      <label>Nombre (sale en presupuestos y remitos)<input name="nombre" value="${esc(e.nombre)}" required></label>
      <div class="grid2" style="margin-top:.6rem"><label>Teléfono<input name="telefono" value="${esc(e.telefono)}"></label>
      <label>Dirección<input name="direccion" value="${esc(e.direccion)}"></label></div>
      <label style="margin-top:.6rem">Pie del presupuesto<textarea name="pie_presupuesto" rows="2">${esc(e.pie_presupuesto)}</textarea></label>
      <div class="modal-actions"><button class="btn primary">Guardar</button></div>
    </form>`;
  $('#f').onsubmit = async ev => {
    ev.preventDefault();
    await q(sb.from('empresa').update(formData(ev.target)).eq('id', 1));
    cache.empresa = null; toast('Datos guardados');
  };
};

/* ---------------- arranque ---------------- */
window.go = go; window.nuevoCobro = nuevoCobro;
initAuth();
