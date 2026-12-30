import loggerError from '../../negocio/utils/pinoError.js';
import { notificacionesService } from '../../negocio/services/notificaciones.service.js';
//import {pool} from '../../daos/db/pgClient.js'



 async function controllerNotificaciones(req, res) {

  try {
    const resul = await notificacionesService.listarNotificaciones(req.query ?? {})
    res.status(201).json(resul)
  } catch (error) {
console.error("PG ERROR:", {
    message: error.message,
    code: error.code,
    detail: error.detail,
    where: error.where,
    position: error.position,
  });
  throw error;
  }

  
}


export {controllerNotificaciones}


