import { parametrosService } from "../../negocio/services/parametros.service.js";
import loggerError from '../../negocio/utils/pinoError.js';


export async function controladorParametros(req, res) {
    //const identidadeducativa = await req.body.usuario.identidadeducativa;
    try {
        // Si la URL trae ?id_establecimiento=2 toma ese valor, de lo contrario usa el del token
    const idEstablecimiento = req.query.id_establecimiento 
      ? Number(req.query.id_establecimiento) 
      : Number(req.user?.identidadeducativa);

        const resul = await parametrosService.parametros(idEstablecimiento);

        res.status(201).json(resul);
    } catch (error) {
        loggerError(error.message);

        res.status(404).json({
            error: error.message
        });
    }
}

 export async function controladorParametrosPost({ user, body }, res) {
  try {
    body.usuario = user.usuario
    const resul = await parametrosService.crearParametro(body)
    res.status(201).json(resul)
  } catch (error) {
    loggerError(error.message)
    res.status(404).json({error: error.message})
  }
}

  
export async function controladorParametrosPut({ params: { id }, user, body }, res) {

    try {
      body.usuario_sistema= user.usuario
      body.id = id
      const resul = await parametrosService.updateParametro(body)
      res.status(201).json(resul)
    } catch (error) {
      loggerError(error.message)
      res.status(404).json({error: error.message})
    }
  }

    
  export async function controladorParametrosDelete({ params: { id }, user }, res) {

    try {
      const resul = await parametrosService.deleteParametro(id)
      res.status(201).json(resul)
    } catch (error) {
      loggerError(error.message)
      res.status(404).json({error: error.message})
    }
  }