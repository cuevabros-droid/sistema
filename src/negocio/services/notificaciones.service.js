//import Horario from '../models/horario.js'
import { listarNotificacionesRepo } from '../repository/notificaciones/notificaciones.js';


class NotificacionesService {

    //Lista los datos de todos los productos
    async listarNotificaciones(query = {}) {
            const lista = await listarNotificacionesRepo(query)
            return lista
    }

}

export const notificacionesService = new NotificacionesService()