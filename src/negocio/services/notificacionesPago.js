import fs from 'fs/promises';
import fsSync from 'fs';
import { createRequire } from 'module';
import os from 'os';
import path from 'path';
import { Arca } from '@arcasdk/core';
import { pool } from '../../daos/db/pgClient.js';
import { ContainerPg } from '../../daos/container/containerPg.js';
import enviarMail from '../utils/nodemailer.js';
import { renderFacturaPdfBuffer } from '../utils/facturaPdfBuffer.js';
import { NumerosALetras } from 'numero-a-letras';



const CERT_PATH = path.resolve('src/afip_certs/certificado.crt');
const KEY_PATH = path.resolve('src/afip_certs/clave.key');

const MAPEO_LETRAS_AFIP = {
  1: 'A', 2: 'A', 3: 'A', 4: 'A', 201: 'A', 202: 'A', 203: 'A',
  6: 'B', 7: 'B', 8: 'B', 9: 'B', 206: 'B', 207: 'B', 208: 'B',
  11: 'C', 12: 'C', 13: 'C', 15: 'C', 211: 'C', 212: 'C', 213: 'C',
  51: 'M', 52: 'M', 53: 'M', 54: 'M',
  19: 'E', 20: 'E', 21: 'E',
  195: 'T', 196: 'T', 197: 'T'
};

const esEmailValido = (email) =>
  /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || '').trim());

const esFlagActivo = (val) =>
  ['S', 'SI', 'TRUE', '1', 'T', 'Y', 'YES'].includes(
    String(val ?? '').trim().toUpperCase()
  );

function normalizarListaCorreos(valores) {
  const unicos = new Set();

  for (const valor of valores) {
    if (!valor) continue;
    const partes = Array.isArray(valor)
      ? valor
      : String(valor).split(/[;,|\s]+/);

    for (const parte of partes) {
      const correo = String(parte || '').trim().toLowerCase();
      if (correo && esEmailValido(correo)) {
        unicos.add(correo);
      }
    }
  }

  return [...unicos];
}

function extraerAnioDeFecha(raw) {
  if (!raw) return null;
  if (raw instanceof Date) {
    return Number.isNaN(raw.getTime()) ? null : raw.getUTCFullYear();
  }
  const s = String(raw).trim();
  const iso = s.match(/\b(20\d{2})[-/]\d{1,2}[-/]\d{1,2}/);
  if (iso) return Number(iso[1]);
  const latam = s.match(/\b\d{1,2}[-/]\d{1,2}[-/](20\d{2})\b/);
  if (latam) return Number(latam[1]);
  const suelto = s.match(/\b(20\d{2})\b/);
  return suelto ? Number(suelto[1]) : null;
}

function extraerMesAnioDeFecha(raw) {
  if (!raw) return { mes: null, anio: null };

  if (raw instanceof Date) {
    if (Number.isNaN(raw.getTime())) return { mes: null, anio: null };
    return { mes: raw.getUTCMonth() + 1, anio: raw.getUTCFullYear() };
  }

  const s = String(raw).trim();

  // YYYY-MM-DD o YYYY-MM-DDTHH:mm:ss...
  const mIso = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (mIso) {
    return { mes: Number(mIso[2]), anio: Number(mIso[1]) };
  }

  // DD/MM/YYYY o DD-MM-YYYY
  const mLatam = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
  if (mLatam) {
    return { mes: Number(mLatam[2]), anio: Number(mLatam[3]) };
  }

  const parsed = new Date(s);
  if (!Number.isNaN(parsed.getTime())) {
    return { mes: parsed.getUTCMonth() + 1, anio: parsed.getUTCFullYear() };
  }

  return { mes: null, anio: null };
}


function resolverPeriodoFacturaDesdeCargo({ alumnoData = {}, pago = {}, body = {} } = {}) {
  const cuotaRaw = String(alumnoData?.cuota ?? pago?.cuota ?? body?.cuota ?? '').trim();
  const texto = String(
    body?.concepto ||
    body?.anio_cuota ||
    pago?.descripcion ||
    alumnoData?.descripcion_cc ||
    ''
  ).trim();

  const esCargoEspecial = /inscripci|material/i.test(`${cuotaRaw} ${texto}`);

  const fechaGeneracionCargo =
    alumnoData?.fecha_generacion_cc ??
    pago?.fecha_generacion_cc ??
    body?.fecha_generacion_cc ??
    null;

  const { mes: mesCargo, anio: anioCargo } = extraerMesAnioDeFecha(fechaGeneracionCargo);

  const fechaPago =
    pago?.fecha_transaccion ??
    body?.fecha_transaccion ??
    pago?.fecha_pago ??
    body?.fechaPago ??
    null;
  const { mes: mesPago, anio: anioPago } = extraerMesAnioDeFecha(fechaPago);

  const anioRaw = String(alumnoData?.anio_cc ?? pago?.anio ?? body?.anio ?? '').trim();
  const anioTexto = (anioRaw.match(/\b(20\d{2})\b/) || texto.match(/\b(20\d{2})\b/))?.[1];

  // Inscripciones y materiales: SIEMPRE mes y año de generación del cargo
  if (esCargoEspecial) {
    const mesFinal = mesCargo || mesPago;
    const anioFinal =
      anioCargo ||
      (anioTexto ? Number(anioTexto) : null) ||
      anioPago ||
      new Date().getUTCFullYear();

    if (!mesFinal) return { desde: '', hasta: '', esCargoEspecial: true, tieneFechaCargo: Boolean(mesCargo) };

    const mesPad = String(mesFinal).padStart(2, '0');
    return {
      desde: `01/${mesPad}/${anioFinal}`,
      hasta: `30/${mesPad}/${anioFinal}`,
      esCargoEspecial: true,
      tieneFechaCargo: Boolean(mesCargo)
    };
  }

  // Cuotas: lógica por número de cuota, priorizando año del cargo
  const matchSlash = (cuotaRaw || texto).match(/\b(0?[1-9]|1[0-2])\s*[/-]\s*(20\d{2})\b/);
  const digitosCuota = cuotaRaw.replace(/\D/g, '');

  let mes = matchSlash ? Number(matchSlash[1]) : null;
  if (!mes && digitosCuota) {
    if (digitosCuota.length === 6) {
      const p2 = Number(digitosCuota.slice(0, 2));
      const u2 = Number(digitosCuota.slice(-2));
      if (p2 >= 1 && p2 <= 12) mes = p2;
      else if (u2 >= 1 && u2 <= 12) mes = u2;
    } else {
      const cand = Number(digitosCuota.slice(0, 2));
      if (cand >= 1 && cand <= 12) mes = cand;
    }
  }
  if (!mes && texto) {
    const mNum = texto.match(/(?:cuota|mes)\s*0?([1-9]|1[0-2])\b/i);
    if (mNum) mes = Number(mNum[1]);
  }
  if (!mes) mes = mesCargo || mesPago;

  const anioFinal =
    anioCargo ||
    (anioTexto ? Number(anioTexto) : null) ||
    (matchSlash ? Number(matchSlash[2]) : null) ||
    anioPago ||
    new Date().getUTCFullYear();

  if (!mes) return { desde: '', hasta: '', esCargoEspecial: false, tieneFechaCargo: Boolean(mesCargo) };

  const mesPad = String(mes).padStart(2, '0');
  return {
    desde: `01/${mesPad}/${anioFinal}`,
    hasta: `30/${mesPad}/${anioFinal}`,
    esCargoEspecial: false,
    tieneFechaCargo: Boolean(mesCargo)
  };
}

function formatearFechaDDMMYYYY(raw, { usarHoySiVacio = false, forzarMesDiaAFecha = false } = {}) {
  const hoyAR = () =>
    new Date().toLocaleDateString('es-AR', {
      timeZone: 'America/Argentina/Buenos_Aires'
    });

  if (!raw) return usarHoySiVacio ? hoyAR() : '';

  if (raw instanceof Date) {
    if (Number.isNaN(raw.getTime())) return usarHoySiVacio ? hoyAR() : '';
    const d = String(raw.getUTCDate()).padStart(2, '0');
    const m = String(raw.getUTCMonth() + 1).padStart(2, '0');
    return `${d}/${m}/${raw.getUTCFullYear()}`;
  }

  const s = String(raw).trim();

  if (/^\d{8}$/.test(s)) {
    return `${s.slice(6, 8)}/${s.slice(4, 6)}/${s.slice(0, 4)}`;
  }

  const mIso = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (mIso) {
    return `${mIso[3].padStart(2, '0')}/${mIso[2].padStart(2, '0')}/${mIso[1]}`;
  }

  const mSlash = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
  if (mSlash) {
    let dia = Number(mSlash[1]);
    let mes = Number(mSlash[2]);
    const anio = mSlash[3];

    // Solo invertir si explícitamente sabés que el origen vino en M/D/YYYY
    if (forzarMesDiaAFecha && mes <= 12) {
      [dia, mes] = [mes, dia];
    }

    return `${String(dia).padStart(2, '0')}/${String(mes).padStart(2, '0')}/${anio}`;
  }

  return usarHoySiVacio ? hoyAR() : s;
}


function formatearFechaAR(fechaRaw, { utc = true, offsetDias = 0, diaMes = null } = {}) {
  if (!fechaRaw) return '';
  const d = new Date(fechaRaw);
  if (Number.isNaN(d.getTime())) return '';

  if (utc) {
    if (diaMes !== null) d.setUTCDate(diaMes);
    if (offsetDias) d.setUTCDate(d.getUTCDate() + offsetDias);
    return d.toLocaleDateString('es-AR', { timeZone: 'UTC' });
  }

  if (diaMes !== null) d.setDate(diaMes);
  if (offsetDias) d.setDate(d.getDate() + offsetDias);
  return d.toLocaleDateString('es-AR');
}



function normalizarFechaAfip(raw) {
  if (!raw) return '';
  const s = String(raw).trim();
  if (/^\d{8}$/.test(s)) {
    return `${s.slice(6, 8)}/${s.slice(4, 6)}/${s.slice(0, 4)}`;
  }
  const mIso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (mIso) {
    return `${mIso[3]}/${mIso[2]}/${mIso[1]}`;
  }
  return formatearFechaAR(s, { utc: true });
}

function formatearFechaLocalOAfip(raw) {
  if (!raw) return '';
  const s = String(raw).trim();

  if (/^\d{8}$/.test(s)) {
    return `${s.slice(6, 8)}/${s.slice(4, 6)}/${s.slice(0, 4)}`;
  }
  const mIso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (mIso) {
    return `${mIso[3]}/${mIso[2]}/${mIso[1]}`;
  }
  return formatearFechaAR(s, { utc: true });
}

function resolverConceptoPeriodo({ alumnoData, body, pago, fechaRef }) {
  const anioCuota = String(
    body?.concepto ||
    body?.anio_cuota ||
    alumnoData?.descripcion_cc ||
    pago?.descripcion ||
    ''
  );

  if (/inscripci/i.test(anioCuota)) return anioCuota.substring(0, 30);
  if (/material/i.test(anioCuota)) return anioCuota.substring(0, 23);

  const cuotaRaw = alumnoData?.cuota ?? body?.cuota;
  const anioRaw = alumnoData?.anio_cc ?? body?.anio ?? new Date(fechaRef).getUTCFullYear();

  if (cuotaRaw !== undefined && cuotaRaw !== null && String(cuotaRaw).trim() !== '') {
    const cuotaStr = String(cuotaRaw).trim();
    if (cuotaStr.includes('/')) return cuotaStr;
    const anioStr = String(anioRaw).trim();
    if (cuotaStr.endsWith(anioStr) && cuotaStr.length > anioStr.length) {
      const pref = cuotaStr.slice(0, -anioStr.length);
      return `${pref}/${anioStr}`;
    }
    return `${cuotaStr}/${anioStr}`;
  }

  return anioCuota || 'Cuota';
}

function resolverMesAnioCuota({ alumnoData, body, pago, fechaRef }) {
  const textoFuente = String(
    body?.concepto || body?.anio_cuota || alumnoData?.descripcion_cc || pago?.descripcion || ''
  );
  const cuotaRaw = alumnoData?.cuota ?? body?.cuota ?? '';
  const fechaGeneracionCargo =
    alumnoData?.fecha_generacion_cc ?? pago?.fecha_generacion_cc ?? body?.fecha_generacion_cc ?? null;

  let mes = null;
  let anio = extraerAnioDeFecha(fechaGeneracionCargo);

  const matchSlash = String(cuotaRaw).match(/^(\d{1,2})\s*\/\s*(\d{4})$/);
  if (matchSlash) {
    mes = Number(matchSlash[1]);
    if (!anio) anio = Number(matchSlash[2]);
  } else {
    const mesMatch = String(cuotaRaw).match(/\d{1,2}/);
    if (mesMatch) mes = Number(mesMatch[0]);
    const anioRaw = alumnoData?.anio_cc ?? body?.anio ?? '';
    if (!anio && /^\d{4}$/.test(String(anioRaw).trim())) anio = Number(anioRaw);
  }

  if (!anio) {
    const anioTexto = textoFuente.match(/\b(20\d{2})\b/);
    if (anioTexto) anio = Number(anioTexto[1]);
  }
  if (!mes) {
    const mesTexto = textoFuente.match(/(?:cuota|mes)\s*(\d{1,2})/i);
    if (mesTexto) mes = Number(mesTexto[1]);
  }

  const baseFecha = new Date(fechaRef);
  const anioFinal = anio || (Number.isNaN(baseFecha.getTime()) ? 2026 : baseFecha.getUTCFullYear());
  const mesFinal = mes && mes >= 1 && mes <= 12
    ? mes
    : (Number.isNaN(baseFecha.getTime()) ? 12 : baseFecha.getUTCMonth() + 1);

  return { mes: mesFinal, anio: anioFinal };
}

function formatearImporteEnLetras(importe) {
  const num = Math.abs(Number(importe) || 0);
  if (typeof NumerosALetras === 'function') {
    const texto = NumerosALetras(num, {
      plural: 'pesos',
      singular: 'peso',
      centPlural: 'centavos',
      centSingular: 'centavo'
    }).replace(' M.N.', ' centavos');
    return texto.charAt(0).toUpperCase() + texto.slice(1);
  }
  const entero = Math.floor(num);
  const centavos = String(Math.round((num - entero) * 100)).padStart(2, '0');
  return `${entero.toLocaleString('es-AR')} pesos ${centavos}/100 centavos`;
}

export function construirQrAfipUrl({
  fechaRaw,
  cuitEmisor,
  puntoVenta,
  tipoComprobante,
  numeroComprobante,
  importe,
  tipoDocRec = 99,
  nroDocRec = 0,
  cae
}) {
  const caeNum = Number(String(cae || '').replace(/\D/g, ''));
  if (!caeNum) return 'https://www.afip.gob.ar/fe/qr/';

  let fechaFinal = new Date().toISOString().split('T')[0];
  if (fechaRaw) {
    const str = String(fechaRaw).trim();
    if (/^\d{8}$/.test(str)) {
      fechaFinal = `${str.slice(0, 4)}-${str.slice(4, 6)}-${str.slice(6, 8)}`;
    } else {
      const mIso = str.match(/^(\d{4}-\d{2}-\d{2})/);
      if (mIso) {
        fechaFinal = mIso[1];
      } else {
        const parsed = new Date(str);
        if (!Number.isNaN(parsed.getTime())) {
          fechaFinal = parsed.toISOString().split('T')[0];
        }
      }
    }
  }

  const payloadQr = {
    ver: 1,
    fecha: fechaFinal,
    cuit: Number(String(cuitEmisor || '').replace(/\D/g, '')) || 0,
    ptoVta: Number(puntoVenta) || 1,
    tipoCmp: Number(tipoComprobante) || 11,
    nroCmp: Number(numeroComprobante) || 0,
    importe: Math.abs(Number(Number(importe || 0).toFixed(2))),
    moneda: 'PES',
    ctz: 1,
    tipoDocRec: Number(tipoDocRec) || 99,
    nroDocRec: Number(String(nroDocRec || 0).replace(/\D/g, '')) || 0,
    tipoCodAut: 'E',
    codAut: caeNum
  };

  const base64Json = Buffer.from(JSON.stringify(payloadQr), 'utf8').toString('base64');
  return `https://www.afip.gob.ar/fe/qr/?p=${base64Json}`;
}

export async function obtenerCorreosAlumnoYAllegados(db = pool, idAlumno) {
  const sqlPersonas = `
    SELECT DISTINCT
      p.id_persona,
      p.correo_electronico,
      p.recibe_notif_x_correo,
      p.activo
    FROM public.persona p
    WHERE p.id_persona IN (
      SELECT a.id_persona
      FROM public.alumno a
      WHERE a.id_alumno = $1
      UNION
      SELECT pa.id_persona
      FROM public.persona_allegado pa
      WHERE pa.id_alumno = $1
        AND (
          pa.activo IS NULL
          OR UPPER(TRIM(pa.activo::text)) IN ('S', 'SI', 'TRUE', '1', 'T', 'Y', 'YES')
        )
    )
  `;

  const { rows } = await db.query(sqlPersonas, [Number(idAlumno)]);

  const correosHabilitados = rows
    .filter((r) => {
      const personaActiva =
        r.activo === null || r.activo === undefined || esFlagActivo(r.activo);
      const aceptaCorreo = esFlagActivo(r.recibe_notif_x_correo);
      return personaActiva && aceptaCorreo;
    })
    .map((r) => r.correo_electronico);

  return normalizarListaCorreos(correosHabilitados);
}

export function construirLogoHtml(logoRaw, nombreEscuela) {
  if (!logoRaw) return '';
  const limpio = String(logoRaw).trim();
  if (!limpio) return '';

  let srcLogo = limpio;
  if (
    !limpio.startsWith('http://') &&
    !limpio.startsWith('https://') &&
    !limpio.startsWith('data:image/')
  ) {
    const sinEspacios = limpio.replace(/\s+/g, '');
    const esBase64 = /^[A-Za-z0-9+/=]+$/.test(sinEspacios) && sinEspacios.length > 100;
    if (esBase64) {
      srcLogo = `data:image/png;base64,${sinEspacios}`;
    } else {
      const baseApi = String(
        process.env.REACT_APP_API_URL || process.env.API_URL || ''
      ).replace(/\/+$/, '');
      const rutaRelativa = limpio.startsWith('/') ? limpio : `/${limpio}`;
      srcLogo = baseApi ? `${baseApi}${rutaRelativa}` : rutaRelativa;
    }
  }

  return `
    <img
      src="${srcLogo}"
      alt="Logo ${nombreEscuela || 'Institución'}"
      style="max-height: 54px; max-width: 140px; object-fit: contain; display: block; border-radius: 6px; background: #ffffff; padding: 4px;"
    />
  `;
}

async function consultarDatosEscuelaCompletos(db, idEntidadEducativa) {
  if (!idEntidadEducativa) return null;

  const { rows } = await db.query(
    `SELECT
       ee.identidadeducativa,
       ee.entidadeducativa,
       ee.logo,
       ee.cp,
       to_jsonb(ee)->>'cuit' AS cuit,
       to_jsonb(ee)->>'cuit_institucion' AS cuit_institucion,
       to_jsonb(ee)->>'direccion' AS direccion,
       to_jsonb(ee)->>'numero' AS numero,
       COALESCE(loc.nombre, to_jsonb(ee)->>'localidad_nombre') AS localidad_nombre,
       COALESCE(prov.nombre, to_jsonb(ee)->>'provincia_nombre') AS provincia_nombre,
       COALESCE(param.ingresos_brutos, to_jsonb(ee)->>'ingresos_brutos') AS ingresos_brutos,
       COALESCE(param.condicion_iva, to_jsonb(ee)->>'condicion_iva') AS condicion_iva,
       COALESCE(param.inicio_actividades, to_jsonb(ee)->>'inicio_actividades') AS inicio_actividades
     FROM public.entidades_educativas ee
     LEFT JOIN public.localidad loc
       ON loc.id_localidad = NULLIF(to_jsonb(ee)->>'localidad', '')::bigint
     LEFT JOIN public.provincia prov
       ON prov.id_provincia = NULLIF(to_jsonb(ee)->>'provincia', '')::bigint
     LEFT JOIN (
       SELECT
         id_establecimiento,
         MAX(CASE WHEN LOWER(parametro) = 'iibb_institucion' THEN valor END) AS ingresos_brutos,
         MAX(CASE WHEN LOWER(parametro) = 'condicion_frente_iva_institucion' THEN valor END) AS condicion_iva,
         MAX(CASE WHEN LOWER(parametro) = 'fecha_inicio_actividades_institucion' THEN valor END) AS inicio_actividades
       FROM public.parametros_sistema
       WHERE LOWER(parametro) IN (
         'iibb_institucion',
         'condicion_frente_iva_institucion',
         'fecha_inicio_actividades_institucion'
       )
       GROUP BY id_establecimiento
     ) AS param
       ON param.id_establecimiento = ee.identidadeducativa
     WHERE ee.identidadeducativa = $1
     LIMIT 1`,
    [Number(idEntidadEducativa)]
  );

  const r = rows[0];
  if (!r) return null;

  return {
    ...r,
    cuit: r.cuit || r.cuit_institucion || ''
  };
}

async function consultarDatosAlumnoYTutor(db, idAlumno, idAlumnoCc) {
  if (!idAlumno) return null;

  const sql = `
    WITH docs_candidatos AS (
      SELECT
        1 AS origen_prio,
        pa.id_persona_allegado,
        ptd.id_tipo_documento,
        ptd.numero::text AS numero_doc,
        COALESCE(
          to_jsonb(td)->>'descripcion',
          to_jsonb(td)->>'nombre',
          to_jsonb(td)->>'codigo',
          to_jsonb(td)->>'tipo_documento',
          to_jsonb(td)->>'sigla',
          'DOC'
        ) AS tipo_doc_label,
        CASE
          WHEN UPPER(
            COALESCE(
              to_jsonb(td)->>'descripcion',
              to_jsonb(td)->>'nombre',
              to_jsonb(td)->>'codigo',
              to_jsonb(td)->>'tipo_documento',
              to_jsonb(td)->>'sigla',
              ''
            )
          ) ~ '(CUIL|CUIT)'
            OR REGEXP_REPLACE(COALESCE(ptd.numero::text, ''), '\\D', '', 'g') ~ '^(20|23|24|27|30|33|34)\\d{9}$'
            THEN 1
          WHEN UPPER(
            COALESCE(
              to_jsonb(td)->>'descripcion',
              to_jsonb(td)->>'nombre',
              to_jsonb(td)->>'codigo',
              to_jsonb(td)->>'tipo_documento',
              to_jsonb(td)->>'sigla',
              ''
            )
          ) LIKE '%DNI%'
            THEN 2
          ELSE 3
        END AS doc_prio
      FROM public.alumno a
      INNER JOIN public.persona_allegado pa ON pa.id_alumno = a.id_alumno
      INNER JOIN public.persona_tipo_documento ptd ON ptd.id_persona = pa.id_persona
      LEFT JOIN public.tipo_documento td ON td.id_tipo_documento = ptd.id_tipo_documento
      WHERE a.id_alumno = $1
        AND (pa.activo IS NULL OR UPPER(TRIM(pa.activo::text)) IN ('S', 'SI', 'TRUE', '1', 'T', 'Y', 'YES'))
        AND NULLIF(TRIM(ptd.numero::text), '') IS NOT NULL

      UNION ALL

      SELECT
        2 AS origen_prio,
        NULL::bigint AS id_persona_allegado,
        ptd.id_tipo_documento,
        ptd.numero::text AS numero_doc,
        COALESCE(
          to_jsonb(td)->>'descripcion',
          to_jsonb(td)->>'nombre',
          to_jsonb(td)->>'codigo',
          to_jsonb(td)->>'tipo_documento',
          to_jsonb(td)->>'sigla',
          'DOC'
        ) AS tipo_doc_label,
        CASE
          WHEN UPPER(
            COALESCE(
              to_jsonb(td)->>'descripcion',
              to_jsonb(td)->>'nombre',
              to_jsonb(td)->>'codigo',
              to_jsonb(td)->>'tipo_documento',
              to_jsonb(td)->>'sigla',
              ''
            )
          ) ~ '(CUIL|CUIT)'
            OR REGEXP_REPLACE(COALESCE(ptd.numero::text, ''), '\\D', '', 'g') ~ '^(20|23|24|27|30|33|34)\\d{9}$'
            THEN 1
          WHEN UPPER(
            COALESCE(
              to_jsonb(td)->>'descripcion',
              to_jsonb(td)->>'nombre',
              to_jsonb(td)->>'codigo',
              to_jsonb(td)->>'tipo_documento',
              to_jsonb(td)->>'sigla',
              ''
            )
          ) LIKE '%DNI%'
            THEN 2
          ELSE 3
        END AS doc_prio
      FROM public.alumno a
      INNER JOIN public.persona_tipo_documento ptd ON ptd.id_persona = a.id_persona
      LEFT JOIN public.tipo_documento td ON td.id_tipo_documento = ptd.id_tipo_documento
      WHERE a.id_alumno = $1
        AND NULLIF(TRIM(ptd.numero::text), '') IS NOT NULL
    ),
    doc_elegido AS (
      SELECT numero_doc, tipo_doc_label
      FROM docs_candidatos
      ORDER BY origen_prio ASC, doc_prio ASC, id_persona_allegado ASC NULLS LAST, id_tipo_documento ASC NULLS LAST
      LIMIT 1
    )
    SELECT
      a.id_alumno,
      TRIM(COALESCE(p_alum.apellidos, '') || ', ' || COALESCE(p_alum.nombres, '')) AS nombre_alumno,
    TRIM(
      CONCAT_WS(
        ' ',
        NULLIF(TRIM(a.direccion_calle::text), ''),
        NULLIF(TRIM(a.direccion_numero::text), ''),
        CASE WHEN NULLIF(TRIM(a.direccion_piso::text), '') IS NOT NULL THEN 'Piso ' || TRIM(a.direccion_piso::text) END,
        CASE WHEN NULLIF(TRIM(a.direccion_depto::text), '') IS NOT NULL THEN 'Depto ' || TRIM(a.direccion_depto::text) END
      )
    ) AS direccion_alumno,
      COALESCE(
        (
          SELECT TRIM(COALESCE(p_tut.apellidos, '') || ' ' || COALESCE(p_tut.nombres, ''))
          FROM public.persona_allegado pa
          INNER JOIN public.persona p_tut ON p_tut.id_persona = pa.id_persona
          WHERE pa.id_alumno = a.id_alumno
            AND (pa.activo IS NULL OR UPPER(TRIM(pa.activo::text)) IN ('S', 'SI', 'TRUE', '1', 'T', 'Y', 'YES'))
          ORDER BY pa.id_persona_allegado ASC NULLS LAST
          LIMIT 1
        ),
        TRIM(COALESCE(p_alum.apellidos, '') || ', ' || COALESCE(p_alum.nombres, ''))
      ) AS persona_allegada,
      (SELECT numero_doc FROM doc_elegido) AS doc_tutor,
      (SELECT tipo_doc_label FROM doc_elegido) AS tipo_doc_tutor,
      acc.cuota,
      acc.descripcion AS descripcion_cc,
      acc.fecha_generacion_cc,
      EXTRACT(YEAR FROM COALESCE(acc.fecha_generacion_cc, CURRENT_DATE))::int AS anio_cc
    FROM public.alumno a
    INNER JOIN public.persona p_alum ON p_alum.id_persona = a.id_persona
    LEFT JOIN public.alumno_cuenta_corriente acc
      ON acc.id_alumno_cc = $2
    WHERE a.id_alumno = $1
    LIMIT 1
  `;

  const { rows } = await db.query(sql, [
    Number(idAlumno),
    idAlumnoCc ? Number(idAlumnoCc) : null
  ]);
  return rows[0] || null;
}

async function consultarArcaDirectoEnProduccion({
  idEntidadEducativa,
  ptoVtaNum,
  codigoCbte,
  nroCmpNum
}) {
  if (!idEntidadEducativa || !nroCmpNum) return null;

  const containerPg = new ContainerPg();
  const parametros = await containerPg.parametros(Number(idEntidadEducativa));
  const cuitParam = Array.isArray(parametros)
    ? parametros.find((p) => p.parametro === 'cuit_institucion')
    : null;

  if (!cuitParam?.valor) {
    throw new Error('No se encontró cuit_institucion en parámetros');
  }

  const arca = new Arca({
    cuit: cuitParam.valor,
    cert: fsSync.readFileSync(CERT_PATH, 'utf8'),
    key: fsSync.readFileSync(KEY_PATH, 'utf8'),
    production: true
  });

  const voucherInfo = await arca.electronicBillingService.getVoucherInfo(
    Number(nroCmpNum),
    Number(ptoVtaNum),
    Number(codigoCbte)
  );

  if (!voucherInfo) return null;

  return {
    cae: String(voucherInfo.codAutorizacion || voucherInfo.CodAutorizacion || ''),
    fchVto: String(voucherInfo.fchVto || voucherInfo.FchVto || ''),
    fechaEmision: String(voucherInfo.cbteFch || voucherInfo.CbteFch || ''),
    importeTotal: Number(voucherInfo.impTotal || voucherInfo.ImpTotal || 0),
    docNro: voucherInfo.docNro,
    docTipo: Number(voucherInfo.docTipo || voucherInfo.DocTipo || 99),
    CbteTipo: Number(codigoCbte)
  };
}

async function enriquecerConConsultaAfipSiExiste({
  consultarFacturaDirecta,
  idEntidadEducativa,
  ptoVtaNum,
  codigoCbte,
  nroCmpNum,
  datosAfip,
  escuela
}) {
  if (!nroCmpNum) {
    return datosAfip;
  }

  try {
    const ejecutorConsulta =
      typeof consultarFacturaDirecta === 'function'
        ? () =>
            consultarFacturaDirecta({
              ptoVta: ptoVtaNum,
              tipoCmp: codigoCbte,
              nroCmp: nroCmpNum,
              puntoVenta: ptoVtaNum,
              tipoComprobante: codigoCbte,
              numeroComprobante: nroCmpNum,
              idEntidadEducativa
            })
        : () =>
            consultarArcaDirectoEnProduccion({
              idEntidadEducativa,
              ptoVtaNum,
              codigoCbte,
              nroCmpNum
            });

    const resp = await Promise.race([
      ejecutorConsulta(),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error('Timeout consulta AFIP')), 4000)
      )
    ]);

    if (!resp) return datosAfip;

    const caeConsulta =
      resp.cae ?? resp.CAE ?? resp.codAutorizacion ?? resp.CodAutorizacion ?? resp.codAut ?? null;
    const vtoConsulta =
      resp.vencimientoCae ?? resp.fchVto ?? resp.FchVto ?? resp.CaeFchVto ?? resp.FchVtoCAE ?? null;
    const fechaConsulta =
      resp.fechaEmision ?? resp.cbteFch ?? resp.CbteFch ?? resp.FechaCbte ?? null;

   /* console.log('[AFIP_COMPARE]', {
      ptoVtaNum,
      codigoCbte,
      nroCmpNum,
      caePrevio: datosAfip?.cae ?? datosAfip?.datosArca?.cae,
      caeConsulta,
      fechaPrevia: datosAfip?.fechaEmision ?? datosAfip?.datosArca?.CbteFch,
      fechaConsulta,
      escuelaKeys: escuela ? Object.keys(escuela).filter((k) => escuela[k]) : []
    });*/

    const prevArca = datosAfip?.datosArca || {};

    const importeConsulta =
      resp.importeTotal ?? resp.impTotal ?? resp.ImpTotal ?? null;

 /*   return {
      ...(datosAfip || {}),
      cae: caeConsulta ?? datosAfip?.cae,
      vencimientoCae: vtoConsulta ?? datosAfip?.vencimientoCae,
      fechaEmision: fechaConsulta ?? datosAfip?.fechaEmision,
      datosArca: {
        ...prevArca,
        ...resp,
        cae: caeConsulta ?? prevArca.cae,
        fchVto: vtoConsulta ?? prevArca.fchVto,
        fechaEmision: fechaConsulta ?? prevArca.fechaEmision,
        CbteFch: fechaConsulta ?? prevArca.CbteFch,
        docTipo: resp.docTipo ?? resp.DocTipo ?? resp.docTipoReceptor ?? prevArca.docTipo,
        docNro: resp.docNro ?? resp.docNroReceptor ?? prevArca.docNro,
        importeTotal: resp.importeTotal ?? resp.impTotal ?? resp.ImpTotal ?? prevArca.importeTotal
      }
    };*/
    return {
      ...(datosAfip || {}),
      cae: caeConsulta ?? datosAfip?.cae,
      vencimientoCae: vtoConsulta ?? datosAfip?.vencimientoCae,
      fechaEmision: fechaConsulta ?? datosAfip?.fechaEmision,
      importeTotal: importeConsulta ?? datosAfip?.importeTotal,
      importeAfipVerificado: importeConsulta !== null,
      datosArca: {
        ...prevArca,
        ...resp,
        cae: caeConsulta ?? prevArca.cae,
        fchVto: vtoConsulta ?? prevArca.fchVto,
        fechaEmision: fechaConsulta ?? prevArca.fechaEmision,
        CbteFch: fechaConsulta ?? prevArca.CbteFch,
        docTipo: resp.docTipo ?? resp.DocTipo ?? resp.docTipoReceptor ?? prevArca.docTipo,
        docNro: resp.docNro ?? resp.docNroReceptor ?? prevArca.docNro,
        importeTotal: importeConsulta ?? prevArca.importeTotal
      }
    };
  } catch (err) {
    console.warn('[AFIP_CONSULTA_FALLBACK]', err.message);
    return datosAfip;
  }
}

export async function construirPayloadFacturaDesdeBD({
  db,
  idAlumno,
  idEntidadEducativa,
  pago,
  datosAfip,
  body,
  escuelaCache = null
}) {
  const [escuela, alumnoData] = await Promise.all([
    escuelaCache
      ? Promise.resolve(escuelaCache)
      : consultarDatosEscuelaCompletos(db, idEntidadEducativa),
    consultarDatosAlumnoYTutor(db, idAlumno, pago?.id_alumno_cc ?? body?.id_alumno_cc)
  ]);

/*  console.log('[PERIODO_INSCRIPCION]', {
    id_alumno_cc_pago: pago?.id_alumno_cc,
    id_alumno_cc_body: body?.id_alumno_cc,
    fecha_generacion_cc_alumno: alumnoData?.fecha_generacion_cc,
    fecha_generacion_cc_pago: pago?.fecha_generacion_cc,
    fecha_transaccion: pago?.fecha_transaccion,
    cuota: alumnoData?.cuota ?? pago?.cuota ?? body?.cuota,
    descripcion: alumnoData?.descripcion_cc ?? pago?.descripcion ?? body?.concepto
  });*/

  const datosArca = datosAfip?.datosArca || {};
  const emisorAfip = datosAfip?.emisor || {};
  const receptorAfip = datosAfip?.receptor || {};

  const codigoCbte = Number(
    datosArca.CbteTipo ??
    datosAfip?.codigoComprobante ??
    pago?.comprobante_tipo ??
    body?.comprobante_tipo ??
    11
  );
  const letraComprobante = MAPEO_LETRAS_AFIP[codigoCbte] || 'C';

  const ptoVtaNum = Number(
    datosAfip?.puntoVenta ??
    pago?.punto_venta ??
    body?.punto_venta ??
    1
  );
  const nroCmpNum = Number(
    datosAfip?.numeroComprobante ??
    pago?.comprobante_numero ??
    body?.comprobante_numero ??
    0
  );

  const fechaEmisionAfipRaw =
    datosArca.CbteFch ??
    datosArca.FechaCbte ??
    datosArca.fechaEmision ??
    datosAfip?.fechaEmision ??
    '';

  const fechaPagoReal =
    pago?.fecha_transaccion ||
    pago?.fecha_pago ||
    body?.fecha_transaccion ||
    body?.fechaPago ||
    new Date().toISOString();

  const fechaRef = fechaEmisionAfipRaw || fechaPagoReal;

  const fechaEmisionStr =
    formatearFechaLocalOAfip(fechaEmisionAfipRaw) ||
    formatearFechaLocalOAfip(fechaPagoReal) ||
    formatearFechaAR(fechaPagoReal, { utc: true });

  const vencimientoPagoStr =
    body?.periodo?.vencimientoPago ||
    formatearFechaLocalOAfip(fechaPagoReal) ||
    formatearFechaAR(fechaPagoReal, { utc: true }) ||
    fechaEmisionStr;

// 1) Importe REAL pagado -> cuerpo de la factura, ítems, totales y letras
    const importeFacturaAbs = Math.abs(
      Number(
        pago?.importe_actualizado ??
        pago?.importe ??
        body?.importe ??
        body?.totales?.total ??
        datosArca.importeTotal ??
        datosArca.impTotal ??
        datosArca.ImpTotal ??
        0
      ) || 0
    );

    // 2) Importe AFIP -> SOLO para el QR (con fallback al importe real si no viene)
    const importeAfipRaw =
      datosArca.importeTotal ??
      datosArca.impTotal ??
      datosArca.ImpTotal ??
      datosAfip?.importeTotal ??
      null;

    const importeQrAbs =
      importeAfipRaw !== null &&
      importeAfipRaw !== undefined &&
      String(importeAfipRaw).trim() !== '' &&
      !Number.isNaN(Number(importeAfipRaw))
        ? Math.abs(Number(importeAfipRaw))
        : importeFacturaAbs;
        
  const conceptoPeriodo = resolverConceptoPeriodo({
    alumnoData,
    body,
    pago,
    fechaRef: fechaPagoReal
  });

  const { mes: mesPeriodo, anio: anioPeriodo } = resolverMesAnioCuota({
    alumnoData,
    body,
    pago,
    fechaRef: fechaPagoReal
  });

const descripcionBase = String(
  body?.concepto || body?.anio_cuota || alumnoData?.descripcion_cc || pago?.descripcion || ''
);
const esCargoEspecial = /inscripci|material/i.test(descripcionBase);

const periodoCalculado = resolverPeriodoFacturaDesdeCargo({ alumnoData, pago, body });

const periodoDesde = periodoCalculado.esCargoEspecial
  ? periodoCalculado.desde
  : (body?.periodo?.desde || periodoCalculado.desde);

const periodoHasta = periodoCalculado.esCargoEspecial
  ? periodoCalculado.hasta
  : (body?.periodo?.hasta || periodoCalculado.hasta);

/*/  const caeFinal =
    datosAfip?.cae ??
    datosArca.cae ??
    datosArca.CAE ??
    datosArca.CodAutorizacion ??
    datosArca.codAut ??
    pago?.cae ??
    body?.cae ??
    '';

  const vtoRaw =
    datosAfip?.vencimientoCae ??
    datosAfip?.fechaVencimientoCae ??
    datosAfip?.fchVto ??
    datosArca.fchVto ??
    datosArca.CaeFchVto ??
    datosArca.vencimientoCae ??
    pago?.vencimiento_cae ??
    body?.vencimientoCae ??
    '';

  const vtoCae =
    normalizarFechaAfip(vtoRaw) ||
    formatearFechaAR(fechaRef, { utc: true, offsetDias: 10 });

  const nombreAlumno = alumnoData?.nombre_alumno || body?.nombrealumno || `Alumno ${idAlumno}`;
  const receptorNombre =
    body?.receptor?.razonSocial ||
    receptorAfip?.razonSocial ||
    alumnoData?.persona_allegada ||
    nombreAlumno;

  const docReceptor =
    (
      alumnoData?.doc_tutor ??
      datosArca.docNro ??
      datosArca.docNroReceptor ??
      receptorAfip?.docNro ??
      body?.receptor?.cuil ??
      body?.nroDoc
    ) || '';

  const tipoDocReceptor =
    (
      alumnoData?.tipo_doc_tutor ??
      datosArca.docTipo ??
      datosArca.docTipoReceptor ??
      receptorAfip?.docTipo
    ) || (docReceptor ? 'DOC' : 'CF');
     */

        const vtoRaw =
      datosArca.fchVto ??
      datosArca.FchVto ??
      datosArca.CaeFchVto ??
      datosArca.vencimientoCae ??
      datosAfip?.vencimientoCae ??
      datosAfip?.fechaVencimientoCae ??
      datosAfip?.fchVto ??
      pago?.vencimiento_cae ??
      body?.vencimientoCae ??
      '';

      const vtoCae =
    normalizarFechaAfip(vtoRaw) ||
    formatearFechaAR(fechaRef, { utc: true, offsetDias: 10 });

  const nombreAlumno = alumnoData?.nombre_alumno || body?.nombrealumno || `Alumno ${idAlumno}`;
  const receptorNombre =
    body?.receptor?.razonSocial ||
    receptorAfip?.razonSocial ||
    alumnoData?.persona_allegada ||
    nombreAlumno;

    const caeFinal =
      datosArca.cae ??
      datosArca.CAE ??
      datosArca.CodAutorizacion ??
      datosArca.codAut ??
      datosAfip?.cae ??
      pago?.cae ??
      body?.cae ??
      '';

    const docTipoAfip =
      datosArca.docTipo ??
      datosArca.docTipoReceptor ??
      receptorAfip?.docTipo ??
      99;

    const docNroAfip =
      datosArca.docNro ??
      datosArca.docNroReceptor ??
      receptorAfip?.docNro ??
      0;

    const docReceptor =
      (docNroAfip && Number(docNroAfip) !== 0 ? docNroAfip : null) ??
      alumnoData?.doc_tutor ??
      body?.receptor?.cuil ??
      body?.nroDoc ??
      '';

    const tipoDocReceptor =
      (docNroAfip && Number(docNroAfip) !== 0 ? docTipoAfip : null) ??
      alumnoData?.tipo_doc_tutor ??
      (docReceptor ? 'DOC' : 'CF');



  const cuitEmisor =
    escuela?.cuit ||
    escuela?.cuit_institucion ||
    emisorAfip?.cuit ||
    body?.emisor?.cuit ||
    body?.cuit_institucion ||
    datosArca?.cuit ||
    '';

 /* const qrUrlFinal =
    datosAfip?.qrUrl ||
    datosAfip?.urlQr ||
    body?.afip?.qrUrl ||
    construirQrAfipUrl({
      fechaRaw: fechaEmisionAfipRaw || fechaRef,
      cuitEmisor,
      puntoVenta: ptoVtaNum,
      tipoComprobante: codigoCbte,
      numeroComprobante: nroCmpNum,
      importe: importeAbs,
      tipoDocRec: datosArca.docTipo ?? datosArca.docTipoReceptor ?? receptorAfip?.docTipo ?? 99,
      nroDocRec: datosArca.docNro ?? datosArca.docNroReceptor ?? receptorAfip?.docNro ?? docReceptor ?? 0,
      cae: caeFinal
    });*/

    const qrUrlFinal = construirQrAfipUrl({
      fechaRaw: fechaEmisionAfipRaw || fechaRef,
      cuitEmisor,
      puntoVenta: ptoVtaNum,
      tipoComprobante: codigoCbte,
      numeroComprobante: nroCmpNum,
      importe: importeQrAbs,
      tipoDocRec: docTipoAfip,
      nroDocRec: docNroAfip || docReceptor || 0,
      cae: caeFinal
    });
    

  const descripcionItem =
    body?.concepto ||
    body?.anio_cuota ||
    alumnoData?.descripcion_cc ||
    pago?.descripcion ||
    'Cuota';

  const calleEscuela =
    emisorAfip?.direccion ||
    body?.emisor?.direccion ||
    escuela?.direccion ||
    '';
  const numeroEscuela =
    emisorAfip?.numero ||
    body?.emisor?.numero ||
    escuela?.numero ||
    '';
  const direccionEscuela = `${calleEscuela} ${numeroEscuela}`.trim();

  const localidadEscuela =
    emisorAfip?.localidad ||
    body?.emisor?.localidad ||
    escuela?.localidad_nombre ||
    '';
  const provinciaEscuela =
    emisorAfip?.provincia ||
    body?.emisor?.provincia ||
    escuela?.provincia_nombre ||
    '';
  const localidadProvinciaEscuela =
    emisorAfip?.localidad_provincia ||
    body?.emisor?.localidad_provincia ||
    `${localidadEscuela} - ${provinciaEscuela}`
      .replace(/^\s*-\s*|\s*-\s*$/g, '');

  const ingresosBrutosEscuela =
    escuela?.ingresos_brutos ||
    emisorAfip?.ingresosBrutos ||
    body?.emisor?.ingresosBrutos ||
    '';
const rawInicioActividades =
  escuela?.inicio_actividades ||
  emisorAfip?.inicioActividades ||
  body?.emisor?.inicioActividades ||
  '';

const inicioActividadesEscuela = formatearFechaDDMMYYYY(rawInicioActividades);

  const textoLetras = formatearImporteEnLetras(importeFacturaAbs);

  return {
    emisor: {
      logoUrl: escuela?.logo || emisorAfip?.logoUrl || body?.emisor?.logoUrl || null,
      razonSocial:
        escuela?.entidadeducativa ||
        emisorAfip?.razonSocial ||
        body?.emisor?.razonSocial ||
        'Institución Educativa',
      direccion: calleEscuela,
      numero: numeroEscuela,
      domicilio: direccionEscuela,
      localidad: localidadEscuela,
      provincia: provinciaEscuela,
      localidad_provincia: localidadProvinciaEscuela,
      condicionIva:
        escuela?.condicion_iva ||
        emisorAfip?.condicionIva ||
        body?.emisor?.condicionIva ||
        'IVA Exento',
      tipoComprobante: letraComprobante,
      codigoComprobante: codigoCbte,
      puntoVenta: String(ptoVtaNum).padStart(5, '0'),
      numeroComprobante: String(nroCmpNum).padStart(8, '0'),
      fechaEmision: fechaEmisionStr,
      cuit: cuitEmisor,
      ingresosBrutos: ingresosBrutosEscuela,
      ingresos_brutos: ingresosBrutosEscuela,
      inicioActividades: inicioActividadesEscuela,
      inicio_actividades: inicioActividadesEscuela
    },
    periodo: {
      desde: periodoDesde,
      hasta: periodoHasta,
      vencimientoPago: vencimientoPagoStr,
      concepto: conceptoPeriodo
    },
    receptor: {
      cuil: docReceptor,
      tipoDoc: tipoDocReceptor,
      razonSocial: receptorNombre,
      condicionIva:
        body?.receptor?.condicionIva ||
        receptorAfip?.condicionIva ||
        escuela?.condicion_iva ||
        'Consumidor Final',
      domicilio:
        body?.receptor?.domicilio ||
        receptorAfip?.domicilio ||
        alumnoData?.direccion_alumno ||
        '',
      condicionVenta: 'Contado'
    },
    items: [
      {
        cantidad: 1,
        descripcion: `${descripcionItem} - Alumno: ${nombreAlumno}`,
        precioUnitario: importeFacturaAbs,
        importe: importeFacturaAbs
      }
    ],
    totales: {
      subtotal: importeFacturaAbs,
      otrosTributos: 0,
      total: importeFacturaAbs,
      textoImporte: textoLetras,
      leyendaPie: `Son: ${textoLetras} con vencimiento el ${vencimientoPagoStr}`
    },
    afip: {
      qrUrl: qrUrlFinal,
      cae: caeFinal,
      vencimientoCae: vtoCae
    }
  };
}

async function generarFacturaPdfBuffer({
  db,
  idAlumno,
  idEntidadEducativa,
  pago,
  datosAfip,
  body,
  escuela
}) {
  const payloadFactura = await construirPayloadFacturaDesdeBD({
    db,
    idAlumno,
    idEntidadEducativa,
    pago,
    datosAfip,
    body,
    escuelaCache: escuela
  });

  return await renderFacturaPdfBuffer(payloadFactura);
}

export async function notificarFacturaPago({
  db = pool,
  idAlumno,
  idEntidadEducativa,
  pago,
  datosAfip,
  body,
  consultarFacturaDirecta = null
}) {
  const correos = await obtenerCorreosAlumnoYAllegados(db, idAlumno);
  if (!correos.length) return;

  let escuela = null;
  let nombreEscuela = 'Institución Educativa';
  let logoHtml = '';

  if (idEntidadEducativa) {
    escuela = await consultarDatosEscuelaCompletos(db, idEntidadEducativa);
    if (escuela) {
      nombreEscuela = escuela.entidadeducativa || nombreEscuela;
      logoHtml = construirLogoHtml(escuela.logo, nombreEscuela);
    }
  }

  const ptoVtaNum = Number(datosAfip?.puntoVenta ?? pago?.punto_venta ?? body?.punto_venta ?? 1);
  const codigoCbte = Number(
    datosAfip?.datosArca?.CbteTipo ??
    datosAfip?.codigoComprobante ??
    pago?.comprobante_tipo ??
    body?.comprobante_tipo ??
    11
  );
  const nroCmpNum = Number(
    datosAfip?.numeroComprobante ?? pago?.comprobante_numero ?? body?.comprobante_numero ?? 0
  );

  const datosAfipEfectivo = await enriquecerConConsultaAfipSiExiste({
    consultarFacturaDirecta,
    idEntidadEducativa,
    ptoVtaNum,
    codigoCbte,
    nroCmpNum,
    datosAfip,
    escuela
  });

  const pdfBuffer = await generarFacturaPdfBuffer({
    db,
    idAlumno,
    idEntidadEducativa,
    pago,
    datosAfip: datosAfipEfectivo,
    body,
    escuela
  });

  const ptoVta = String(datosAfipEfectivo?.puntoVenta ?? body?.punto_venta ?? 1).padStart(5, '0');
  const nroCmp = String(datosAfipEfectivo?.numeroComprobante ?? body?.comprobante_numero ?? '').padStart(8, '0');
  const nombreArchivo = `Factura_${ptoVta}-${nroCmp}.pdf`;

  const htmlCorreo = `
    <div style="font-family: Arial, sans-serif; color: #1f2937;">
      ${logoHtml}
      <h2 style="margin: 12px 0 6px;">Comprobante de pago - ${nombreEscuela}</h2>
      <p>Se registró el pago y se adjunta la factura correspondiente (${ptoVta}-${nroCmp}).</p>
    </div>
  `;

  const asunto = `Factura de pago ${ptoVta}-${nroCmp} - ${nombreEscuela}`;
 /* const rutaTemporal = path.join(os.tmpdir(), `${Date.now()}_${nombreArchivo}`);
  await fs.writeFile(rutaTemporal, pdfBuffer);*/
const carpetaTemp = path.join(os.tmpdir(), `factura_${Date.now()}`);
await fs.mkdir(carpetaTemp, { recursive: true });
const rutaTemporal = path.join(carpetaTemp, nombreArchivo);
await fs.writeFile(rutaTemporal, pdfBuffer);


  let algunEnvioOk = false;
  try {
    const resultados = await Promise.allSettled(
      correos.map((correo) =>
        enviarMail(
          null,
          //correo,
          'cuevabros@gmail.com',
          asunto,
          htmlCorreo,
          rutaTemporal,
          idEntidadEducativa ? Number(idEntidadEducativa) : null,
          nombreArchivo
        )
      )
    );

resultados.forEach((res, idx) => {
      if (res.status === 'fulfilled') {
        algunEnvioOk = true;
      } else {
        console.error(`Error al enviar factura a ${correos[idx]}:`, res.reason);
      }
    });
  } finally {
    await fs.rm(carpetaTemp, { recursive: true, force: true }).catch(() => {});
  }
  
  const idTransaccion = pago?.id_transaccion_cc ?? pago?.id_transaccion ?? pago?.id;
  if (algunEnvioOk && idTransaccion) {
    await db.query(
      `UPDATE public.transaccion_cuenta_corriente
          SET notificado_mail = true,
              fecha_notificacion_mail = COALESCE(fecha_notificacion_mail, LOCALTIMESTAMP)
        WHERE id_transaccion_cc = $1`,
      [idTransaccion]
    );
  }
}


//PARA LOS RECHAZADOS DEL DEBITO SIN EXITO
export async function notificarRechazoDebito({
  db = pool,
  idAlumno,
  idEntidadEducativa,
  pago,
  body,
  rechazo = {}
}) {
  const correos = await obtenerCorreosAlumnoYAllegados(db, idAlumno);
  if (!correos.length) return { enviado: false, motivo: 'SIN_CORREOS' };

  let escuela = null;
  let nombreEscuela = 'Institución Educativa';
  let logoHtml = '';

  if (idEntidadEducativa) {
    escuela = await consultarDatosEscuelaCompletos(db, idEntidadEducativa);
    if (escuela) {
      nombreEscuela = escuela.entidadeducativa || nombreEscuela;
      logoHtml = construirLogoHtml(escuela.logo, nombreEscuela);
    }
  }

  const alumnoData = await consultarDatosAlumnoYTutor(
    db,
    idAlumno,
    pago?.id_alumno_cc ?? body?.id_alumno_cc
  );

  const nombreAlumno =
    alumnoData?.nombre_alumno || body?.nombrealumno || `Alumno ${idAlumno}`;

  const fechaPagoStr =
    formatearFechaDDMMYYYY(
      rechazo?.fechaPago ?? pago?.fechaPago ?? body?.fechaPago
    ) || 'sin fecha informada';

  const importeAbs = Math.abs(
    Number(rechazo?.importeOriginal ?? body?.importe ?? pago?.importe ?? 0) || 0
  );
  const importeFormateado = new Intl.NumberFormat('es-AR', {
    style: 'currency',
    currency: 'ARS',
    minimumFractionDigits: 2
  }).format(importeAbs);

  const codigoError = String(
    rechazo?.codigoError ?? pago?.codigo_error_debito ?? 'SIN_CODIGO'
  ).trim();
  const descripcionError = String(
    rechazo?.descripcionError ?? pago?.descripcion_error_debito ?? ''
  ).trim();

  const motivoTexto =
    descripcionError && descripcionError.toLowerCase() !== 'sin descripción'
      ? `${descripcionError} (código ${codigoError})`
      : `Código de rechazo ${codigoError}`;

  const conceptoTexto =
    alumnoData?.descripcion_cc ||
    body?.concepto ||
    pago?.descripcion ||
    'Débito automático';

  const asunto = `Débito automático no realizado - ${nombreEscuela}`;

  const htmlCorreo = `
    <div style="font-family: Arial, sans-serif; color: #1f2937; line-height: 1.5;">
      ${logoHtml}
      <h2 style="margin: 12px 0 6px;">Aviso de débito automático no realizado</h2>
      <p>
        Informamos que el débito automático correspondiente a <strong>${nombreAlumno}</strong>
        no pudo procesarse.
      </p>
      <ul style="padding-left: 18px;">
        <li><strong>Concepto:</strong> ${conceptoTexto}</li>
        <li><strong>Fecha de débito:</strong> ${fechaPagoStr}</li>
        <li><strong>Importe:</strong> ${importeFormateado}</li>
        <li><strong>Motivo informado:</strong> ${motivoTexto}</li>
      </ul>
      <p>
        Por favor, comunicate con administración o verificá el medio de pago adherido
        para regularizar la cuota.
      </p>
    </div>
  `;

  let algunEnvioOk = false;
  const resultados = await Promise.allSettled(
    correos.map((correo) =>
      enviarMail(
        null,
        // correo,
        'cuevabros@gmail.com', // <- dejalo igual que en notificarFacturaPago hasta probar en prod
        asunto,
        htmlCorreo,
        null, // sin adjunto PDF
        idEntidadEducativa ? Number(idEntidadEducativa) : null,
        null
      )
    )
  );

  resultados.forEach((res, idx) => {
    if (res.status === 'fulfilled') {
      algunEnvioOk = true;
    } else {
      console.error(`Error al enviar aviso de rechazo a ${correos[idx]}:`, res.reason);
    }
  });

  const idTransaccion = pago?.id_transaccion_cc ?? pago?.id_transaccion ?? pago?.id;
  if (algunEnvioOk && idTransaccion) {
    await db.query(
      `UPDATE public.transaccion_cuenta_corriente
          SET notificado_rechazo = true,
              fecha_notificacion_rechazo = COALESCE(fecha_notificacion_rechazo, LOCALTIMESTAMP)
        WHERE id_transaccion_cc = $1`,
      [idTransaccion]
    );
  }

  return { enviado: algunEnvioOk };
}