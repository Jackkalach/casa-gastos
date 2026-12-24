#!/usr/bin/env python3
"""
Gastos de casa — API
- Histórico: 1,278 movimientos importados del Excel Control_Gastos_2026.xlsx
- Consulta por concepto, captura (con foto del ticket), gastos de casa por semana,
  avisos de la escuela (Beth), vencimientos y cola de "por clasificar".
Corre en 127.0.0.1:8086 detrás de nginx (/gastos/api/).
"""
import os, io, json, time, sqlite3, secrets, calendar
from flask import Flask, request, jsonify

DATA_DIR = os.environ.get('GASTOS_DATA', '/root/gastos-data')
WEB_DIR  = os.environ.get('GASTOS_WEB', '/var/www/gastos-app')
FOTOS    = os.path.join(WEB_DIR, 'fotos')
DB       = os.path.join(DATA_DIR, 'gastos.db')
K_JACK   = os.environ.get('GASTOS_KEY_JACK', '')
K_ANDREA = os.environ.get('GASTOS_KEY_ANDREA', '')
MAXW     = 1600

os.makedirs(DATA_DIR, exist_ok=True)
os.makedirs(FOTOS, exist_ok=True)

try:
    from PIL import Image, ImageOps
    Image.MAX_IMAGE_PIXELS = 60_000_000
    try:
        from pillow_heif import register_heif_opener
        register_heif_opener()
    except Exception:
        pass
except Exception:
    Image = None

app = Flask(__name__)
app.config['MAX_CONTENT_LENGTH'] = 60 * 1024 * 1024

MESES = {'enero':1,'febrero':2,'marzo':3,'abril':4,'mayo':5,'junio':6,'julio':7,
         'agosto':8,'septiembre':9,'setiembre':9,'octubre':10,'noviembre':11,'diciembre':12}
MESNOM = ['','Enero','Febrero','Marzo','Abril','Mayo','Junio','Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre']
# Presupuesto semanal de la casa (semana 1 = $30k, semanas 2-4 = $25k)
SEMANAS = [30000, 25000, 25000, 25000]


def con():
    c = sqlite3.connect(DB)
    c.row_factory = sqlite3.Row
    return c


def init_db():
    c = con()
    c.executescript("""
    CREATE TABLE IF NOT EXISTS movimientos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      fecha TEXT, mes TEXT, mes_num INTEGER, anio INTEGER,
      categoria TEXT, descripcion TEXT, tarjeta TEXT, monto REAL,
      origen TEXT DEFAULT 'excel', creado TEXT
    );
    CREATE TABLE IF NOT EXISTS fijos (
      concepto TEXT PRIMARY KEY, monto REAL
    );
    CREATE TABLE IF NOT EXISTS metas (
      categoria TEXT PRIMARY KEY, promedio REAL, meta REAL
    );
    CREATE TABLE IF NOT EXISTS casa (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      fecha TEXT, semana INTEGER, categoria TEXT, descripcion TEXT,
      monto REAL, quien TEXT, foto TEXT, nota TEXT, creado TEXT
    );
    CREATE TABLE IF NOT EXISTS pendientes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      fecha TEXT, descripcion TEXT, monto REAL, tarjeta TEXT, foto TEXT,
      categoria_sugerida TEXT, estado TEXT DEFAULT 'abierto', creado TEXT
    );
    CREATE TABLE IF NOT EXISTS vencimientos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      concepto TEXT, fecha TEXT, monto REAL, estado TEXT DEFAULT 'pendiente', nota TEXT
    );
    CREATE TABLE IF NOT EXISTS estados (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      periodo TEXT, tarjeta TEXT, archivo TEXT, nota TEXT, creado TEXT
    );
    CREATE TABLE IF NOT EXISTS meta (
      k TEXT PRIMARY KEY, v TEXT
    );
    CREATE TABLE IF NOT EXISTS escuela (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      fecha TEXT, remitente TEXT, asunto TEXT, resumen TEXT,
      para_manana INTEGER DEFAULT 0, creado TEXT
    );
    """)
    if not c.execute("SELECT v FROM meta WHERE k='movimientos'").fetchone():
        f = os.path.join(DATA_DIR, 'movimientos.json')
        n = 0
        if os.path.exists(f):
            for m in json.load(open(f, encoding='utf-8')):
                mes = (m.get('mes') or '').strip().lower()
                mn = MESES.get(mes, 0)
                c.execute("""INSERT INTO movimientos
                    (fecha,mes,mes_num,anio,categoria,descripcion,tarjeta,monto,origen,creado)
                    VALUES (?,?,?,?,?,?,?,?,?,?)""",
                    (m.get('fecha'), m.get('mes'), mn, 2026, m.get('categoria'),
                     m.get('descripcion'), m.get('tarjeta'), m.get('monto'), 'excel',
                     time.strftime('%Y-%m-%dT%H:%M:%S')))
                n += 1
        c.execute("INSERT OR REPLACE INTO meta (k,v) VALUES ('movimientos',?)", (str(n),))
    if c.execute("SELECT COUNT(*) FROM fijos").fetchone()[0] == 0:
        for concepto, monto in (('Casa', 105000), ('Mantenimiento y cuota', 37000),
                                ('Coches', 25000), ('Escuela Isaac', 13500)):
            c.execute("INSERT OR REPLACE INTO fijos (concepto,monto) VALUES (?,?)", (concepto, monto))
    if c.execute("SELECT COUNT(*) FROM metas").fetchone()[0] == 0:
        f = os.path.join(DATA_DIR, 'metas.json')
        if os.path.exists(f):
            for cat, v in json.load(open(f, encoding='utf-8')).items():
                c.execute("INSERT OR REPLACE INTO metas (categoria,promedio,meta) VALUES (?,?,?)",
                          (cat, v.get('promedio', 0), v.get('meta', 0)))
    c.commit()
    c.close()


def rol():
    k = request.headers.get('X-Gastos-Key') or request.args.get('key') or ''
    if K_JACK and secrets.compare_digest(str(k), str(K_JACK)):
        return 'jack'
    if K_ANDREA and secrets.compare_digest(str(k), str(K_ANDREA)):
        return 'andrea'
    return None


@app.before_request
def _auth():
    if request.method == 'OPTIONS' or request.path.endswith('/health'):
        return None
    if not rol():
        return jsonify(error='clave_incorrecta'), 401


@app.after_request
def _cors(r):
    r.headers['Access-Control-Allow-Origin'] = '*'
    r.headers['Access-Control-Allow-Headers'] = 'Content-Type,X-Gastos-Key'
    r.headers['Access-Control-Allow-Methods'] = 'GET,POST,PATCH,DELETE,OPTIONS'
    return r


def hoy():
    return time.strftime('%Y-%m-%d')


def semana_de(fecha):
    try:
        d = int(fecha[8:10])
    except Exception:
        d = int(time.strftime('%d'))
    return min(4, max(1, (d - 1) // 7 + 1))


@app.get('/api/health')
def health():
    c = con()
    n = c.execute("SELECT COUNT(*) FROM movimientos").fetchone()[0]
    c.close()
    return jsonify(ok=True, movimientos=n, rol=rol())


@app.get('/api/categorias')
def categorias():
    c = con()
    cats = [r['categoria'] for r in c.execute(
        "SELECT categoria, COUNT(*) n FROM movimientos GROUP BY categoria ORDER BY n DESC")]
    c.close()
    return jsonify(categorias=cats)


@app.get('/api/resumen')
def resumen():
    c = con()
    meses = [dict(r) for r in c.execute(
        "SELECT anio, mes_num, mes, SUM(monto) total, COUNT(*) n FROM movimientos "
        "GROUP BY anio, mes_num ORDER BY anio, mes_num")]
    arg_mes = request.args.get('mes')
    if arg_mes:
        mes = int(arg_mes)
        anio = int(request.args.get('anio') or time.strftime('%Y'))
    else:
        ult = c.execute("SELECT anio, mes_num FROM movimientos ORDER BY anio DESC, mes_num DESC LIMIT 1").fetchone()
        hoy_m, hoy_a = int(time.strftime('%m')), int(time.strftime('%Y'))
        if ult and (hoy_a, hoy_m) > (ult['anio'], ult['mes_num']) and \
           not c.execute("SELECT 1 FROM movimientos WHERE anio=? AND mes_num=? LIMIT 1", (hoy_a, hoy_m)).fetchone():
            # el mes actual aún no tiene nada: muestro el último mes con datos
            mes, anio = ult['mes_num'], ult['anio']
        else:
            mes, anio = hoy_m, hoy_a
    tot = c.execute("SELECT COALESCE(SUM(monto),0) t FROM movimientos WHERE anio=? AND mes_num=?",
                    (anio, mes)).fetchone()['t']
    porcat = [dict(r) for r in c.execute("""
        SELECT m.categoria, SUM(m.monto) total, COUNT(*) n, COALESCE(me.meta,0) meta
        FROM movimientos m LEFT JOIN metas me ON me.categoria = m.categoria
        WHERE m.anio=? AND m.mes_num=? GROUP BY m.categoria ORDER BY total DESC""", (anio, mes))]
    fijos = [dict(r) for r in c.execute("SELECT concepto, monto FROM fijos ORDER BY monto DESC")]
    tf = sum(f['monto'] for f in fijos)
    meta = c.execute("SELECT monto FROM fijos WHERE concepto='Casa'").fetchone()
    c.close()
    return jsonify(mes=MESNOM[mes], anio=anio, mes_num=mes, total_tarjetas=round(tot, 2),
                   fijos=fijos, total_fijos=round(tf, 2), por_categoria=porcat,
                   presupuesto_semanal=SEMANAS, semana_actual=semana_de(hoy()),
                   meses=meses, es_mes_actual=(mes == int(time.strftime('%m')) and anio == int(time.strftime('%Y'))))


@app.get('/api/conceptos')
def conceptos():
    """Consulta por concepto: totales y detalle."""
    cat = request.args.get('categoria') or ''
    q = (request.args.get('q') or '').strip()
    mes = request.args.get('mes') or ''
    c = con()
    where, args = [], []
    if cat:
        where.append("categoria = ?"); args.append(cat)
    if mes:
        where.append("mes = ?"); args.append(mes)
    if q:
        where.append("(descripcion LIKE ? OR categoria LIKE ?)"); args += ['%' + q + '%', '%' + q + '%']
    w = ("WHERE " + " AND ".join(where)) if where else ""
    grupos = [dict(r) for r in c.execute(
        f"SELECT categoria, SUM(monto) total, COUNT(*) n FROM movimientos {w} "
        f"GROUP BY categoria ORDER BY total DESC", args)]
    detalle = []
    if cat:
        detalle = [dict(r) for r in c.execute(
            f"SELECT fecha, descripcion, tarjeta, monto FROM movimientos {w} "
            f"ORDER BY id DESC LIMIT 400", args)]
    c.close()
    return jsonify(grupos=grupos, detalle=detalle, total=round(sum(g['total'] for g in grupos), 2))


@app.post('/api/movimientos')
def nuevo_movimiento():
    d = request.get_json(force=True, silent=True) or {}
    try:
        monto = float(d.get('monto'))
    except Exception:
        return jsonify(error='monto invalido'), 400
    cat = (d.get('categoria') or '').strip()
    if not cat:
        return jsonify(error='falta categoria'), 400
    fecha = d.get('fecha') or hoy()
    mn = int(fecha[5:7]) if len(fecha) >= 7 else int(time.strftime('%m'))
    anio = int(fecha[0:4]) if len(fecha) >= 4 else int(time.strftime('%Y'))
    c = con()
    cur = c.execute("""INSERT INTO movimientos
        (fecha,mes,mes_num,anio,categoria,descripcion,tarjeta,monto,origen,creado)
        VALUES (?,?,?,?,?,?,?,?,?,?)""",
        (fecha, MESNOM[mn], mn, anio, cat, (d.get('descripcion') or '').strip(),
         d.get('tarjeta') or '', monto, d.get('origen') or 'app', time.strftime('%Y-%m-%dT%H:%M:%S')))
    c.commit()
    nuevo = dict(c.execute("SELECT * FROM movimientos WHERE id=?", (cur.lastrowid,)).fetchone())
    c.close()
    return jsonify(movimiento=nuevo), 201


@app.get('/api/casa')
def casa():
    fecha = request.args.get('fecha') or hoy()
    sem = int(request.args.get('semana') or semana_de(fecha))
    c = con()
    mov = [dict(r) for r in c.execute(
        "SELECT * FROM casa WHERE semana=? AND substr(fecha,1,7)=substr(?,1,7) ORDER BY id DESC",
        (sem, fecha))]
    todas = [dict(r) for r in c.execute(
        "SELECT semana, SUM(monto) t FROM casa WHERE substr(fecha,1,7)=substr(?,1,7) GROUP BY semana",
        (fecha,))]
    c.close()
    return jsonify(semana=sem, presupuesto=SEMANAS[sem - 1], movimientos=mov,
                   gastado=round(sum(m['monto'] for m in mov), 2),
                   por_semana={str(x['semana']): round(x['t'], 2) for x in todas},
                   presupuestos=SEMANAS)


@app.post('/api/casa')
def nuevo_casa():
    d = request.get_json(force=True, silent=True) or {}
    try:
        monto = float(d.get('monto'))
    except Exception:
        return jsonify(error='monto invalido'), 400
    fecha = d.get('fecha') or hoy()
    sem = int(d.get('semana') or semana_de(fecha))
    c = con()
    cur = c.execute("""INSERT INTO casa (fecha,semana,categoria,descripcion,monto,quien,foto,nota,creado)
        VALUES (?,?,?,?,?,?,?,?,?)""",
        (fecha, sem, d.get('categoria') or 'Súper', (d.get('descripcion') or '').strip(),
         monto, d.get('quien') or '', d.get('foto') or '', d.get('nota') or '',
         time.strftime('%Y-%m-%dT%H:%M:%S')))
    c.commit()
    nuevo = dict(c.execute("SELECT * FROM casa WHERE id=?", (cur.lastrowid,)).fetchone())
    c.close()
    return jsonify(gasto=nuevo), 201


@app.delete('/api/casa/<int:gid>')
def borrar_casa(gid):
    c = con()
    c.execute("DELETE FROM casa WHERE id=?", (gid,))
    c.commit()
    c.close()
    return jsonify(ok=True)


@app.post('/api/upload')
def upload():
    f = request.files.get('file')
    if not f:
        return jsonify(error='sin archivo'), 400
    base = 'ticket_' + time.strftime('%Y%m%d_%H%M%S') + '_' + secrets.token_hex(3)
    if Image is None:
        ext = os.path.splitext(f.filename or '')[1].lower() or '.jpg'
        f.save(os.path.join(FOTOS, base + ext))
        return jsonify(img='fotos/' + base + ext, procesada=False)
    try:
        im = Image.open(f.stream)
        im = ImageOps.exif_transpose(im)
        if im.mode not in ('RGB', 'L'):
            im = im.convert('RGB')
        if max(im.size) > MAXW:
            im.thumbnail((MAXW, MAXW), Image.LANCZOS)
        im.save(os.path.join(FOTOS, base + '.jpg'), 'JPEG', quality=85, optimize=True)
        return jsonify(img='fotos/' + base + '.jpg', procesada=True)
    except Exception as e:
        try:
            f.stream.seek(0)
        except Exception:
            pass
        ext = os.path.splitext(f.filename or '')[1].lower() or '.bin'
        f.save(os.path.join(FOTOS, base + ext))
        return jsonify(img='fotos/' + base + ext, procesada=False, aviso=str(e))


@app.get('/api/pendientes')
def pendientes():
    c = con()
    out = [dict(r) for r in c.execute("SELECT * FROM pendientes WHERE estado='abierto' ORDER BY id DESC")]
    c.close()
    return jsonify(pendientes=out)


@app.post('/api/pendientes')
def nuevo_pendiente():
    d = request.get_json(force=True, silent=True) or {}
    c = con()
    cur = c.execute("""INSERT INTO pendientes (fecha,descripcion,monto,tarjeta,foto,categoria_sugerida,estado,creado)
        VALUES (?,?,?,?,?,?,'abierto',?)""",
        (d.get('fecha') or hoy(), (d.get('descripcion') or '').strip(), d.get('monto') or 0,
         d.get('tarjeta') or '', d.get('foto') or '', d.get('categoria_sugerida') or '',
         time.strftime('%Y-%m-%dT%H:%M:%S')))
    c.commit()
    nuevo = dict(c.execute("SELECT * FROM pendientes WHERE id=?", (cur.lastrowid,)).fetchone())
    c.close()
    return jsonify(pendiente=nuevo), 201


@app.patch('/api/pendientes/<int:pid>')
def clasificar(pid):
    """Asigna el concepto: crea el movimiento y cierra el pendiente."""
    d = request.get_json(force=True, silent=True) or {}
    cat = (d.get('categoria') or '').strip()
    c = con()
    p = c.execute("SELECT * FROM pendientes WHERE id=?", (pid,)).fetchone()
    if not p:
        c.close()
        return jsonify(error='no existe'), 404
    if cat:
        fecha = p['fecha'] or hoy()
        mn = int(fecha[5:7]) if len(fecha) >= 7 else int(time.strftime('%m'))
        c.execute("""INSERT INTO movimientos
            (fecha,mes,mes_num,anio,categoria,descripcion,tarjeta,monto,origen,creado)
            VALUES (?,?,?,?,?,?,?,?,'app',?)""",
            (fecha, MESNOM[mn], mn, int(fecha[0:4]) if len(fecha) >= 4 else 2026, cat,
             p['descripcion'], p['tarjeta'], float(p['monto'] or 0), time.strftime('%Y-%m-%dT%H:%M:%S')))
    c.execute("UPDATE pendientes SET estado='clasificado', categoria_sugerida=? WHERE id=?", (cat, pid))
    c.commit()
    c.close()
    return jsonify(ok=True, categoria=cat)


@app.get('/api/escuela')
def escuela():
    c = con()
    out = [dict(r) for r in c.execute("SELECT * FROM escuela ORDER BY id DESC LIMIT 60")]
    c.close()
    return jsonify(avisos=out)


@app.post('/api/escuela')
def nueva_escuela():
    d = request.get_json(force=True, silent=True) or {}
    c = con()
    c.execute("""INSERT INTO escuela (fecha,remitente,asunto,resumen,para_manana,creado)
        VALUES (?,?,?,?,?,?)""",
        (d.get('fecha') or hoy(), d.get('remitente') or '', d.get('asunto') or '',
         d.get('resumen') or '', 1 if d.get('para_manana') else 0, time.strftime('%Y-%m-%dT%H:%M:%S')))
    c.commit()
    c.close()
    return jsonify(ok=True)


@app.get('/api/vencimientos')
def vencimientos():
    c = con()
    out = [dict(r) for r in c.execute("SELECT * FROM vencimientos ORDER BY fecha")]
    c.close()
    return jsonify(vencimientos=out)


@app.post('/api/vencimientos')
def nuevo_vencimiento():
    d = request.get_json(force=True, silent=True) or {}
    c = con()
    c.execute("INSERT INTO vencimientos (concepto,fecha,monto,estado,nota) VALUES (?,?,?,?,?)",
              (d.get('concepto') or '', d.get('fecha') or '', d.get('monto') or 0,
               d.get('estado') or 'pendiente', d.get('nota') or ''))
    c.commit()
    c.close()
    return jsonify(ok=True)


@app.get('/api/estados')
def estados():
    """Qué meses tengo cargados y de cuáles falta el estado de cuenta."""
    c = con()
    carg = {}
    for r in c.execute("""SELECT mes_num, tarjeta, COUNT(*) n, SUM(monto) t FROM movimientos
                          WHERE anio=2026 GROUP BY mes_num, tarjeta"""):
        tar = 'Rappi' if 'rappi' in (r['tarjeta'] or '').lower() else 'Amex'
        carg.setdefault(r['mes_num'], {})[tar] = {'n': r['n'], 'total': round(r['t'] or 0, 2)}
    subs = {}
    for r in c.execute("SELECT periodo, tarjeta, archivo FROM estados"):
        subs.setdefault((r['periodo'], r['tarjeta']), r['archivo'])
    c.close()
    out = []
    for m in range(1, 13):
        fila = {'mes': MESNOM[m], 'mes_num': m, 'amex': {'estado': 'falta', 'n': 0, 'total': 0, 'archivo': ''},
                'rappi': {'estado': 'falta', 'n': 0, 'total': 0, 'archivo': ''}}
        for tar in ('amex', 'rappi'):
            etiqueta = 'Amex' if tar == 'amex' else 'Rappi'
            info = carg.get(m, {}).get(etiqueta)
            if info and info['n']:
                fila[tar].update(estado='cargado', n=info['n'], total=info['total'])
            elif (MESNOM[m], etiqueta) in subs:
                fila[tar].update(estado='recibido', archivo=subs[(MESNOM[m], etiqueta)])
        out.append(fila)
    return jsonify(periodos=out,
                   corte_amex='corte 19 (ciclo 20 al 19)',
                   corte_rappi='corte 30')


@app.post('/api/estados/upload')
def subir_estado():
    f = request.files.get('file')
    periodo = (request.form.get('periodo') or '').strip()
    tarjeta = (request.form.get('tarjeta') or '').strip() or 'Amex'
    if not f or not periodo:
        return jsonify(error='falta archivo o periodo'), 400
    ext = os.path.splitext(f.filename or '')[1].lower() or '.pdf'
    carpeta = os.path.join(WEB_DIR, 'estados')
    os.makedirs(carpeta, exist_ok=True)
    nombre = tarjeta + '_' + periodo + '_' + time.strftime('%Y%m%d_%H%M%S') + ext
    f.save(os.path.join(carpeta, nombre))
    c = con()
    c.execute("INSERT INTO estados (periodo,tarjeta,archivo,nota,creado) VALUES (?,?,?,?,?)",
              (periodo, tarjeta, 'estados/' + nombre, (request.form.get('nota') or ''),
               time.strftime('%Y-%m-%dT%H:%M:%S')))
    c.commit()
    c.close()
    return jsonify(ok=True, archivo='estados/' + nombre)


init_db()

if __name__ == '__main__':
    app.run(host='127.0.0.1', port=8086, debug=False)
