/* =========================================================
   GASTOS DE CASA — app.js
   ========================================================= */
'use strict';
const $ = s => document.querySelector(s);
const REMOTO = location.hostname.endsWith("github.io");
const BASE = REMOTO ? "http://178.128.153.17/gastos/" : location.pathname.replace(/\/[^/]*$/, "/");
const API = REMOTO ? "http://178.128.153.17/gastos/api/" : BASE + "api/";
function el(t, c, h){ const e = document.createElement(t); if (c) e.className = c; if (h != null) e.innerHTML = h; return e; }
function esc(s){ return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c])); }
function toast(m){ const t = $('#toast'); t.textContent = m; t.hidden = false; clearTimeout(t._h); t._h = setTimeout(() => t.hidden = true, 2800); }
function money(n){
  n = Number(n || 0);
  return '$' + n.toLocaleString('es-MX', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 });
}
function cap(s){ s = s || ''; return s.charAt(0).toUpperCase() + s.slice(1); }

/* ---------- CLAVE + API ---------- */
function k(){ try { return localStorage.getItem('gastos_key') || ''; } catch (e) { return ''; } }
function setK(v){ try { localStorage.setItem('gastos_key', v); } catch (e) {} }
async function api(path, opts){
  opts = opts || {};
  opts.headers = Object.assign({ 'X-Gastos-Key': k() }, opts.headers || {});
  const r = await fetch(API + path, opts);
  if (r.status === 401) throw { auth: true };
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}
async function apiPost(path, body){
  return api(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
}
async function apiPatch(path, body){
  return api(path, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
}
async function apiDel(path){ return api(path, { method: 'DELETE' }); }
async function subirFoto(file){
  const fd = new FormData();
  fd.append('file', file);
  return api('upload', { method: 'POST', body: fd });
}

/* ---------- ESTADO ---------- */
let CATS = [];
let ROL = '';
let mesSel = '';

/* ---------- RESUMEN ---------- */
async function renderResumen(mes){
  const d = await api('resumen' + (mes ? '?mes=' + mes : ''));
  ROL = ROL || '';
  $('#mesTitulo').textContent = d.mes + ' ' + d.anio + ' · gasto en tarjetas';
  $('#totalTarjetas').textContent = money(d.total_tarjetas);
  const disponible = 350000 - d.total_fijos;
  $('#totalSub').innerHTML = 'Meta mensual <b>$350,000</b> · fijos fuera de tarjeta <b>' + money(d.total_fijos) +
    '</b> · disponible en tarjetas <b>' + money(disponible) + '</b>' +
    (d.es_mes_actual ? '' : '<br><b>Estás viendo ' + d.mes + '</b> (el mes en curso todavía no tiene gastos)');

  const sel = $('#mesResumen');
  const vistos = {};
  (d.meses || []).forEach(m => { vistos[m.mes_num] = m.mes; });
  if (!vistos[d.mes_num]) vistos[d.mes_num] = d.mes;
  sel.innerHTML = '';
  Object.keys(vistos).map(Number).sort((a, b) => a - b).forEach(n => sel.appendChild(new Option(vistos[n], n)));
  sel.value = d.mes_num;
  sel.onchange = () => renderResumen(sel.value);

  const f = $('#fijos'); f.innerHTML = '';
  d.fijos.forEach(x => {
    f.appendChild(el('div', 'fila', '<div class="k">' + esc(x.concepto) + '</div><div class="v">' + money(x.monto) + '</div>'));
  });
  f.appendChild(el('div', 'fila', '<div class="k"><b>Total fijos</b></div><div class="v"><b>' + money(d.total_fijos) + '</b></div>'));

  const b = $('#barras'); b.innerHTML = '';
  $('#conteo').textContent = d.por_categoria.length + ' conceptos';
  d.por_categoria.forEach(x => {
    const meta = x.meta || 0;
    const pct = meta ? Math.min(100, Math.round(x.total / meta * 100)) : 100;
    const pasado = meta && x.total > meta;
    const dif = meta ? (x.total - meta) : 0;
    const det = meta ? (pasado ? 'meta ' + money(meta) + ' · pasado por ' + money(dif) : 'meta ' + money(meta) + ' · te quedan ' + money(-dif))
                     : x.n + ' movimientos';
    b.appendChild(el('div', 'fila',
      '<div class="k" style="flex:1">' + esc(x.categoria) + '<small>' + det + '</small>' +
      '<div class="barra"><i class="' + (pasado ? 'pasado' : '') + '" style="width:' + pct + '%"></i></div></div>' +
      '<div class="v ' + (pasado ? 'mal' : '') + '">' + money(x.total) + '</div>'));
  });
  await renderVencimientos();
}
async function renderVencimientos(){
  const d = await api('vencimientos');
  const box = $('#vencimientos');
  if (!box) return;
  box.innerHTML = '';
  if (!d.vencimientos.length){ box.innerHTML = '<div class="empty">Sin vencimientos configurados.</div>'; return; }
  d.vencimientos.forEach(v => {
    box.appendChild(el('div', 'fila',
      '<div class="k" style="flex:1">' + esc(v.concepto) + '<small>' + esc(v.fecha) +
      (v.nota ? ' · ' + esc(v.nota) : '') + '</small></div>' +
      '<div class="v ' + (v.estado === 'activo' ? 'bien' : (v.estado === 'pendiente' ? 'mal' : '')) + '">' +
      esc(cap(v.estado)) + '</div>'));
  });
}

/* ---------- CONCEPTOS ---------- */
async function renderConceptos(){
  const q = $('#busca').value.trim();
  const d = await api('conceptos?q=' + encodeURIComponent(q) + (mesSel ? '&mes=' + encodeURIComponent(mesSel) : ''));
  const box = $('#listaConceptos'); box.innerHTML = '';
  $('#detalleConcepto').innerHTML = '';
  if (!d.grupos.length){ box.innerHTML = '<div class="empty">No encontré nada con eso.</div>'; return; }
  box.appendChild(el('div', 'fila', '<div class="k"><b>' + d.grupos.length + ' conceptos</b></div><div class="v"><b>' + money(d.total) + '</b></div>'));
  d.grupos.forEach(g => {
    const row = el('div', 'fila', '<div class="k">' + esc(g.categoria) + '<small>' + g.n + ' movimientos</small></div>' +
      '<div class="v">' + money(g.total) + '</div>');
    row.style.cursor = 'pointer';
    row.onclick = () => verConcepto(g.categoria);
    box.appendChild(row);
  });
}
async function verConcepto(cat){
  const d = await api('conceptos?categoria=' + encodeURIComponent(cat));
  const box = $('#detalleConcepto');
  box.innerHTML = '';
  box.appendChild(el('div', 'section-head', '<h2>' + esc(cat) + '</h2><span class="rule"></span><span class="count">' + money(d.total) + '</span>'));
  d.detalle.forEach(m => {
    box.appendChild(el('div', 'fila', '<div class="k">' + esc(m.descripcion || '(sin descripción)') +
      '<small>' + esc(m.fecha) + (m.tarjeta ? ' · ' + esc(m.tarjeta) : '') + '</small></div><div class="v">' + money(m.monto) + '</div>'));
  });
  box.appendChild(el('button', 'btn ghost wide', 'Cerrar'));
  box.querySelector('button').onclick = () => { box.innerHTML = ''; };
  box.scrollIntoView({ behavior: 'smooth' });
}
async function renderPendientes(){
  const d = await api('pendientes');
  const box = $('#colaPendientes'); box.innerHTML = '';
  box.appendChild(el('div', 'section-head', '<h2>Por clasificar</h2><span class="rule"></span><span class="count">' + d.pendientes.length + '</span>'));
  if (!d.pendientes.length){
    box.appendChild(el('div', 'note', 'No hay nada pendiente. Cuando registres un gasto sin concepto, aparece aquí y te pregunto antes de asignarlo.'));
    return;
  }
  for (const p of d.pendientes){
    const t = el('div', 'ticket');
    t.innerHTML = '<div class="th"><div><div class="m">' + money(p.monto) + '</div>' +
      '<div class="d">' + esc(p.descripcion || '(sin descripción)') + ' · ' + esc(p.fecha) + '</div></div></div>';
    const chips = el('div', 'chips');
    chips.style.marginTop = '10px';
    CATS.forEach(c => {
      const b = el('button', '', esc(c));
      b.onclick = async () => {
        try { await apiPatch('pendientes/' + p.id, { categoria: c }); toast('Asignado a ' + c); renderPendientes(); }
        catch (e) { toast('No pude asignarlo'); }
      };
      chips.appendChild(b);
    });
    t.appendChild(el('div', 'd', '¿De qué concepto es?'));
    t.appendChild(chips);
    box.appendChild(t);
  }
}

/* ---------- CASA ---------- */
async function renderCasa(){
  const d = await api('casa');
  const head = $('#casaHead'); head.innerHTML = '';
  const resta = d.presupuesto - d.gastado;
  head.appendChild(el('div', 'hero',
    '<div class="hero-kicker">Semana ' + d.semana + ' · presupuesto ' + money(d.presupuesto) + '</div>' +
    '<h1 class="hero-title">' + money(d.gastado) + '</h1>' +
    '<div class="hero-sub">' + (resta >= 0 ? 'Te quedan <b>' + money(resta) + '</b> esta semana' :
      'Te pasaste por <b>' + money(-resta) + '</b>') + '</div>' +
    '<div class="barra" style="margin-top:14px"><i class="' + (resta < 0 ? 'pasado' : '') + '" style="width:' +
      Math.min(100, Math.round(d.gastado / d.presupuesto * 100)) + '%"></i></div>' +
    '<div class="d" style="font-size:10px;letter-spacing:.1em;text-transform:uppercase;color:var(--muted);margin-top:12px">' +
      'Semanas del mes: ' + d.presupuestos.map((x, i) => 'S' + (i + 1) + ' ' + money(x)).join(' · ') + '</div>'));
  const lista = $('#casaLista'); lista.innerHTML = '';
  if (!d.movimientos.length){
    lista.appendChild(el('div', 'empty', 'Todavía no hay gastos de casa esta semana.'));
  }
  d.movimientos.forEach(g => {
    const t = el('div', 'ticket');
    t.innerHTML = '<div class="th"><div><div class="m">' + money(g.monto) + '</div>' +
      '<div class="d">' + esc(g.categoria) + (g.descripcion ? ' · ' + esc(g.descripcion) : '') + ' · ' + esc(g.fecha) +
      (g.quien ? ' · ' + esc(g.quien) : '') + '</div></div>' +
      '<button class="btn ghost" data-del="' + g.id + '">Borrar</button></div>' +
      (g.foto ? '<img src="' + esc(BASE + g.foto) + '">' : '');
    t.querySelector('[data-del]').onclick = async () => {
      if (!confirm('¿Borrar este gasto?')) return;
      try { await apiDel('casa/' + g.id); renderCasa(); toast('Borrado'); } catch (e) { toast('No pude borrarlo'); }
    };
    lista.appendChild(t);
  });
  renderFormCasa();
}
function renderFormCasa(){
  const box = $('#formCasa'); box.innerHTML = '';
  box.innerHTML =
    '<div class="dropzone" id="dzCasa"><span class="dz-plus">+</span><span class="dz-t">Foto del ticket</span>' +
    '<span class="dz-s">opcional · toma la foto o elige del carrete</span></div>' +
    '<input id="fileCasa" type="file" accept="image/*" style="display:none">' +
    '<div class="fld"><label>Monto</label><input id="cMonto" type="number" inputmode="decimal" placeholder="0.00"></div>' +
    '<div class="fld"><label>Categoría</label><div class="chips" id="cCat"></div></div>' +
    '<div class="fld"><label>Descripción</label><input id="cDesc" type="text" placeholder="súper, mercado, kosher…"></div>' +
    '<div class="fld"><label>Quién</label><div class="chips" id="cQuien"></div></div>' +
    '<button class="btn solid wide" id="cSave">Guardar gasto de casa</button>';
  let cat = 'Súper', quien = 'Jack', foto = '';
  ['Súper', 'Mercado', 'Kosher Click', 'Walmart', 'Casa', 'Otros'].forEach(c => {
    const b = el('button', c === cat ? 'on' : '', esc(c));
    b.onclick = () => { cat = c; [...$('#cCat').children].forEach(x => x.classList.remove('on')); b.classList.add('on'); };
    $('#cCat').appendChild(b);
  });
  ['Jack', 'Andrea'].forEach(q => {
    const b = el('button', q === quien ? 'on' : '', esc(q));
    b.onclick = () => { quien = q; [...$('#cQuien').children].forEach(x => x.classList.remove('on')); b.classList.add('on'); };
    $('#cQuien').appendChild(b);
  });
  $('#dzCasa').onclick = () => $('#fileCasa').click();
  $('#fileCasa').onchange = async e => {
    const f = e.target.files[0];
    if (!f) return;
    $('#dzCasa').querySelector('.dz-s').textContent = 'Subiendo…';
    try { const r = await subirFoto(f); foto = r.img; $('#dzCasa').querySelector('.dz-s').textContent = 'Foto lista ✓'; }
    catch (err) { $('#dzCasa').querySelector('.dz-s').textContent = 'No se pudo subir'; }
  };
  $('#cSave').onclick = async () => {
    const monto = parseFloat($('#cMonto').value);
    if (!monto || monto <= 0){ toast('Escribe el monto'); return; }
    try {
      await apiPost('casa', { monto: monto, categoria: cat, descripcion: $('#cDesc').value.trim(), quien: quien, foto: foto });
      toast('Gasto guardado'); renderCasa();
    } catch (e) { toast('No pude guardarlo'); }
  };
}

/* ---------- ESCUELA ---------- */
async function renderEscuela(){
  const d = await api('escuela');
  const box = $('#avisos'); box.innerHTML = '';
  if (!d.avisos.length){
    box.appendChild(el('div', 'empty', 'Todavía no hay avisos cargados.<br>Los voy a estar leyendo del correo de la escuela y aparecerán aquí.'));
    return;
  }
  d.avisos.forEach(a => {
    box.appendChild(el('div', 'aviso',
      '<div class="af">' + esc(a.fecha) + (a.remitente ? ' · ' + esc(a.remitente) : '') + '</div>' +
      '<div class="aa">' + esc(a.asunto) + '</div>' +
      '<div class="ar">' + esc(a.resumen) + '</div>' +
      (a.para_manana ? '<span class="am">Para mañana</span>' : '')));
  });
}

/* ---------- CAPTURAR ---------- */
async function renderCapturar(){
  const box = $('#formGasto'); box.innerHTML = '';
  box.innerHTML =
    '<div class="fld"><label>Fecha</label><input id="gFecha" type="date"></div>' +
    '<div class="fld"><label>Monto</label><input id="gMonto" type="number" inputmode="decimal" placeholder="0.00"></div>' +
    '<div class="fld"><label>Descripción</label><input id="gDesc" type="text" placeholder="dónde o qué fue"></div>' +
    '<div class="fld"><label>Tarjeta</label><div class="chips" id="gTarj"></div></div>' +
    '<div class="fld"><label>Concepto</label><div class="chips" id="gCat"></div></div>' +
    '<div class="dropzone" id="dzG"><span class="dz-plus">+</span><span class="dz-t">Foto del ticket</span>' +
    '<span class="dz-s">opcional</span></div><input id="fileG" type="file" accept="image/*" style="display:none">' +
    '<button class="btn solid wide" id="gSave">Guardar</button>';
  $('#gFecha').value = new Date().toISOString().slice(0, 10);
  let tarjeta = 'Amex', cat = '', foto = '';
  ['Amex', 'Rappi', 'Cash', 'Otro'].forEach(t => {
    const b = el('button', t === tarjeta ? 'on' : '', t);
    b.onclick = () => { tarjeta = t; [...$('#gTarj').children].forEach(x => x.classList.remove('on')); b.classList.add('on'); };
    $('#gTarj').appendChild(b);
  });
  const cats = el('div', 'chips'); cats.id = 'gCatInner';
  $('#gCat').replaceWith(cats);
  const noSe = el('button', '', 'No sé, que me pregunten');
  noSe.onclick = () => { cat = '__NO__'; [...cats.children].forEach(x => x.classList.remove('on')); noSe.classList.add('on'); };
  cats.appendChild(noSe);
  CATS.forEach(c => {
    const b = el('button', '', esc(c));
    b.onclick = () => { cat = c; [...cats.children].forEach(x => x.classList.remove('on')); b.classList.add('on'); };
    cats.appendChild(b);
  });
  $('#dzG').onclick = () => $('#fileG').click();
  $('#fileG').onchange = async e => {
    const f = e.target.files[0];
    if (!f) return;
    $('#dzG').querySelector('.dz-s').textContent = 'Subiendo…';
    try { const r = await subirFoto(f); foto = r.img; $('#dzG').querySelector('.dz-s').textContent = 'Foto lista ✓'; }
    catch (err) { $('#dzG').querySelector('.dz-s').textContent = 'No se pudo subir'; }
  };
  $('#gSave').onclick = async () => {
    const monto = parseFloat($('#gMonto').value);
    if (!monto || monto <= 0){ toast('Escribe el monto'); return; }
    if (!cat){ toast('Elige el concepto'); return; }
    const body = { fecha: $('#gFecha').value, monto: monto, descripcion: $('#gDesc').value.trim(), tarjeta: tarjeta, foto: foto };
    try {
      if (cat === '__NO__'){
        await apiPost('pendientes', body);
        toast('Lo dejé por clasificar: te pregunto de qué es');
      } else {
        await apiPost('movimientos', Object.assign({ categoria: cat }, body));
        toast('Gasto registrado en ' + cat);
      }
      $('#gMonto').value = ''; $('#gDesc').value = ''; foto = '';
      $('#dzG').querySelector('.dz-s').textContent = 'opcional';
      renderResumen();
    } catch (e) { toast('No pude guardarlo'); }
  };
}

/* ---------- ESTADOS DE CUENTA ---------- */
async function renderEstados(){
  const d = await api('estados');
  const box = $('#tablaEstados'); box.innerHTML = '';
  box.appendChild(el('div', 'note', 'Corte Amex: ' + esc(d.corte_amex) + ' · Corte Rappi: ' + esc(d.corte_rappi) +
    '<br><b>Cargado</b> = ya lo procesé · <b>Recibido</b> = ya me lo subiste, falta que lo procese · <b>Falta</b> = no lo tengo.'));
  d.periodos.forEach(p => {
    const fila = el('div', 'fila');
    let h = '<div class="k" style="flex:1">' + esc(p.mes) + '</div>';
    [['amex', 'Amex'], ['rappi', 'Rappi']].forEach(([k, nom]) => {
      const e = p[k];
      const txt = e.estado === 'cargado' ? ('✓ ' + e.n + ' · ' + money(e.total))
                : e.estado === 'recibido' ? 'Recibido, por procesar' : 'Falta';
      const cls = e.estado === 'cargado' ? 'bien' : (e.estado === 'recibido' ? '' : 'mal');
      h += '<div class="v ' + cls + '" style="min-width:120px;text-align:right">' + esc(nom) + '<small style="display:block;font-size:9.5px;letter-spacing:.08em">' + esc(txt) + '</small></div>';
    });
    fila.innerHTML = h;
    box.appendChild(fila);
  });
  renderFormEstado();
}
function renderFormEstado(){
  const box = $('#formEstado'); box.innerHTML = '';
  box.innerHTML =
    '<div class="fld"><label>Tarjeta</label><div class="chips" id="eTarj"></div></div>' +
    '<div class="fld"><label>Mes del corte</label><div class="chips" id="ePer"></div></div>' +
    '<div class="dropzone" id="dzE"><span class="dz-plus">+</span><span class="dz-t">Subir el PDF o la foto</span>' +
    '<span class="dz-s">Amex o Rappi · se queda en tu servidor</span></div>' +
    '<input id="fileE" type="file" accept="application/pdf,image/*" style="display:none">' +
    '<button class="btn solid wide" id="eSave">Subir estado de cuenta</button>';
  let tarjeta = 'Amex', periodo = '';
  ['Amex', 'Rappi'].forEach(t => {
    const b = el('button', t === tarjeta ? 'on' : '', t);
    b.onclick = () => { tarjeta = t; [...$('#eTarj').children].forEach(x => x.classList.remove('on')); b.classList.add('on'); };
    $('#eTarj').appendChild(b);
  });
  ['Enero','Febrero','Marzo','Abril','Mayo','Junio','Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre']
    .forEach(m => {
      const b = el('button', m === periodo ? 'on' : '', m);
      b.onclick = () => { periodo = m; [...$('#ePer').children].forEach(x => x.classList.remove('on')); b.classList.add('on'); };
      $('#ePer').appendChild(b);
    });
  let archivo = null;
  $('#dzE').onclick = () => $('#fileE').click();
  $('#fileE').onchange = e => {
    archivo = e.target.files[0] || null;
    $('#dzE').querySelector('.dz-s').textContent = archivo ? (archivo.name + ' ✓') : 'Amex o Rappi';
  };
  $('#eSave').onclick = async () => {
    if (!archivo){ toast('Elige el archivo'); return; }
    if (!periodo){ toast('Elige el mes del corte'); return; }
    const fd = new FormData();
    fd.append('file', archivo);
    fd.append('periodo', periodo);
    fd.append('tarjeta', tarjeta);
    $('#eSave').disabled = true;
    try {
      await api('estados/upload', { method: 'POST', body: fd });
      toast('Recibido: ' + tarjeta + ' de ' + periodo + '. Lo proceso y lo cargo.');
      renderEstados();
    } catch (e) { toast('No se pudo subir'); }
    $('#eSave').disabled = false;
  };
}

/* ---------- NAV ---------- */
function cambiarTab(tab){
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.dataset.tab === tab));
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === 'view-' + tab));
  window.scrollTo(0, 0);
  const fn = { resumen: renderResumen, conceptos: renderConceptos, casa: renderCasa, escuela: renderEscuela, estados: renderEstados }[tab];
  if (fn) fn().catch(e => { if (e && e.auth) pedirClave(); });
}

/* ---------- ARRANQUE ---------- */
function pedirClave(){
  $('#lock').hidden = false;
  $('#lockInput').value = ''; $('#lockErr').textContent = '';
  $('#lockBtn').onclick = async () => {
    const v = $('#lockInput').value.trim();
    if (!v){ $('#lockErr').textContent = 'Escribe la clave'; return; }
    setK(v);
    try {
      const h = await api('health');
      ROL = h.rol || '';
      $('#whoPill').textContent = ROL === 'andrea' ? 'Andrea' : (ROL === 'jack' ? 'Jack' : '');
      $('#lock').hidden = true;
      await arrancar();
    } catch (e) { $('#lockErr').textContent = 'Clave incorrecta'; }
  };
  $('#lockInput').onkeydown = e => { if (e.key === 'Enter') $('#lockBtn').click(); };
}

async function arrancar(){
  try {
    const h = await api('health');
    ROL = h.rol || '';
    $('#whoPill').textContent = ROL === 'andrea' ? 'Andrea' : (ROL === 'jack' ? 'Jack' : '');
  } catch (e) { if (e && e.auth){ pedirClave(); return; } }
  try { const c = await api('categorias'); CATS = c.categorias || []; } catch (e) {}
  const sel = $('#filtroMes');
  ['Marzo','Abril','Mayo','Junio','Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre']
    .forEach(m => sel.appendChild(new Option(m, m)));
  renderResumen().catch(() => {});
}

function init(){
  try {
    const qs = new URLSearchParams(location.search);
    const v = qs.get('clave') || qs.get('key');
    if (v){ setK(v.trim()); qs.delete('clave'); qs.delete('key');
      history.replaceState(null, '', location.pathname + (qs.toString() ? '?' + qs.toString() : '') + location.hash); }
  } catch (e) {}
  document.querySelectorAll('.tab').forEach(t => t.onclick = () => cambiarTab(t.dataset.tab));
  $('#busca').oninput = () => renderConceptos().catch(() => {});
  $('#filtroMes').onchange = () => { mesSel = $('#filtroMes').value; renderConceptos().catch(() => {}); };
  $('#btnPendientes').onclick = () => { $('#btnPendientes').classList.toggle('on'); renderPendientes().catch(() => {}); };
  arrancar();
  const h = (location.hash || '').replace('#', '');
  if (['resumen', 'conceptos', 'casa', 'escuela', 'estados'].includes(h)) cambiarTab(h);
}
document.addEventListener('DOMContentLoaded', init);
