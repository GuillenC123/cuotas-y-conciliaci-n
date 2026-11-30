# CHANGELOG

## PROY (semana 17) · versión final integrada

### Modelo (ml/PROY_TD_Grupo5_Modelo.ipynb)
- Corrección de APF3 según la revisión (tabla de corrección en la sección 5 del notebook):
  - `modelo_morosidad.joblib` es ahora directamente el `Pipeline` (StandardScaler + OneHotEncoder + LogisticRegression).
  - Versión identificada con hash de parámetros (`morosidad-v2-763893c9`), umbral, cupo y esquema JSON en `modelo_meta.json`.
  - `requirements.txt` generado por el notebook.
  - Validación de la entrada (`validar_registro`) con mensajes claros.
  - Ficha de coherencia con los 7 criterios ejecutados en código.
  - Nuevas métricas: F2, ROC-AUC, PR-AUC, costo esperado en soles, intervalo bootstrap y prueba de estrés.
- Ciclo de mejora: se probaron 4 variables nuevas (descartadas: +0.009 de F2) y una grilla de C más amplia; se adoptó el umbral por costo de errores (0.6 → 0.4) y un cupo de 24 recordatorios al mes.
- Resultado en prueba: recall 0.868 → 0.974, precisión 0.702 → 0.627, F2 0.829 → 0.877, costo esperado S/ 605 → S/ 313.
- Extensión: segmentación de unidades con K-Means (4 segmentos).

### Integración y app
- La predicción corre en el servidor del despliegue: `supabase/modelo_servidor.sql` (funciones `predecir_morosidad` y `predecir_lote`, que leen el modelo activo de la tabla `modelo_ml`).
- Registro de cada predicción en la tabla `predicciones` (entrada, variables, probabilidad, umbral, versión, fecha y hora) y pantalla **Registro ML** para consultarlo y exportarlo.
- Alertas ML: resultado explicado en lenguaje de negocio (qué significa y qué hacer), cupo mensual, umbral configurable, formulario **Evaluar una unidad**.
- Validaciones: código de unidad, periodo, montos y días se validan en la app y otra vez en el servidor; la unidad debe existir en el padrón.
- Degradación controlada: si el servidor no responde o tarda más de 6 s, la pantalla usa la regla manual de la junta (recordar a quien ya debe) y lo avisa; hay un interruptor para simular la caída en la demo.
- Se quitó el cálculo del modelo en el navegador: el simulador también consulta al servidor (sin registrar, porque no es una unidad real).
- API FastAPI actualizada al nuevo artefacto (alternativa opcional).
- Conservación de datos: función `purgar_predicciones(meses)` (Ley N.° 29733).

## APF3 (semana 15)
- Modelo de regresión logística, pantalla Alertas ML, API FastAPI y cálculo de respaldo en el navegador (rama feat/ml-apf3).

## APF2 (semana 10)
- MVP de cuotas y conciliación (US01 a US11) con Next.js y Supabase, publicado en Netlify.
