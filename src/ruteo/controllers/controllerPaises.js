import loggerError from '../../negocio/utils/pinoError.js';
import { paisesService } from '../../negocio/services/paises.service.js';
//import {pool} from '../../daos/db/pgClient.js'



 async function controllerPaises(req, res) {

  try {
    const resul = await paisesService.listarPaises()
    res.status(201).json(resul)
  } catch (error) {
    loggerError(error.message)
    res.status(404).json({error: error.message})
  }

  
}


export {controllerPaises}


