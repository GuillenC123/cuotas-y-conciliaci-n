# Sistema de cuotas, conciliación y alertas preventivas de morosidad (versión final PROY)

Aplicación web para que la junta de propietarios o la administración de un condominio:

1. Mantenga el **padrón de unidades** y sus cuotas.
2. **Suba el estado de cuenta del banco (CSV)** y **concilie automáticamente** cada abono con la unidad que pagó (por n° de operación reportado por el vecino, por código de unidad en la descripción o por nombre del propietario).
3. Vea la **morosidad** histórica por unidad y mes, con días de retraso.
4. **Alertas de morosidad con Machine Learning (US12)**: el servidor (función `predecir_morosidad` de Supabase) estima qué unidades no pagarán a tiempo en el mes, con su probabilidad y lo que hay que hacer. Cada predicción queda registrada (pantalla *Registro ML*). Si el servidor no responde, la pantalla usa la regla manual de la junta.
5. **Recordatorio cordial por WhatsApp (US13)** para las unidades con alerta, sin mencionar puntajes.
6. Publique un **reporte mensual de ingresos y egresos** visible para todos los vecinos.
7. Exporte el **dataset para el modelo de ML del APF3**.

## Correr en local

### 1. Iniciar el Frontend (Next.js)
```bash
npm install
npm run dev        # http://localhost:3000
npm run test       # pruebas unitarias de conciliación y del modelo ML
npm run build      # genera la carpeta out/ para publicar
```

### 2. Modelo servido por Supabase (obligatorio para Alertas ML)
En *Supabase → SQL Editor* ejecutar, en este orden:
1. `supabase/schema.sql` (solo la primera vez).
2. `supabase/modelo_servidor.sql`: crea `modelo_ml`, `predicciones` y las funciones de predicción.
3. `ml/modelo_activar.sql`: lo genera el notebook y carga el modelo activo (versión, umbral y cupo).

Si se vuelve a entrenar el notebook, basta con ejecutar el nuevo `ml/modelo_activar.sql`: la web no se vuelve a publicar.

### 3. API en Python (alternativa, opcional)
```bash
pip install -r ml/requirements.txt
npm run api        # http://localhost:8000  (documentación en /docs)
```
Carga `ml/modelo_morosidad.joblib` (Pipeline de scikit-learn) y `ml/modelo_meta.json`. Sirve para probar el modelo fuera de la app.

### 4. Modelo (notebook)
`ml/PROY_TD_Grupo5_Modelo.ipynb` corrige y mejora el modelo de APF3 y exporta `modelo_morosidad.joblib`, `modelo_meta.json`, `model_params.json` y `modelo_activar.sql`. El notebook de APF3 se conserva como antecedente.

## Publicar con URL pública

### Opción rápida (sin base de datos en la nube)
1. `npm run build` (o usar la carpeta `out/` ya generada).
2. Entrar a https://app.netlify.com/drop e iniciar sesión.
3. Arrastrar la carpeta `out` → Netlify da un link público.

En este modo cada navegador guarda sus propios datos (LocalStorage).

### Opción con base de datos real (recomendada para la sustentación)
1. Crear un proyecto gratis en https://supabase.com.
2. En *SQL Editor*, pegar y ejecutar `supabase/schema.sql`.
3. En *Project Settings → API*, copiar **Project URL** y **anon public key**.
4. Crear un archivo `.env.local` en la raíz:
   ```
   NEXT_PUBLIC_SUPABASE_URL=https://xxxx.supabase.co
   NEXT_PUBLIC_SUPABASE_ANON_KEY=eyJ...
   ```
5. `npm run build` y publicar la carpeta `out/` como en la opción rápida (o importar el repositorio en Vercel con esas dos variables de entorno).

Al abrir la app por primera vez con Supabase vacío, se cargan los datos de ejemplo automáticamente.

## Limitaciones conocidas

- El login es de demostración (clave y PIN guardados en la base). Pendiente: Supabase Auth y políticas RLS por rol (US15).
- Las políticas de Supabase del MVP permiten acceso con la clave pública: no cargar datos personales reales sin antes activar Auth.
- OCR de capturas como respaldo.
- El modelo de morosidad se entrenó con datos simulados: hay que recalibrarlo con extractos reales (ver CHANGELOG.md).
- La API del modelo no está publicada: en la web pública el cálculo se hace en el navegador.

## Estructura

```
src/lib/conciliacion.ts   lectura del CSV y reglas de conciliación
src/lib/morosidad.ts      estado por unidad, morosidad, reporte mensual y dataset APF3
src/lib/store.ts          persistencia (Supabase / LocalStorage)
src/lib/seed.ts           datos de ejemplo
src/lib/ml.ts             variables y fórmula del modelo de morosidad (igual a ml/morosidad_ml.py)
src/app/admin/alertas     pantalla Alertas ML (US12, US13)
ml/                       notebook, dataset, modelo, API FastAPI (api_ml.py) y figuras del APF3
src/app/admin/*           pantallas del administrador
src/app/vecino            pantalla del vecino
src/app/reporte           reporte mensual (ambos roles)
supabase/schema.sql       tablas de la base de datos
tests/logica.test.ts      pruebas de la lógica
```
