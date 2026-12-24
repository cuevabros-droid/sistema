import fs from "fs";
import readline from "readline";

import { pool } from "../../daos/db/pgClient.js";
import { ContainerPg } from "../../daos/container/containerPg.js";

// FUNCIÓN REAL DE ARCA
import { emitirFacturaAFIP } from "../utils/afip.js";

// AGREGADO ENVÍO CORREO
import {
  notificarFacturaPago,
  notificarRechazoDebito,
} from "./notificacionesPago.js";
import { pagosService } from "./pagos.service.js";

// ======================================================
// DETERMINAR TABLA
// ======================================================

let id_medio_pago = 0;
let id_marca_tarjeta = 0;

const obtenerTabla = (nombreArchivo) => {
  const nombre = nombreArchivo.toUpperCase();

  if (nombre.startsWith("LDEBLIQD")) {
    id_marca_tarjeta = 1;
    id_medio_pago = 3;
    return "tempArchivoLDEBLIQD";
  }

  if (nombre.startsWith("RDEBLIQC")) {
    id_marca_tarjeta = 1;
    id_medio_pago = 4;
    return "tempArchivoRDEBLIQC";
  }

  if (nombre.startsWith("RDEBLIMC")) {
    id_marca_tarjeta = 2;
    id_medio_pago = 4;
    return "tempArchivoRDEBLIMC";
  }

  return null;
};

// ======================================================
// OBTENER FECHA DE PAGO
// ======================================================

const obtenerFechaPago = (nombreArchivo) => {
  const match = nombreArchivo.match(/_(\d{8})\d{4}/);

  if (!match) {
    throw new Error(
      `No se pudo obtener la fecha de pago del archivo: ${nombreArchivo}`
    );
  }

  const fecha = match[1];
  const anio = fecha.substring(0, 4);
  const mes = fecha.substring(4, 6);
  const dia = fecha.substring(6, 8);

  return `${anio}-${mes}-${dia}`;
};

// ======================================================
// OBTENER CONFIGURACIÓN DE FACTURACIÓN
// ======================================================

const obtenerConfiguracionFacturacion = async (identidadEducativa) => {
  const containerPg = new ContainerPg();
  const resultado = await containerPg.parametros(identidadEducativa);

  const parametros = Array.isArray(resultado)
    ? resultado
    : resultado?.rows || resultado?.data || [];

  const obtenerParametro = (nombre) =>
    parametros.find((p) => p.parametro === nombre)?.valor;

  const generaAfip = obtenerParametro("genera_comprobante_afip");
  const debeFacturar =
    String(generaAfip ?? "").trim().toUpperCase() === "SI";

  const condicionIva = obtenerParametro("condicion_frente_iva_cliente");
  let condicionIvaReceptorId = 5;

  switch (String(condicionIva ?? "").trim().toUpperCase()) {
    case "RESPONSABLE INSCRIPTO":
      condicionIvaReceptorId = 1;
      break;
    case "MONOTRIBUTISTA":
      condicionIvaReceptorId = 6;
      break;
    case "CONSUMIDOR FINAL":
    default:
      condicionIvaReceptorId = 5;
      break;
  }

  const puntoVenta = Number(obtenerParametro("punto_venta") || 1);
  const tipoComprobante = Number(
    obtenerParametro("tipo_comprobante_arca") || 1
  );

  return {
    debeFacturar,
    condicionIvaReceptorId,
    puntoVenta,
    tipoComprobante,
  };
};

// ======================================================
// MAPEO DOCUMENTOS SISTEMA -> ARCA
// ======================================================

const MAP_DOC_AFIP = {
  1: 90, // LC
  2: 89, // LE
  3: 94, // Pasaporte
  4: 0,  // CI
  6: 80, // CUIT
  7: 86, // CUIL
  8: 96, // DNI
  9: 91, // NIF
  10: 96, // DNI Temporario
};

const obtenerDocTipoAfip = (idTipoDocumentoLocal) =>
  MAP_DOC_AFIP[idTipoDocumentoLocal] ?? 99;

// ======================================================
// OBTENER DATOS DEL TUTOR
// ======================================================

const obtenerDatosTutor = async (client, idAlumno) => {
  const result = await client.query(
    `
      SELECT
          p.id_persona,
          ptd.numero,
          ptd.id_tipo_documento,
          td.nombre AS tipo_documento
      FROM public.alumno a
      INNER JOIN public.persona_allegado pa
          ON pa.id_alumno = a.id_alumno
      INNER JOIN public.persona p
          ON p.id_persona = pa.id_persona
      INNER JOIN public.persona_tipo_documento ptd
          ON ptd.id_persona = p.id_persona
      INNER JOIN public.tipo_documento td
          ON td.id_tipo_documento = ptd.id_tipo_documento
      WHERE a.id_alumno = $1
        AND pa.tutor = 'S'
        AND ptd.numero IS NOT NULL
        AND TRIM(ptd.numero) <> ''
      ORDER BY
          CASE
              WHEN ptd.id_tipo_documento = 7 THEN 1
              WHEN ptd.id_tipo_documento = 8 THEN 2
              ELSE 3
          END
      LIMIT 1
    `,
    [idAlumno]
  );

  if (result.rows.length === 0) {
    throw new Error(
      `No se encontraron datos del tutor para el alumno ${idAlumno}`
    );
  }

  const documento = result.rows[0];
  return {
    docTipoAfip: obtenerDocTipoAfip(documento.id_tipo_documento),
    docNro: documento.numero,
    idTipoDocumentoLocal: documento.id_tipo_documento,
    tipoDocumento: documento.tipo_documento,
  };
};

// ======================================================
// CONVERSIONES
// ======================================================

const convertirImporte = (valor) => {
  if (valor === null || valor === undefined || String(valor).trim() === "") {
    return 0;
  }
  const importe = Number(String(valor).trim().replace(",", "."));
  if (Number.isNaN(importe)) {
    throw new Error(`Importe inválido: ${valor}`);
  }
  return Math.abs(importe);
};

const convertirNumero = (valor) => {
  if (valor === null || valor === undefined || String(valor).trim() === "") {
    return 0;
  }
  const numero = Number(String(valor).trim());
  return Number.isNaN(numero) ? 0 : numero;
};

const convertirFecha = (valor) => {
  if (valor === null || valor === undefined) return null;
  const texto = String(valor).trim();
  if (texto === "") return null;
  const fecha = new Date(texto);
  if (Number.isNaN(fecha.getTime())) {
    throw new Error(`Fecha inválida recibida del archivo: "${valor}"`);
  }
  return fecha;
};

// ======================================================
// RECHAZOS
// ======================================================

const tieneValorRechazo = (valor) => {
  if (valor === null || valor === undefined) return false;
  const texto = String(valor).trim();
  return texto !== "" && texto !== "0";
};

const tieneRechazo = (detalle) =>
  tieneValorRechazo(detalle.rechazo1) ||
  tieneValorRechazo(detalle.rechazo2) ||
  tieneValorRechazo(detalle.codigo_error_debito);

const obtenerCodigoRechazo = (detalle) => {
  if (tieneValorRechazo(detalle.rechazo1)) return String(detalle.rechazo1).trim();
  if (tieneValorRechazo(detalle.rechazo2)) return String(detalle.rechazo2).trim();
  if (tieneValorRechazo(detalle.codigo_error_debito)) {
    return String(detalle.codigo_error_debito).trim();
  }
  return null;
};

// ======================================================
// PROCESAR ARCHIVO
// ======================================================

const procesarArchivo = async (archivo, identidadEducativa) => {
  const idEntidadEducativa = Number(identidadEducativa);

  if (!Number.isInteger(idEntidadEducativa) || idEntidadEducativa <= 0) {
    throw new Error("No se especificó una institución educativa válida.");
  }

  const client = await pool.connect();

  const nombreArchivo = archivo.originalname;
  const rutaArchivo = archivo.path;

  try {
    const fechaPago = obtenerFechaPago(nombreArchivo);
    const tabla = obtenerTabla(nombreArchivo);

    if (!tabla) {
      throw new Error(`Archivo no reconocido: ${nombreArchivo}`);
    }

    const configuracion = await obtenerConfiguracionFacturacion(
      idEntidadEducativa
    );
    await client.query("BEGIN");
    await client.query(`DELETE FROM ${tabla}`);

    const stream = fs.createReadStream(rutaArchivo, { encoding: "utf8" });
    const rl = readline.createInterface({
      input: stream,
      crlfDelay: Infinity,
    });

    let cantidad = 0;

    for await (const linea of rl) {
      if (!linea.trim()) continue;
      await client.query(
        `INSERT INTO ${tabla} (contenido) VALUES ($1)`,
        [linea]
      );
      cantidad++;
    }

    await client.query(
      `SELECT public.spafectacionarchivodebitorutaarchivo($1)`,
      [nombreArchivo]
    );

    const nombreArchivoSinExtension = nombreArchivo.replace(/\.txt$/i, "");

    const resultadoDetalles = await client.query(
      `
        SELECT *
        FROM public.archivo_respuesta_detalle
        WHERE id_archivo_respuesta IN
        (
          SELECT id_archivo_respuesta
          FROM public.archivo_respuesta
          WHERE nombre_archivo = $1
        )
        ORDER BY
          id_archivo_respuesta_detalle
      `,
      [nombreArchivoSinExtension]
    );

    let cantidadTransacciones = 0;
    let cantidadFacturas = 0;
    let cantidadRechazos = 0;
    let afectadosExitosamente = 0;
    let noAfectados = 0;

    const resumenRechazos = {};
    const notificacionesPendientes = [];

    for (const detalle of resultadoDetalles.rows) {
      const rechazado = tieneRechazo(detalle);
      const codigoError = obtenerCodigoRechazo(detalle);
      const descripcionError = String(
        detalle.descripcion_error_debito ?? ""
      ).trim();

      if (!detalle.id_alumno) {
        throw new Error(
          `El detalle ${detalle.id_archivo_respuesta_detalle} no tiene id_alumno`
        );
      }

      if (!detalle.id_alumno_cc) {
        throw new Error(
          `El detalle ${detalle.id_archivo_respuesta_detalle} no tiene id_alumno_cc`
        );
      }

      const importeOriginal = convertirImporte(detalle.importe);

      if (rechazado) {
        cantidadRechazos++;
        noAfectados++;

        const codigo = codigoError || "SIN_CODIGO";
        const descripcion = descripcionError || "Sin descripción";
        const clave = `${codigo}|${descripcion}`;

        if (!resumenRechazos[clave]) {
          resumenRechazos[clave] = { codigo, descripcion, cantidad: 0 };
        }
        resumenRechazos[clave].cantidad++;
      }

      const importe = rechazado ? 0 : importeOriginal;

      const fechaPresentacion = convertirFecha(detalle.fecha_presentacion);
      const fechaRespuestaPrisma = convertirFecha(
        detalle.fecha_devolucion_respuesta
      );

      let cae = null;
      let vencimientoCae = null;
      let comprobanteNumero = null;
      let puntoVenta = null;
      let comprobanteTipo = null;
      let datosAfip = null;

      if (!rechazado && configuracion.debeFacturar) {
        const datosTutor = await obtenerDatosTutor(client, detalle.id_alumno);

        puntoVenta = configuracion.puntoVenta;
        comprobanteTipo = configuracion.tipoComprobante;

        if (!datosTutor?.docTipoAfip || !datosTutor?.docNro) {
          throw new Error(
            `El tutor del alumno ${detalle.id_alumno} no tiene documento válido`
          );
        }

        datosAfip = await emitirFacturaAFIP({
          puntoVenta,
          tipoComprobante: comprobanteTipo,
          docTipo: Number(datosTutor.docTipoAfip),
          docNro: Number(datosTutor.docNro),
          impTotal: importe,
          impNeto: importe,
          impIva: 0,
          condicionIvaReceptorId: configuracion.condicionIvaReceptorId,
        }, idEntidadEducativa);

        cae = datosAfip?.cae ?? null;
        vencimientoCae = datosAfip?.vencimientoCae ?? null;
        comprobanteNumero = datosAfip?.numeroComprobante ?? null;
        puntoVenta = datosAfip?.puntoVenta ?? puntoVenta;

        cantidadFacturas++;
      }

      const importePago = rechazado ? 0 : -importe;

      const valorRechazo = (valor, codigo) => {
        const v = String(valor ?? "").trim();
        if (v !== "" && v !== "0") return v;
        const c = String(codigo ?? "").trim();
        if (c !== "" && c !== "0") return c;
        return 0;
      };

      const body = {
        id_alumno_cc: detalle.id_alumno_cc,
        id_alumno: detalle.id_alumno,
        fecha_transaccion: new Date(),
        id_estado_cuota: rechazado ? 4 : 3,
        importe: importePago,
        fechaPago: fechaPago,
        fecha_ultima_modificacion: new Date(),
        fecha_respuesta_prisma: detalle.fecha_respuesta_prisma || null,
        usuario: detalle.usuario_alta || null,
        numero_comprobante: convertirNumero(detalle.numero_comprobante),
        nroLote: convertirNumero(detalle.numero_lote),
        nroAutorizacion: convertirNumero(detalle.numero_codigo_banco_pagador),
        id_medio_pago: id_medio_pago || null,
        id_marca_tarjeta: id_marca_tarjeta,
        id_motivo_rechazo1: rechazado
          ? valorRechazo(detalle.rechazo1, codigoError)
          : 0,
        id_motivo_rechazo2: rechazado
          ? valorRechazo(detalle.rechazo2, codigoError)
          : 0,
        codigo_error_debito: rechazado ? detalle.codigo_error_debito : null,
        descripcion_error_debito: rechazado
          ? detalle.descripcion_error_debito
          : null,
        punto_venta: rechazado ? null : puntoVenta,
        comprobante_tipo: rechazado ? null : comprobanteTipo,
        comprobante_numero: rechazado ? null : comprobanteNumero,
        importe_actualizado: false,
        fecha_actualizacion_importe: null,
        notificado_rechazo: false,
        fecha_notificacion_rechazo: null,
        notificado_whatsapp: false,
        fecha_notificacion_whatsapp: null,
        notificado_mail: false,
        fecha_notificacion_mail: null,
        cae: cae,
      };

      const pagoCreado = await pagosService.createPagoCuota(body);
      const idTransaccion =
        pagoCreado?.id_transaccion_cc ??
        pagoCreado?.id_transaccion ??
        pagoCreado?.id ??
        null;

      const pagoConId = {
        ...body,
        id_transaccion_cc: idTransaccion,
      };

      if (!rechazado && configuracion.debeFacturar && datosAfip) {
        notificacionesPendientes.push({
          tipo: "EXITO",
          idAlumno: detalle.id_alumno,
          idEntidadEducativa: idEntidadEducativa,
          pago: pagoConId,
          datosAfip,
          body,
        });
      } else if (rechazado && !detalle.notificado_rechazo) {
        notificacionesPendientes.push({
          tipo: "RECHAZO",
          idAlumno: detalle.id_alumno,
          idEntidadEducativa: idEntidadEducativa,
          pago: pagoConId,
          body,
          rechazo: {
            fechaPago,
            importeOriginal,
            codigoError: codigoError || "SIN_CODIGO",
            descripcionError: descripcionError || "Sin descripción",
            nombreArchivo,
            idAlumnoCc: detalle.id_alumno_cc,
          },
        });
      }

      cantidadTransacciones++;

      if (!rechazado) {
        afectadosExitosamente++;
      }

      await client.query(
        `
          UPDATE public.archivo_respuesta_detalle
          SET procesado = 1
          WHERE id_archivo_respuesta_detalle = $1
        `,
        [detalle.id_archivo_respuesta_detalle]
      );
    }

    await client.query("COMMIT");

    // ==================================================
    // ENVÍO DE CORREOS (ÉXITO Y RECHAZO)
    // ==================================================

    for (const notif of notificacionesPendientes) {
      try {
        if (notif.tipo === "EXITO") {
          await notificarFacturaPago({
            db: pool,
            idAlumno: notif.idAlumno,
            idEntidadEducativa: notif.idEntidadEducativa,
            pago: notif.pago,
            datosAfip: notif.datosAfip,
            body: notif.body,
          });
        } else if (notif.tipo === "RECHAZO") {
          await notificarRechazoDebito({
            db: pool,
            idAlumno: notif.idAlumno,
            idEntidadEducativa: notif.idEntidadEducativa,
            pago: notif.pago,
            body: notif.body,
            rechazo: notif.rechazo,
          });
        }
      } catch (notifError) {
        console.error(
          `Error enviando notificación (${notif.tipo}, alumno ${notif.idAlumno}):`,
          notifError
        );
      }
    }

    const rechazos = Object.values(resumenRechazos);

    return {
      ok: true,
      archivo: nombreArchivo,
      tabla,
      registros: cantidad,
      detalles: resultadoDetalles.rows.length,
      transacciones: cantidadTransacciones,
      facturas: cantidadFacturas,
      rechazos: cantidadRechazos,
      debeFacturar: configuracion.debeFacturar,
      mensaje: "Archivo procesado correctamente",
      resumen: {
        totalRegistros: resultadoDetalles.rows.length,
        afectadosExitosamente,
        noAfectados,
        rechazos,
      },
    };
  } catch (error) {
    console.error("Error procesando archivo:", error);
    try {
      await client.query("ROLLBACK");
    } catch (rollbackError) {
      console.error("Error ejecutando ROLLBACK:", rollbackError);
    }
    throw error;
  } finally {
    client.release();
    if (fs.existsSync(rutaArchivo)) {
      fs.unlinkSync(rutaArchivo);
    }
  }
};

export { procesarArchivo };