-- =====================================================================================
-- PROY · Modelo de morosidad servido por el backend (Supabase / PostgreSQL)
-- Ejecutar completo en: Supabase > SQL Editor > New query > Run
-- Después ejecutar ml/modelo_activar.sql (lo genera el notebook) para cargar el modelo.
--
-- Qué hace:
--  1. modelo_ml      : guarda el modelo exportado por el notebook (medias, escalas,
--                      coeficientes, umbral, cupo mensual, versión y hash). Solo uno activo.
--  2. predicciones   : registro de cada predicción (entrada, variables, probabilidad,
--                      umbral, versión, fecha y hora). Solo código de unidad: sin nombres.
--  3. predecir_morosidad / predecir_lote : validan la entrada, calculan las 9 variables
--                      igual que ml/morosidad_ml.py, aplican el modelo y registran.
--  4. probabilidad_variables : para el simulador de la pantalla (no se registra).
--  5. configurar_umbral, purgar_predicciones : umbral configurable y conservación de datos.
-- =====================================================================================

create table if not exists modelo_ml (
  version text primary key,
  params jsonb not null,
  umbral numeric(4,3) not null check (umbral > 0 and umbral < 1),
  cupo_mensual int not null default 24 check (cupo_mensual between 1 and 500),
  activo boolean not null default false,
  sha256 text not null default '',
  creado_en timestamptz not null default now()
);
create unique index if not exists modelo_ml_un_activo on modelo_ml (activo) where activo;

create table if not exists predicciones (
  id bigint generated always as identity primary key,
  creado_en timestamptz not null default now(),
  lote uuid,
  origen text not null default 'app',
  unidad text not null,
  periodo_objetivo text not null,
  entrada jsonb not null,
  variables jsonb not null,
  probabilidad numeric(6,4) not null check (probabilidad between 0 and 1),
  umbral numeric(4,3) not null,
  riesgo text not null check (riesgo in ('bajo','medio','alto')),
  alerta boolean not null,
  en_cupo boolean not null default true,
  accion text not null,
  version_modelo text not null
);
create index if not exists predicciones_fecha on predicciones (creado_en desc);
create index if not exists predicciones_unidad on predicciones (periodo_objetivo, unidad);

-- RLS: la clave pública solo puede LEER. Escribir solo se puede a través de las funciones.
alter table modelo_ml enable row level security;
alter table predicciones enable row level security;
drop policy if exists lectura_modelo on modelo_ml;
create policy lectura_modelo on modelo_ml for select to anon using (true);
drop policy if exists lectura_predicciones on predicciones;
create policy lectura_predicciones on predicciones for select to anon using (true);

-- -------------------------------------------------------------------------------------
-- Validación de la entrada (mismas reglas que validar_registro() de ml/morosidad_ml.py)
-- -------------------------------------------------------------------------------------
create or replace function _validar_registro(p jsonb) returns text[]
language plpgsql immutable as $$
declare
  errores text[] := '{}';
  unidad text := btrim(coalesce(p->>'unidad', ''));
  objetivo text := btrim(coalesce(p->>'periodo_objetivo', ''));
  h jsonb;
  i int := 0;
  per text;
  vistos text[] := '{}';
  cuota numeric;
  pagado numeric;
  dias numeric;
begin
  if jsonb_typeof(p) is distinct from 'object' then
    return array['La entrada debe ser un objeto JSON.'];
  end if;
  if unidad !~ '^[A-Z]-[0-9]{3}$' then
    errores := array_append(errores, 'Código de unidad inválido (formato esperado: A-101).'::text);
  end if;
  if objetivo !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' then
    errores := array_append(errores, 'Periodo objetivo inválido (formato esperado: AAAA-MM).'::text);
  end if;
  if jsonb_typeof(p->'historial') is distinct from 'array' or jsonb_array_length(p->'historial') = 0 then
    return array_append(errores, 'El historial debe tener al menos un mes pagado o pendiente.'::text);
  end if;
  if jsonb_array_length(p->'historial') > 60 then
    errores := array_append(errores, 'El historial no puede tener más de 60 meses.'::text);
  end if;
  for h in select value from jsonb_array_elements(p->'historial') loop
    i := i + 1;
    per := coalesce(h->>'periodo', '');
    if per !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' then
      errores := array_append(errores, format('Mes %s: periodo inválido.', i)::text);
      continue;
    end if;
    if objetivo ~ '^[0-9]{4}-(0[1-9]|1[0-2])$' and per >= objetivo then
      errores := array_append(errores, format('Mes %s: el historial solo puede tener meses anteriores al periodo objetivo.', i)::text);
    end if;
    if per = any(vistos) then
      errores := array_append(errores, format('Mes %s: periodo repetido (%s).', i, per)::text);
    end if;
    vistos := vistos || per;
    if jsonb_typeof(h->'cuota') is distinct from 'number' or jsonb_typeof(h->'monto_pagado') is distinct from 'number' then
      errores := array_append(errores, format('Mes %s: cuota y monto pagado deben ser números.', i)::text);
      continue;
    end if;
    cuota := (h->>'cuota')::numeric;
    pagado := (h->>'monto_pagado')::numeric;
    if cuota <= 0 or cuota > 2000 then
      errores := array_append(errores, format('Mes %s: cuota fuera de rango (0 a 2000).', i)::text);
    end if;
    if pagado < 0 or pagado > cuota + 0.01 then
      errores := array_append(errores, format('Mes %s: monto pagado fuera de rango (0 a la cuota).', i)::text);
    end if;
    if h ? 'dias_retraso' and jsonb_typeof(h->'dias_retraso') <> 'null' then
      if jsonb_typeof(h->'dias_retraso') <> 'number' or (h->>'dias_retraso')::numeric <> trunc((h->>'dias_retraso')::numeric) then
        errores := array_append(errores, format('Mes %s: días de retraso debe ser un entero.', i)::text);
        continue;
      end if;
      dias := (h->>'dias_retraso')::numeric;
      if dias < 0 or dias > 400 then
        errores := array_append(errores, format('Mes %s: días de retraso fuera de rango (0 a 400).', i)::text);
      end if;
    end if;
  end loop;
  return errores;
end $$;

-- -------------------------------------------------------------------------------------
-- Variables del modelo (mismo cálculo que calcular_variables() de ml/morosidad_ml.py)
-- -------------------------------------------------------------------------------------
create or replace function _variables_morosidad(p_hist jsonb, p_objetivo text, p_unidad text) returns jsonb
language plpgsql immutable as $$
declare
  h jsonb;
  n int := 0;
  pag boolean[] := '{}';
  mor int[] := '{}';
  ret numeric[] := '{}';
  pun int[] := '{}';
  ok boolean;
  d numeric;
  consecutivos int := 0;
  k int;
  desde int;
  suma_ret numeric := 0;
  puntuales int := 0;
  mes int := split_part(p_objetivo, '-', 2)::int;
begin
  for h in select value from jsonb_array_elements(p_hist) order by value->>'periodo' loop
    n := n + 1;
    ok := (h->>'monto_pagado')::numeric >= (h->>'cuota')::numeric - 0.01;
    d := coalesce(nullif(h->>'dias_retraso', '')::numeric, 0);
    pag := pag || ok;
    mor := mor || (case when (not ok) or d > 15 then 1 else 0 end);
    ret := ret || (case when ok then least(d, 30) else 30 end);
    pun := pun || (case when ok and d = 0 then 1 else 0 end);
  end loop;
  for k in reverse n..1 loop
    exit when pag[k];
    consecutivos := consecutivos + 1;
  end loop;
  desde := greatest(1, n - 2);
  for k in desde..n loop
    suma_ret := suma_ret + ret[k];
    puntuales := puntuales + pun[k];
  end loop;
  return jsonb_build_object(
    'meses_historial', n,
    'meses_deuda_previos', consecutivos,
    'moroso_mes_anterior', case when n > 0 then mor[n] else 0 end,
    'tasa_morosidad_hist', case when n > 0 then round((select sum(x) from unnest(mor) x)::numeric / n, 4) else 0 end,
    'retraso_prom_3m', case when n > 0 then round(suma_ret / (n - desde + 1), 2) else 0 end,
    'pagos_puntuales_3m', puntuales,
    'es_mes_gratificacion', case when mes in (7, 12) then 1 else 0 end,
    'es_campana_escolar', case when mes = 3 then 1 else 0 end,
    'torre', split_part(p_unidad, '-', 1)
  );
end $$;

-- Probabilidad con los parámetros exportados del Pipeline (StandardScaler + one-hot + regresión logística)
create or replace function _probabilidad(p_x jsonb, p_params jsonb) returns double precision
language plpgsql immutable as $$
declare
  z double precision := (p_params->>'intercepto')::double precision;
  i int;
  col text;
  v text;
  prob double precision;
begin
  for i in 0..jsonb_array_length(p_params->'variables_num') - 1 loop
    v := p_params->'variables_num'->>i;
    z := z + (p_params->'coeficientes'->>i)::double precision
             * (((p_x->>v)::double precision - (p_params->'media'->>i)::double precision)
                / (p_params->'escala'->>i)::double precision);
  end loop;
  for i in 0..jsonb_array_length(p_params->'columnas') - 1 loop
    col := p_params->'columnas'->>i;
    if col like 'cat\_\_torre\_%' and (p_x->>'torre') = substr(col, length('cat__torre_') + 1) then
      z := z + (p_params->'coeficientes'->>i)::double precision;
    end if;
  end loop;
  if z < -700 then return 0; end if;
  if z > 700 then return 1; end if;
  prob := 1 / (1 + exp(-z));
  return prob;
end $$;

create or replace function _nivel_riesgo(p_prob double precision, p_umbral numeric) returns text
language sql immutable as $$
  select case when p_prob >= greatest(p_umbral, 0.70) then 'alto'
              when p_prob >= p_umbral then 'medio' else 'bajo' end
$$;

-- -------------------------------------------------------------------------------------
-- Predicción de una unidad (la llama la app). Valida, predice y registra.
-- -------------------------------------------------------------------------------------
create or replace function predecir_morosidad(p_registro jsonb, p_lote uuid default null, p_origen text default 'app')
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  errores text[];
  m modelo_ml%rowtype;
  x jsonb;
  prob double precision;
  alerta boolean;
  riesgo text;
  accion text;
  nuevo_id bigint;
  unidad text := btrim(coalesce(p_registro->>'unidad', ''));
begin
  errores := _validar_registro(p_registro);
  if coalesce(array_length(errores, 1), 0) > 0 then
    raise exception using errcode = '22023', message = array_to_string(errores, ' ');
  end if;
  if exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'unidades')
     and (select count(*) from unidades) > 0
     and not exists (select 1 from unidades u where u.codigo = unidad) then
    raise exception using errcode = '22023', message = format('La unidad %s no existe en el padrón de la junta.', unidad);
  end if;
  select * into m from modelo_ml where activo limit 1;
  if not found then
    raise exception using errcode = 'P0002', message = 'No hay un modelo activo cargado en el servidor.';
  end if;

  x := _variables_morosidad(p_registro->'historial', p_registro->>'periodo_objetivo', unidad);
  prob := _probabilidad(x, m.params);
  if prob is null or prob = 'NaN'::double precision or prob < 0 or prob > 1 then
    raise exception using errcode = '22003', message = 'El modelo devolvió una probabilidad fuera de rango.';
  end if;
  alerta := prob >= m.umbral;
  riesgo := _nivel_riesgo(prob, m.umbral);
  accion := case when alerta then 'Enviar recordatorio antes del día 10' else 'Sin acción' end;

  insert into predicciones (lote, origen, unidad, periodo_objetivo, entrada, variables, probabilidad, umbral,
                            riesgo, alerta, accion, version_modelo)
  values (p_lote, coalesce(p_origen, 'app'), unidad, p_registro->>'periodo_objetivo', p_registro, x,
          round(prob::numeric, 4), m.umbral, riesgo, alerta, accion, m.version)
  returning id into nuevo_id;

  return jsonb_build_object(
    'id', nuevo_id,
    'unidad', unidad,
    'periodo_objetivo', p_registro->>'periodo_objetivo',
    'probabilidad_morosidad', round(prob::numeric, 3),
    'umbral', m.umbral,
    'riesgo', riesgo,
    'alerta', alerta,
    'en_cupo', true,
    'accion', accion,
    'version_modelo', m.version,
    'variables', x
  );
end $$;

-- -------------------------------------------------------------------------------------
-- Predicción de todo el padrón (pantalla Alertas ML). Aplica el cupo mensual:
-- las alertas que pasan el cupo van al aviso general en vez de recordatorio individual.
-- Una unidad con datos inválidos no detiene el lote: vuelve con su mensaje de error.
-- -------------------------------------------------------------------------------------
create or replace function predecir_lote(p_registros jsonb, p_origen text default 'app')
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  lote uuid := gen_random_uuid();
  r jsonb;
  res jsonb;
  salida jsonb := '[]'::jsonb;
  cupo int;
  e text;
begin
  if jsonb_typeof(p_registros) is distinct from 'array' then
    raise exception using errcode = '22023', message = 'Se esperaba una lista de registros.';
  end if;
  if jsonb_array_length(p_registros) > 500 then
    raise exception using errcode = '22023', message = 'Máximo 500 registros por lote.';
  end if;
  for r in select value from jsonb_array_elements(p_registros) loop
    begin
      res := predecir_morosidad(r, lote, p_origen);
    exception when others then
      get stacked diagnostics e = message_text;
      res := jsonb_build_object('unidad', r->>'unidad', 'periodo_objetivo', r->>'periodo_objetivo', 'error', e);
    end;
    salida := salida || jsonb_build_array(res);
  end loop;

  select cupo_mensual into cupo from modelo_ml where activo limit 1;
  -- ordena las alertas por probabilidad y marca las que exceden el cupo
  with alertas as (
    select (x->>'id')::bigint as id,
           row_number() over (order by (x->>'probabilidad_morosidad')::numeric desc) as puesto
    from jsonb_array_elements(salida) x
    where (x->>'alerta')::boolean is true
  )
  update predicciones p
     set en_cupo = false, accion = 'Incluir en el aviso general del mes (cupo de recordatorios lleno)'
    from alertas a
   where p.id = a.id and a.puesto > coalesce(cupo, 24);

  select coalesce(jsonb_agg(
           case when x ? 'id' then x || jsonb_build_object('en_cupo', p.en_cupo, 'accion', p.accion) else x end
           order by ord), '[]'::jsonb)
    into salida
    from jsonb_array_elements(salida) with ordinality as t(x, ord)
    left join predicciones p on p.id = (x->>'id')::bigint;
  return salida;
end $$;

-- Simulador de la pantalla: probabilidad para variables escritas a mano (no se registra: no es una unidad real)
create or replace function probabilidad_variables(p_vars jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m modelo_ml%rowtype;
  prob double precision;
begin
  select * into m from modelo_ml where activo limit 1;
  if not found then
    raise exception using errcode = 'P0002', message = 'No hay un modelo activo cargado en el servidor.';
  end if;
  prob := _probabilidad(p_vars, m.params);
  return jsonb_build_object('probabilidad_morosidad', round(prob::numeric, 3), 'umbral', m.umbral,
                            'riesgo', _nivel_riesgo(prob, m.umbral), 'version_modelo', m.version);
end $$;

-- Umbral configurable desde la app (solo valores razonables)
create or replace function configurar_umbral(p_umbral numeric) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v text;
begin
  if p_umbral is null or p_umbral < 0.05 or p_umbral > 0.95 then
    raise exception using errcode = '22023', message = 'El umbral debe estar entre 0,05 y 0,95.';
  end if;
  update modelo_ml set umbral = round(p_umbral, 3) where activo returning version into v;
  if v is null then
    raise exception using errcode = 'P0002', message = 'No hay un modelo activo cargado en el servidor.';
  end if;
  return jsonb_build_object('version', v, 'umbral', round(p_umbral, 3));
end $$;

-- Conservación (Ley N.° 29733): borra predicciones con más de N meses (por defecto 12)
create or replace function purgar_predicciones(p_meses int default 12) returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if p_meses < 1 then
    raise exception using errcode = '22023', message = 'El plazo mínimo de conservación es 1 mes.';
  end if;
  delete from predicciones where creado_en < now() - make_interval(months => p_meses);
  get diagnostics n = row_count;
  return n;
end $$;

revoke all on function _validar_registro(jsonb), _variables_morosidad(jsonb, text, text),
  _probabilidad(jsonb, jsonb), _nivel_riesgo(double precision, numeric) from public;
grant execute on function predecir_morosidad(jsonb, uuid, text), predecir_lote(jsonb, text),
  probabilidad_variables(jsonb), configurar_umbral(numeric) to anon;
revoke all on function purgar_predicciones(int) from public;
