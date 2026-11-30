"use client";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useData } from "@/components/DataProvider";
import { Shell } from "@/components/ui";
import { estadoUnidad, primerPeriodo } from "@/lib/morosidad";
import {
  PrediccionML,
  VariablesML,
  calcularVariables,
  enlaceWhatsApp,
  esMoroso,
  motivos,
  registroUnidad,
  reglaManual,
} from "@/lib/ml";
import {
  LIMITE_MS,
  ModeloActivo,
  configurarUmbral,
  modeloActivo,
  predecirLoteServidor,
  predecirUnidad,
  probabilidadSimulador,
} from "@/lib/servidorML";
import { nombrePeriodo, periodoActual, soles, sumarMeses } from "@/lib/util";

const ESTILO_RIESGO: Record<string, string> = {
  alto: "bg-red-100 text-red-800 border-red-300",
  medio: "bg-amber-100 text-amber-800 border-amber-300",
  bajo: "bg-emerald-50 text-emerald-800 border-emerald-200",
};

const SIGNIFICADO: Record<string, string> = {
  alto: "Es muy probable que no pague a tiempo este mes.",
  medio: "Puede atrasarse este mes.",
  bajo: "Lo más probable es que pague a tiempo.",
};

type Pred = PrediccionML & { error?: string };

export default function AlertasPage() {
  const { db, cfg } = useData();
  const actual = periodoActual();
  const [periodo, setPeriodo] = useState(actual);
  const [soloAlertas, setSoloAlertas] = useState(true);
  const [simularCaida, setSimularCaida] = useState(false);
  const [estado, setEstado] = useState<{ cargando: boolean; ok: boolean; error?: string; ms: number }>({ cargando: true, ok: false, ms: 0 });
  const [preds, setPreds] = useState<Pred[]>([]);
  const [modelo, setModelo] = useState<ModeloActivo | null>(null);
  const [intento, setIntento] = useState(0);

  const inicio = primerPeriodo(db.movimientos);
  const opciones = useMemo(() => {
    const out = [actual];
    for (let k = 1; k <= 6; k++) {
      const p = sumarMeses(actual, -k);
      if (p > inicio) out.push(p); // se necesita al menos un mes de historial
    }
    return out;
  }, [actual, inicio]);

  const activas = useMemo(() => db.unidades.filter((u) => u.activa), [db.unidades]);
  const registros = useMemo(
    () => activas.map((u) => registroUnidad(u, db.movimientos, cfg, periodo)).filter((r) => r.historial.length > 0),
    [activas, db.movimientos, cfg, periodo],
  );

  useEffect(() => {
    modeloActivo().then(setModelo);
  }, [intento]);

  useEffect(() => {
    let vivo = true;
    setEstado((e) => ({ ...e, cargando: true }));
    predecirLoteServidor(registros, simularCaida).then((r) => {
      if (!vivo) return;
      setPreds(r.predicciones);
      setEstado({ cargando: false, ok: r.ok, error: r.error, ms: r.ms });
    });
    return () => {
      vivo = false;
    };
  }, [registros, simularCaida, intento]);

  const esPasado = periodo < actual;
  const filas = useMemo(() => {
    const porCodigo = new Map(preds.map((p) => [p.unidad, p]));
    return activas
      .map((u) => {
        const reg = registros.find((r) => r.unidad === u.codigo);
        if (!reg) return null;
        const vars = calcularVariables(reg.historial, periodo, u.codigo);
        const pred = estado.ok ? porCodigo.get(u.codigo) : undefined;
        // Respaldo: sin servidor (o con datos inválidos en esa unidad) se aplica la regla manual de la junta
        const respaldo = !pred || !!pred.error;
        const alerta = respaldo ? reglaManual(vars) : pred!.alerta;
        let real: number | null = null;
        if (esPasado) {
          const fin = estadoUnidad(u, db.movimientos, cfg, inicio).find((p) => p.periodo === periodo);
          if (fin) real = esMoroso({ periodo, cuota: fin.cuota, monto_pagado: fin.pagado, dias_retraso: fin.diasRetraso });
        }
        return { u, pred, vars, real, respaldo, alerta, error: pred?.error };
      })
      .filter((f): f is NonNullable<typeof f> => f !== null)
      .sort((a, b) => {
        if (a.respaldo || b.respaldo) return Number(b.alerta) - Number(a.alerta) || b.vars.meses_deuda_previos - a.vars.meses_deuda_previos;
        return b.pred!.probabilidad_morosidad - a.pred!.probabilidad_morosidad;
      });
  }, [preds, estado.ok, activas, registros, periodo, esPasado, db.movimientos, cfg, inicio]);

  const alertas = filas.filter((f) => f.alerta);
  const individuales = alertas.filter((f) => f.respaldo || f.pred!.en_cupo !== false).length;
  const altos = alertas.filter((f) => !f.respaldo && f.pred!.riesgo === "alto").length;
  const visibles = soloAlertas ? alertas : filas;
  const morososReales = filas.filter((f) => f.real === 1).length;
  const detectados = filas.filter((f) => f.real === 1 && f.alerta).length;
  const cuota = activas[0]?.cuota || 280;
  const degradado = !estado.cargando && !estado.ok;
  // Calidad de datos: si no hay abonos conciliados recientes, el modelo vería a todos como deudores
  const ultimoAbono = db.movimientos.reduce((m, x) => (x.fecha > m ? x.fecha : m), "");
  const diasSinDatos = ultimoAbono ? Math.floor((Date.now() - new Date(`${ultimoAbono}T12:00:00`).getTime()) / 86400000) : null;
  const conError = filas.filter((f) => f.error).length;

  return (
    <Shell rol="admin">
      <div className="space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="h1">Alertas de morosidad (US12)</h1>
            <p className="muted mt-1 max-w-2xl">
              El modelo estima qué unidades no pagarán a tiempo en el mes elegido (no pagan, pagan una parte o pagan con más
              de 15 días de retraso), usando solo los pagos registrados antes del día 1. Sirve para recordarles antes del
              vencimiento (día {cfg.diaVencimiento}).
            </p>
          </div>
          <div className="text-right text-xs text-slate-500 space-y-0.5">
            <div>
              Cálculo:{" "}
              <span className="font-semibold text-slate-700">
                {estado.cargando ? "consultando al servidor…" : estado.ok ? `servidor (Supabase) · ${estado.ms} ms` : "regla manual de respaldo"}
              </span>
            </div>
            {modelo && (
              <div>
                Modelo {modelo.version} · umbral {modelo.umbral} · cupo {modelo.cupo_mensual} recordatorios/mes
              </div>
            )}
            <div>
              <Link className="underline" href="/admin/predicciones/">
                Ver registro de predicciones
              </Link>
            </div>
          </div>
        </div>

        {diasSinDatos !== null && diasSinDatos > 20 && periodo === actual && (
          <div className="card border-amber-300 bg-amber-50 text-sm text-amber-900">
            <b>Revise la conciliación:</b> el último abono conciliado es del {ultimoAbono} (hace {diasSinDatos} días). Si falta cargar
            el estado de cuenta, el modelo verá como deudores a quienes sí pagaron. Concilie el estado de cuenta antes de enviar
            recordatorios.
          </div>
        )}

        {degradado && (
          <div className="card border-amber-300 bg-amber-50 text-sm space-y-2">
            <div className="font-semibold text-amber-900">El servicio de predicción no respondió</div>
            <div className="text-amber-900">Motivo: {estado.error}</div>
            <div className="text-amber-900">
              Mientras tanto la lista usa la <b>regla manual de la junta</b>: recordar a las unidades que ya deben algún mes. Esta
              regla no detecta a quien todavía no debe. Envíe los recordatorios a esta lista y vuelva a intentar en unos minutos.
            </div>
            <button className="btn" onClick={() => { setSimularCaida(false); setIntento((n) => n + 1); }}>
              Reintentar con el modelo
            </button>
          </div>
        )}
        {!degradado && conError > 0 && (
          <div className="card border-amber-300 bg-amber-50 text-sm text-amber-900">
            {conError} unidad(es) tienen datos que el servidor rechazó; para ellas se usa la regla manual. El motivo aparece en la fila.
          </div>
        )}

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="card">
            <div className="text-xs text-slate-500">Unidades con alerta</div>
            <div className="text-2xl font-bold">
              {alertas.length} <span className="text-sm font-normal text-slate-500">de {filas.length}</span>
            </div>
            {!degradado && modelo && alertas.length > individuales && (
              <div className="text-xs text-slate-500">{alertas.length - individuales} pasan al aviso general (cupo lleno)</div>
            )}
          </div>
          <div className="card">
            <div className="text-xs text-slate-500">Riesgo alto (≥ 70 %)</div>
            <div className="text-2xl font-bold text-red-700">{degradado ? "-" : altos}</div>
          </div>
          <div className="card">
            <div className="text-xs text-slate-500">Cuotas en riesgo</div>
            <div className="text-2xl font-bold">{soles(alertas.length * cuota)}</div>
          </div>
          <div className="card">
            {esPasado ? (
              <>
                <div className="text-xs text-slate-500">Morosos reales detectados</div>
                <div className="text-2xl font-bold">
                  {detectados} <span className="text-sm font-normal text-slate-500">de {morososReales}</span>
                </div>
              </>
            ) : (
              <>
                <div className="text-xs text-slate-500">Mes evaluado</div>
                <div className="text-lg font-bold">{nombrePeriodo(periodo, true)}</div>
              </>
            )}
          </div>
        </div>

        <div className="card space-y-3">
          <div className="flex flex-wrap items-center gap-3">
            <label className="text-sm">
              Mes a predecir{" "}
              <select className="input inline-block w-auto ml-1" value={periodo} onChange={(e) => setPeriodo(e.target.value)}>
                {opciones.map((p) => (
                  <option key={p} value={p}>
                    {nombrePeriodo(p, true)}
                    {p === actual ? " (mes actual)" : " (revisar con lo que pasó)"}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-sm flex items-center gap-1.5">
              <input type="checkbox" checked={soloAlertas} onChange={(e) => setSoloAlertas(e.target.checked)} />
              Mostrar solo unidades con alerta
            </label>
          </div>

          <div className="text-xs text-slate-600 bg-slate-50 border rounded p-2">
            <b>Cómo leer la tabla:</b> la probabilidad es la posibilidad de que la unidad no pague a tiempo este mes.{" "}
            <b>Alto</b> (70 % o más): enviar el recordatorio hoy. <b>Medio</b> (desde el umbral hasta 70 %): enviar el
            recordatorio antes del día 5. <b>Bajo</b>: no hace falta escribir. El resultado es una ayuda: la decisión de escribir
            la toma el administrador.
          </div>

          <div className="overflow-x-auto">
            <table className="tabla">
              <thead>
                <tr>
                  <th>Unidad</th>
                  <th>Propietario</th>
                  <th className="text-center">Meses que debe</th>
                  <th className="text-center">Probabilidad</th>
                  <th className="text-center">Riesgo</th>
                  <th>Por qué</th>
                  <th>Qué hacer</th>
                  {esPasado && <th className="text-center">¿Fue moroso?</th>}
                  <th className="text-center">Recordatorio</th>
                </tr>
              </thead>
              <tbody>
                {visibles.map(({ u, pred, vars, real, respaldo, alerta, error }) => (
                  <tr key={u.id}>
                    <td className="font-semibold">{u.codigo}</td>
                    <td className="whitespace-nowrap">{u.propietario}</td>
                    <td className="text-center tabular-nums">{vars.meses_deuda_previos}</td>
                    <td className="text-center tabular-nums font-semibold">
                      {respaldo ? "-" : `${(pred!.probabilidad_morosidad * 100).toFixed(0)} %`}
                    </td>
                    <td className="text-center">
                      {respaldo ? (
                        <span className="text-xs text-slate-500">regla manual</span>
                      ) : (
                        <span className={`px-2 py-0.5 rounded border text-xs font-semibold ${ESTILO_RIESGO[pred!.riesgo]}`}>
                          {pred!.riesgo.toUpperCase()}
                        </span>
                      )}
                    </td>
                    <td className="text-xs text-slate-600">
                      {error ? <span className="text-amber-800">Datos rechazados: {error}</span> : motivos(vars).join(" · ")}
                    </td>
                    <td className="text-xs">
                      {respaldo
                        ? alerta
                          ? "Recordar: ya debe algún mes"
                          : "Sin acción"
                        : pred!.en_cupo === false
                          ? "Incluir en el aviso general (cupo lleno)"
                          : alerta
                            ? `${SIGNIFICADO[pred!.riesgo]} Enviar recordatorio antes del día ${cfg.diaVencimiento}.`
                            : SIGNIFICADO[pred!.riesgo]}
                    </td>
                    {esPasado && (
                      <td className="text-center text-xs">
                        {real === null ? "-" : real === 1 ? <span className="text-red-700 font-semibold">Sí</span> : "No"}
                      </td>
                    )}
                    <td className="text-center">
                      {alerta && !esPasado && (respaldo || pred!.en_cupo !== false) ? (
                        <a
                          className="btn text-xs py-1"
                          href={enlaceWhatsApp(u, nombrePeriodo(periodo, true), cfg.diaVencimiento)}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          WhatsApp
                        </a>
                      ) : (
                        <span className="text-xs text-slate-400">-</span>
                      )}
                    </td>
                  </tr>
                ))}
                {visibles.length === 0 && (
                  <tr>
                    <td colSpan={9} className="text-center text-slate-500 py-6">
                      {estado.cargando ? "Consultando al servidor…" : "Ninguna unidad supera el umbral de alerta este mes."}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-slate-500">
            La probabilidad solo la ve el administrador. El mensaje de WhatsApp es un recordatorio cordial y no menciona puntajes
            ni deudas. Cada predicción queda registrada con su versión de modelo, fecha y hora. Modelo entrenado con datos
            simulados: los resultados son estimaciones.
          </p>
        </div>

        <EvaluarUnidad periodoPorDefecto={actual} opciones={opciones} />
        <Simulador umbral={modelo?.umbral ?? 0.4} />
        <Ajustes modelo={modelo} simularCaida={simularCaida} setSimularCaida={setSimularCaida} alGuardar={() => setIntento((n) => n + 1)} />
      </div>
    </Shell>
  );
}

// Registro nuevo que dispara la predicción: el administrador elige una unidad y el servidor responde
function EvaluarUnidad({ periodoPorDefecto, opciones }: { periodoPorDefecto: string; opciones: string[] }) {
  const { db, cfg } = useData();
  const [codigo, setCodigo] = useState("");
  const [periodo, setPeriodo] = useState(periodoPorDefecto);
  const [res, setRes] = useState<{ ok: boolean; pred?: PrediccionML & { variables: VariablesML }; error?: string } | null>(null);
  const [cargando, setCargando] = useState(false);

  const evaluar = useCallback(async () => {
    const c = codigo.trim().toUpperCase();
    setRes(null);
    if (!c) return setRes({ ok: false, error: "Escriba el código de la unidad (por ejemplo A-101)." });
    if (!/^[A-Z]-\d{3}$/.test(c)) return setRes({ ok: false, error: `"${codigo}" no es un código válido. Use el formato A-101.` });
    const u = db.unidades.find((x) => x.codigo === c);
    // si la unidad no está en el padrón se envía igual: el servidor también la rechaza (segunda validación)
    const registro = u
      ? registroUnidad(u, db.movimientos, cfg, periodo)
      : { unidad: c, periodo_objetivo: periodo, historial: [{ periodo: sumarMeses(periodo, -1), cuota: 280, monto_pagado: 280, dias_retraso: 0 }] };
    if (u && registro.historial.length === 0) return setRes({ ok: false, error: `${c} no tiene pagos registrados antes de ${nombrePeriodo(periodo, true)}.` });
    setCargando(true);
    const r = await predecirUnidad(registro);
    setCargando(false);
    setRes(r);
  }, [codigo, periodo, db.unidades, db.movimientos, cfg]);

  const u = db.unidades.find((x) => x.codigo === res?.pred?.unidad);
  return (
    <div className="card space-y-3">
      <h2 className="font-semibold">Evaluar una unidad</h2>
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-sm">
          Código de la unidad
          <input className="input mt-1 w-36" placeholder="A-101" value={codigo} onChange={(e) => setCodigo(e.target.value)} onKeyDown={(e) => e.key === "Enter" && evaluar()} />
        </label>
        <label className="text-sm">
          Mes
          <select className="input mt-1 w-auto" value={periodo} onChange={(e) => setPeriodo(e.target.value)}>
            {opciones.map((p) => (
              <option key={p} value={p}>
                {nombrePeriodo(p, true)}
              </option>
            ))}
          </select>
        </label>
        <button className="btn-primary" disabled={cargando} onClick={evaluar}>
          {cargando ? "Consultando…" : "Predecir"}
        </button>
      </div>
      {res && !res.ok && <div className="text-sm text-red-700 bg-red-50 border border-red-200 rounded p-2">No se pudo predecir: {res.error}</div>}
      {res?.ok && res.pred && (
        <div className="text-sm border rounded p-3 space-y-1">
          <div className="flex items-center gap-2">
            <b>{res.pred.unidad}</b> · {nombrePeriodo(res.pred.periodo_objetivo, true)}:
            <span className="text-xl font-bold tabular-nums">{(res.pred.probabilidad_morosidad * 100).toFixed(0)} %</span>
            <span className={`px-2 py-0.5 rounded border text-xs font-semibold ${ESTILO_RIESGO[res.pred.riesgo]}`}>{res.pred.riesgo.toUpperCase()}</span>
          </div>
          <div>
            <b>Qué significa:</b> {SIGNIFICADO[res.pred.riesgo]} ({motivos(res.pred.variables).join(" · ")})
          </div>
          <div>
            <b>Qué hacer:</b> {res.pred.alerta ? `enviar un recordatorio cordial antes del día ${cfg.diaVencimiento}.` : "no hace falta escribirle este mes."}{" "}
            {res.pred.alerta && u && (
              <a className="btn text-xs py-1 ml-1" href={enlaceWhatsApp(u, nombrePeriodo(res.pred.periodo_objetivo, true), cfg.diaVencimiento)} target="_blank" rel="noopener noreferrer">
                WhatsApp
              </a>
            )}
          </div>
          <div className="text-xs text-slate-500">
            Predicción n.° {res.pred.id} registrada en el servidor · modelo {res.pred.version_modelo} · umbral {res.pred.umbral}
          </div>
        </div>
      )}
    </div>
  );
}

// Para la exposición: mover los datos de una unidad y ver cómo cambia la probabilidad (lo calcula el servidor)
function Simulador({ umbral }: { umbral: number }) {
  const [deuda, setDeuda] = useState(0);
  const [morosoAnt, setMorosoAnt] = useState(0);
  const [puntuales, setPuntuales] = useState(2);
  const [retraso, setRetraso] = useState(5);
  const [tasa, setTasa] = useState(0.2);
  const [mes, setMes] = useState("normal");
  const [torre, setTorre] = useState("A");
  const [res, setRes] = useState<{ prob: number; riesgo: PrediccionML["riesgo"] } | null>(null);

  useEffect(() => {
    const vars: VariablesML = {
      meses_historial: 6,
      meses_deuda_previos: deuda,
      moroso_mes_anterior: morosoAnt,
      tasa_morosidad_hist: tasa,
      retraso_prom_3m: retraso,
      pagos_puntuales_3m: puntuales,
      es_mes_gratificacion: mes === "gratificacion" ? 1 : 0,
      es_campana_escolar: mes === "marzo" ? 1 : 0,
      torre,
    };
    const t = setTimeout(() => probabilidadSimulador(vars).then(setRes), 250);
    return () => clearTimeout(t);
  }, [deuda, morosoAnt, puntuales, retraso, tasa, mes, torre]);

  const fila = "flex items-center justify-between gap-3 text-sm";
  return (
    <div className="card space-y-3">
      <h2 className="font-semibold">Simulador del modelo</h2>
      <p className="text-xs text-slate-500">Para explicar el modelo: cambie los datos de una unidad imaginaria. No se guarda ni afecta a los vecinos.</p>
      <div className="grid md:grid-cols-2 gap-x-8 gap-y-3">
        <label className={fila}>
          Meses que debe: {deuda}
          <input type="range" min={0} max={4} value={deuda} onChange={(e) => setDeuda(Number(e.target.value))} />
        </label>
        <label className={fila}>
          Pagos puntuales en los últimos 3 meses: {puntuales}
          <input type="range" min={0} max={3} value={puntuales} onChange={(e) => setPuntuales(Number(e.target.value))} />
        </label>
        <label className={fila}>
          Retraso promedio (3 meses): {retraso} días
          <input type="range" min={0} max={30} value={retraso} onChange={(e) => setRetraso(Number(e.target.value))} />
        </label>
        <label className={fila}>
          % de meses en mora en su historial: {Math.round(tasa * 100)} %
          <input type="range" min={0} max={1} step={0.05} value={tasa} onChange={(e) => setTasa(Number(e.target.value))} />
        </label>
        <label className={fila}>
          ¿El mes pasado fue moroso?
          <select className="input w-auto" value={morosoAnt} onChange={(e) => setMorosoAnt(Number(e.target.value))}>
            <option value={0}>No</option>
            <option value={1}>Sí</option>
          </select>
        </label>
        <label className={fila}>
          Mes
          <select className="input w-auto" value={mes} onChange={(e) => setMes(e.target.value)}>
            <option value="normal">Mes normal</option>
            <option value="marzo">Marzo (campaña escolar)</option>
            <option value="gratificacion">Julio o diciembre (gratificación)</option>
          </select>
        </label>
        <label className={fila}>
          Torre
          <select className="input w-auto" value={torre} onChange={(e) => setTorre(e.target.value)}>
            <option value="A">A</option>
            <option value="B">B</option>
          </select>
        </label>
      </div>
      <div className="flex items-center gap-3 border-t pt-3">
        <span className="text-sm">Probabilidad de mora:</span>
        {res ? (
          <>
            <span className="text-2xl font-bold tabular-nums">{(res.prob * 100).toFixed(1)} %</span>
            <span className={`px-2 py-0.5 rounded border text-xs font-semibold ${ESTILO_RIESGO[res.riesgo]}`}>{res.riesgo.toUpperCase()}</span>
            <span className="text-xs text-slate-500">{res.prob >= umbral ? "tendría alerta" : "sin alerta"} (umbral {umbral})</span>
          </>
        ) : (
          <span className="text-sm text-slate-500">sin conexión con el servidor</span>
        )}
      </div>
    </div>
  );
}

// Umbral configurable y prueba de degradación (para la demo)
function Ajustes({
  modelo,
  simularCaida,
  setSimularCaida,
  alGuardar,
}: {
  modelo: ModeloActivo | null;
  simularCaida: boolean;
  setSimularCaida: (v: boolean) => void;
  alGuardar: () => void;
}) {
  const [valor, setValor] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; txt: string } | null>(null);
  useEffect(() => {
    if (modelo) setValor(String(modelo.umbral));
  }, [modelo]);

  const guardar = async () => {
    const n = Number(valor.replace(",", "."));
    if (!valor.trim() || Number.isNaN(n)) return setMsg({ ok: false, txt: "Escriba un número, por ejemplo 0.4." });
    if (n < 0.05 || n > 0.95) return setMsg({ ok: false, txt: "El umbral debe estar entre 0,05 y 0,95." });
    const r = await configurarUmbral(n);
    setMsg(r.ok ? { ok: true, txt: `Umbral actualizado a ${n}. Las alertas se recalcularon.` } : { ok: false, txt: r.error || "Error" });
    if (r.ok) alGuardar();
  };

  return (
    <details className="card">
      <summary className="font-semibold cursor-pointer">Ajustes del modelo y pruebas</summary>
      <div className="mt-3 grid md:grid-cols-2 gap-6 text-sm">
        <div className="space-y-2">
          <div>
            <b>Umbral de alerta.</b> Con un umbral más bajo se avisa a más unidades (se escapan menos morosos, pero hay más avisos de
            más). Valor recomendado: 0.4 (elegido por el costo de los errores).
          </div>
          <div className="flex gap-2">
            <input className="input w-28" value={valor} onChange={(e) => setValor(e.target.value)} />
            <button className="btn" onClick={guardar}>
              Guardar
            </button>
          </div>
          {msg && <div className={msg.ok ? "text-emerald-700" : "text-red-700"}>{msg.txt}</div>}
        </div>
        <div className="space-y-2">
          <div>
            <b>Prueba de degradación.</b> Simula que el servicio de predicción no responde (o tarda más de {LIMITE_MS / 1000} s) para ver
            qué muestra la pantalla.
          </div>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={simularCaida} onChange={(e) => setSimularCaida(e.target.checked)} />
            Simular servicio caído
          </label>
        </div>
      </div>
    </details>
  );
}
