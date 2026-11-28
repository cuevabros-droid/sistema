import loggerError from '../../negocio/utils/pinoError.js';
import { provinciasService } from '../../negocio/services/provincias.service.js';
//import {pool} from '../../daos/db/pgClient.js'



 async function controllerProvincias(req, res) {

  try {
    const resul = await provinciasService.listarProvincias()
    res.status(201).json(resul)
  } catch (error) {
    loggerError(error.message)
    res.status(404).json({error: error.message})
  }

  
}


export {controllerProvincias}


