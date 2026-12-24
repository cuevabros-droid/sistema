import loggerError from '../../negocio/utils/pinoError.js';
import { pagosService } from '../../negocio/services/pagos.service.js';
import { emitirFacturaAFIP } from '../../negocio/utils/afip.js'; // Ajusta la ruta relativa según corresponda
import { ContainerPg } from '../../daos/container/containerPg.js';
import { notificarFacturaPago } from '../../negocio/services/notificacionesPago.js';
import { pool } from '../../daos/db/pgClient.js';

async function controllerMedios({ user }, res) {
    try {
        const resul = await pagosService.listarMedios();
        res.status(201).json(resul);
    } catch (error) {
        loggerError(error.message);
        res.status(404).json({ error: error.message });
    }
}


async function controllerMarcas({ user }, res) {
    try {
        const resul = await pagosService.listarMarcas();
        res.status(201).json(resul);
    } catch (error) {
        loggerError(error.message);
        res.status(404).json({ error: error.message });
    }
}


async function controllerEntidades(req, res) {
    try {
        const resul = await pagosService.listarEntidades();
        res.status(201).json(resul);
    } catch (error) {
        loggerError(error.message);
        res.status(404).json({ error: error.message });
    }
}

async function controllerCargos(req, res) {
    try {
        const resul = await pagosService.listarCargos();
        res.status(201).json(resul);
    } catch (error) {
        loggerError(error.message);
        res.status(404).json({ error: error.message });
    }
}

async function controllerListado({ params: { id }, user }, res) {
    try {
        const resul = await pagosService.listado(
            id,
            user.identidadeducativa
        );

        res.status(201).json(resul);
    } catch (error) {
        loggerError(error.message);
        res.status(404).json({ error: error.message });
    }
}


async function controllerUpdate({ user, body }, res) {
    try {
        body.usuario_sistema = user.usuario;
        body.id_establecimiento = user.identidadeducativa;

        const resul = await pagosService.updatePago(body);

        res.status(201).json(resul);
    } catch (error) {
        loggerError(error.message);
        res.status(404).json({ error: error.message });
    }
}


async function controllerCreate({ user, body }, res) {
    try {
        const resul = await pagosService.createPago(body);

        return res.status(201).json(resul);
    } catch (error) {
        loggerError(error.message);

        return res.status(404).json({
            error: error.message
        });
    }
}


async function controllerDelete(req, res) {
    const id = req.params.id;

    try {
        const resul = await pagosService.deletePago(id);

        res.status(201).json(resul);
    } catch (error) {
        loggerError(error.message);

        res.status(404).json({
            error: error.message
        });
    }
}


async function controllerArchivoDebito(req, res) {
    const objeto = req.body;

    try {
        const idEstablecimiento = req.body?.id_establecimiento || req.body?.idEstablecimiento || req.body?.identidadeducativa || req.user?.identidadeducativa || req.user?.id_establecimiento || null;
        const resul = await pagosService.generarArchivoDebito(idEstablecimiento);

        res.status(201).json(resul);
    } catch (error) {
        loggerError(error.message);

        res.status(404).json({
            error: error.message
        });
    }
}


async function controllerCreatePago({ user, body }, res) {
  body.usuario = user.usuario;
  const containerPg = new ContainerPg();

  const parametros = await containerPg.parametros(user.identidadeducativa);

  const paramAFIP = parametros.find(
    (p) => p.parametro === 'genera_comprobante_afip' || p.nombre === 'genera_comprobante_afip'
  );
  const debeFacturar =
    paramAFIP?.valor?.toUpperCase() === 'SI' || paramAFIP?.valor === true;

  const tipo_comprobante_arca = parametros.find(
    (p) => p.parametro === 'tipo_comprobante_arca'
  );

  const paramEnvioFactura = parametros.find(
    (p) => p.parametro === 'envia_factura_por_correo' || p.nombre === 'envia_factura_por_correo'
  );
  const debeEnviarFactura = ['SI', 'S', 'TRUE', '1'].includes(
    String(paramEnvioFactura?.valor ?? 'SI').trim().toUpperCase()
  );

  try {
    const puntoVenta = Number(body.punto_venta || body.puntoVenta || 1);
    const tipoComprobante = Number(body.comprobante_tipo || body.tipoComprobante);
    const docTipo = Number(body.docTipo || 99);
    const docNro = Number(body.nroDoc || body.docNro || 0);
    const montoAbsoluto = Math.abs(
      Number(body.importe || body.impTotal || body.monto || 0)
    );

    let datosAfip = null;

    if (debeFacturar) {
      datosAfip = await emitirFacturaAFIP(
        {
          puntoVenta,
          tipoComprobante,
          docTipo,
          docNro,
          impTotal: montoAbsoluto,
          impNeto: montoAbsoluto,
          impIva: 0,
          condicionIvaReceptorId: body.condicionIvaReceptorId || 5
        },
        user.identidadeducativa
      );

      body.cae = datosAfip?.cae;
      body.vencimientoCae = datosAfip?.vencimientoCae;
      body.comprobante_numero = datosAfip?.numeroComprobante;
      body.punto_venta = datosAfip?.puntoVenta;
      body.comprobante_tipo = tipo_comprobante_arca?.valor ?? tipoComprobante ?? null;
    } else {
      body.cae = null;
      body.vencimientoCae = null;
      body.comprobante_numero = null;
      body.punto_venta = null;
      body.comprobante_tipo = null;
    }

    const resul = await pagosService.createPagoCuota(body);

// 1. La factura ya quedó emitida en AFIP y guardada en resul (no depende de envia_factura_por_correo)
    // 2. Solo el envío por correo queda condicionado por debeEnviarFactura
    if (debeFacturar && datosAfip?.cae && debeEnviarFactura) {
      const idAlumno = Number(body.id_alumno ?? resul?.id_alumno);
      if (idAlumno) {
        const idEntidadEducativa = user.identidadeducativa;
        const snapshotPago = resul ? { ...resul } : null;
        const snapshotAfip = datosAfip ? { ...datosAfip } : null;
        const snapshotBody = {
          ...body,
          emisor: body?.emisor ? { ...body.emisor } : undefined,
          receptor: body?.receptor ? { ...body.receptor } : undefined,
          periodo: body?.periodo ? { ...body.periodo } : undefined,
          totales: body?.totales ? { ...body.totales } : undefined,
          afip: body?.afip ? { ...body.afip } : undefined,
          items: Array.isArray(body?.items) ? [...body.items] : undefined
        };

        console.log('[FACTURA_DEBUG_IN]', {
  idAlumno,
  ptoVta: snapshotAfip?.puntoVenta ?? snapshotPago?.punto_venta,
  nroCmp: snapshotAfip?.numeroComprobante ?? snapshotPago?.comprobante_numero,
  cae: snapshotAfip?.cae ?? snapshotPago?.cae,
  vto: snapshotAfip?.vencimientoCae ?? snapshotPago?.vencimiento_cae
});

        setImmediate(() => {
          notificarFacturaPago({
            db: pool,
            idAlumno,
            idEntidadEducativa,
            pago: snapshotPago,
            datosAfip: snapshotAfip,
            body: snapshotBody
          }).catch((errNotif) => {
            loggerError(`Error notificando factura por correo: ${errNotif.message}`);
          });
        });
      }
    }

    return res.status(201).json(resul);
  } catch (error) {
    loggerError(error.message);
    return res.status(500).json({ error: error.message });
  }
}


async function controllerGenerarPagos({ user, body }, res) {

    try {
        body.usuario_sistema = user.usuario;
        body.id_establecimiento = user.identidadeducativa;

        const resul = await pagosService.GenerarPagos(body);

        res.status(201).json(resul);
    } catch (error) {
        loggerError(error.message);
        res.status(404).json({ error: error.message });
    }
}

async function controllerEstadoDeuda({ params: { id }, user, body} , res) {
 
    try {
   //     body.usuario_sistema = user.usuario;
    //    body.id_establecimiento = user.identidadeducativa;

        const resul = await pagosService.EstadoDeuda(id);
        res.status(201).json(resul);
    } catch (error) {
        loggerError(error.message);
        res.status(404).json({ error: error.message });
    }
}


async function controllerAlumnosPendientes(req, res) {
   
  try {
    const filtros = {
      ...req.query,
      id_establecimiento: req.user?.identidadeducativa
    };
    const resul = await pagosService.AlumnosPendientes(filtros);

    return res.status(200).json(resul);
  } catch (error) {
    loggerError(error.message);

    return res.status(500).json({
      error: error.message
    });
  }
}

async function controllerActualizarImporte({ user, body}, res) {
   
    body.usuario_sistema = user.usuario;
    body.id_establecimiento = user.identidadeducativa;

  try {
    const resul = await pagosService.ActualizarImporte(body);

    return res.status(200).json(resul);
  } catch (error) {
    loggerError(error.message);

    return res.status(500).json({
      error: error.message
    });
  }
}


export {
    controllerMarcas,
    controllerMedios,
    controllerEntidades,
    controllerCargos,
    controllerListado,
    controllerUpdate,
    controllerCreate,
    controllerDelete,
    controllerArchivoDebito,
    controllerCreatePago,
    controllerGenerarPagos,
    controllerEstadoDeuda,
    controllerAlumnosPendientes,
    controllerActualizarImporte
};