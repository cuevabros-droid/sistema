import loggerError from '../../negocio/utils/pinoError.js';
import { escuelaService } from '../../negocio/services/escuela.service.js';
//import {pool} from '../../daos/db/pgClient.js'



 async function controllerEscuela(req, res) {

  try {
    const resul = await escuelaService.listarEscuela(req.user.identidadeducativa)
    res.status(201).json(resul)
  } catch (error) {
    loggerError(error.message)
    res.status(404).json({error: error.message})
  }

}


 async function controllerEscuelas(req, res) {

  try {
    const resul = await escuelaService.listarEscuelas()
    res.status(201).json(resul)
  } catch (error) {
    loggerError(error.message)
    res.status(404).json({error: error.message})
  }

}

 async function controllerEscuelaPost(req, res) {

  try {
    const resul = await escuelaService.crearEscuela(req.body)
    res.status(201).json(resul)
  } catch (error) {
    loggerError(error.message)
    res.status(404).json({error: error.message})
  }

}

 async function controllerEscuelaPut({ params: { id }, user, body }, res) {

  try {
      body.usuario_sistema= user.usuario
      body.id = id
    const resul = await escuelaService.actualizarEscuela(body)
    res.status(201).json(resul)
  } catch (error) {
    loggerError(error.message)
    res.status(404).json({error: error.message})
  }

}

 async function controllerEscuelaDelete({ params: { id }, user }, res) {

  try {
    const resul = await escuelaService.eliminarEscuela(id)
    res.status(201).json(resul)
  } catch (error) {
    loggerError(error.message)
    res.status(404).json({error: error.message})
  }

}

export {controllerEscuela, controllerEscuelas, controllerEscuelaPost, controllerEscuelaPut, controllerEscuelaDelete}


