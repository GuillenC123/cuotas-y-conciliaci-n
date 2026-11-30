// Llamadas al modelo servido por el backend del despliegue (Supabase / PostgreSQL).
// Las funciones SQL están en supabase/modelo_servidor.sql: validan la entrada, calculan las variables,
// aplican el modelo activo de la tabla modelo_ml y registran cada predicción en la tabla predicciones.
import { clienteSupabase } from "./store";
import type { PrediccionML, RegistroML, VariablesML } from "./ml";

export const LIMITE_MS = 6000; // si el servidor tarda más, se usa la regla manual de respaldo

export interface ResultadoLote {
  ok: boolean;
  predicciones: (PrediccionML & { error?: string })[];
  error?: string;
  ms: number;
}

export interface ModeloActivo {
  version: string;
  umbral: number;
  cupo_mensual: number;
  sha256: string;
  creado_en: string;
}

export interface PrediccionRegistrada {
  id: number;
  creado_en: string;
  origen: string;
  unidad: string;
  periodo_objetivo: string;
  probabilidad: number;
  umbral: number;
  riesgo: string;
  alerta: boolean;
  en_cupo: boolean;
  accion: string;
  version_modelo: string;
  variables: VariablesML;
}

function mensaje(e: unknown): string {
  if (e && typeof e === "object" && "message" in e) return String((e as { message: string }).message);
  return String(e);
}

function sinServidor(): string {
  return "La app no está conectada a la base de datos (faltan las variables de Supabase).";
}

// Lote de la pantalla Alertas ML. simularCaida sirve para mostrar la degradación en la demo.
export async function predecirLoteServidor(registros: RegistroML[], simularCaida = false): Promise<ResultadoLote> {
  const t0 = performance.now();
  const sb = clienteSupabase();
  if (!sb) return { ok: false, predicciones: [], error: sinServidor(), ms: 0 };
  if (simularCaida) {
    await new Promise((r) => setTimeout(r, 400));
    return { ok: false, predicciones: [], error: "Servicio de predicción no disponible (caída simulada para la prueba).", ms: 400 };
  }
  try {
    const { data, error } = await sb
      .rpc("predecir_lote", { p_registros: registros, p_origen: "app" })
      .abortSignal(AbortSignal.timeout(LIMITE_MS));
    const ms = Math.round(performance.now() - t0);
    if (error) return { ok: false, predicciones: [], error: error.message, ms };
    return { ok: true, predicciones: data as ResultadoLote["predicciones"], ms };
  } catch (e) {
    const ms = Math.round(performance.now() - t0);
    const txt = mensaje(e);
    return {
      ok: false,
      predicciones: [],
      error: /abort|timeout/i.test(txt) ? `El servidor tardó más de ${LIMITE_MS / 1000} s en responder.` : txt,
      ms,
    };
  }
}

// Predicción de una sola unidad (formulario "Evaluar una unidad")
export async function predecirUnidad(registro: RegistroML): Promise<{ ok: boolean; pred?: PrediccionML & { variables: VariablesML }; error?: string }> {
  const sb = clienteSupabase();
  if (!sb) return { ok: false, error: sinServidor() };
  try {
    const { data, error } = await sb
      .rpc("predecir_morosidad", { p_registro: registro, p_origen: "formulario" })
      .abortSignal(AbortSignal.timeout(LIMITE_MS));
    if (error) return { ok: false, error: error.message };
    return { ok: true, pred: data };
  } catch (e) {
    return { ok: false, error: mensaje(e) };
  }
}

// Simulador: probabilidad para variables escritas a mano (el servidor no la registra)
export async function probabilidadSimulador(vars: VariablesML): Promise<{ prob: number; riesgo: PrediccionML["riesgo"] } | null> {
  const sb = clienteSupabase();
  if (!sb) return null;
  const { data, error } = await sb.rpc("probabilidad_variables", { p_vars: vars });
  if (error || !data) return null;
  return { prob: Number(data.probabilidad_morosidad), riesgo: data.riesgo };
}

export async function modeloActivo(): Promise<ModeloActivo | null> {
  const sb = clienteSupabase();
  if (!sb) return null;
  const { data, error } = await sb
    .from("modelo_ml")
    .select("version, umbral, cupo_mensual, sha256, creado_en")
    .eq("activo", true)
    .maybeSingle();
  if (error || !data) return null;
  return { ...data, umbral: Number(data.umbral) } as ModeloActivo;
}

export async function configurarUmbral(umbral: number): Promise<{ ok: boolean; error?: string }> {
  const sb = clienteSupabase();
  if (!sb) return { ok: false, error: sinServidor() };
  const { error } = await sb.rpc("configurar_umbral", { p_umbral: umbral });
  return error ? { ok: false, error: error.message } : { ok: true };
}

export async function ultimasPredicciones(limite = 200): Promise<{ filas: PrediccionRegistrada[]; error?: string }> {
  const sb = clienteSupabase();
  if (!sb) return { filas: [], error: sinServidor() };
  const { data, error } = await sb
    .from("predicciones")
    .select("id, creado_en, origen, unidad, periodo_objetivo, probabilidad, umbral, riesgo, alerta, en_cupo, accion, version_modelo, variables")
    .order("id", { ascending: false })
    .limit(limite);
  if (error) return { filas: [], error: error.message };
  return { filas: (data || []).map((d) => ({ ...d, probabilidad: Number(d.probabilidad), umbral: Number(d.umbral) })) as PrediccionRegistrada[] };
}
