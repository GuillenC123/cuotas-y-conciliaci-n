"use client";
import Link from "next/link";
import { Fragment, useEffect, useMemo, useState } from "react";
import { Shell } from "@/components/ui";
import { PrediccionRegistrada, ultimasPredicciones } from "@/lib/servidorML";
import { descargarCSV } from "@/lib/util";

// Registro de predicciones del modelo (tabla predicciones de Supabase): permite reproducir
// cualquier resultado mostrado en la demo con su entrada, versión del modelo, fecha y hora.
export default function PrediccionesPage() {
  const [filas, setFilas] = useState<PrediccionRegistrada[]>([]);
  const [error, setError] = useState<string | undefined>();
  const [cargando, setCargando] = useState(true);
  const [buscar, setBuscar] = useState("");
  const [abierta, setAbierta] = useState<number | null>(null);

  const cargar = () => {
    setCargando(true);
    ultimasPredicciones(300).then((r) => {
      setFilas(r.filas);
      setError(r.error);
      setCargando(false);
    });
  };
  useEffect(cargar, []);

  const visibles = useMemo(
    () => filas.filter((f) => !buscar.trim() || f.unidad.includes(buscar.trim().toUpperCase())),
    [filas, buscar],
  );

  const exportar = () =>
    descargarCSV("predicciones.csv", [
      ["id", "fecha_hora", "origen", "unidad", "periodo", "probabilidad", "umbral", "riesgo", "alerta", "en_cupo", "version_modelo"],
      ...visibles.map((f) => [f.id, f.creado_en, f.origen, f.unidad, f.periodo_objetivo, f.probabilidad, f.umbral, f.riesgo, f.alerta ? 1 : 0, f.en_cupo ? 1 : 0, f.version_modelo]),
    ]);

  return (
    <Shell rol="admin">
      <div className="space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="h1">Registro de predicciones</h1>
            <p className="muted mt-1 max-w-2xl">
              Cada vez que el servidor predice, guarda la entrada, las variables calculadas, la probabilidad, el umbral, la versión
              del modelo y la fecha y hora. Solo se guarda el código de la unidad (sin nombres ni teléfonos).
            </p>
          </div>
          <div className="flex gap-2">
            <Link className="btn" href="/admin/alertas/">
              Volver a Alertas
            </Link>
            <button className="btn" onClick={cargar}>
              Actualizar
            </button>
            <button className="btn" onClick={exportar} disabled={!visibles.length}>
              Exportar CSV
            </button>
          </div>
        </div>
        {error && <div className="card text-sm text-red-700">No se pudo leer el registro: {error}</div>}
        <div className="card space-y-3">
          <input className="input w-48" placeholder="Filtrar por unidad (A-101)" value={buscar} onChange={(e) => setBuscar(e.target.value)} />
          <div className="overflow-x-auto">
            <table className="tabla">
              <thead>
                <tr>
                  <th>N.°</th>
                  <th>Fecha y hora</th>
                  <th>Origen</th>
                  <th>Unidad</th>
                  <th>Mes</th>
                  <th className="text-center">Probabilidad</th>
                  <th className="text-center">Umbral</th>
                  <th className="text-center">Riesgo</th>
                  <th className="text-center">Alerta</th>
                  <th>Versión</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {visibles.map((f) => (
                  <Fragment key={f.id}>
                    <tr>
                      <td className="tabular-nums">{f.id}</td>
                      <td className="whitespace-nowrap">{new Date(f.creado_en).toLocaleString("es-PE")}</td>
                      <td>{f.origen}</td>
                      <td className="font-semibold">{f.unidad}</td>
                      <td>{f.periodo_objetivo}</td>
                      <td className="text-center tabular-nums">{(f.probabilidad * 100).toFixed(1)} %</td>
                      <td className="text-center tabular-nums">{f.umbral}</td>
                      <td className="text-center">{f.riesgo}</td>
                      <td className="text-center">{f.alerta ? (f.en_cupo ? "sí" : "aviso general") : "no"}</td>
                      <td className="text-xs">{f.version_modelo}</td>
                      <td>
                        <button className="text-xs underline" onClick={() => setAbierta(abierta === f.id ? null : f.id)}>
                          {abierta === f.id ? "ocultar" : "variables"}
                        </button>
                      </td>
                    </tr>
                    {abierta === f.id && (
                      <tr>
                        <td colSpan={11} className="text-xs bg-slate-50">
                          <code>{JSON.stringify(f.variables)}</code>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
                {!visibles.length && (
                  <tr>
                    <td colSpan={11} className="text-center text-slate-500 py-6">
                      {cargando ? "Cargando…" : "Todavía no hay predicciones registradas."}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </Shell>
  );
}
