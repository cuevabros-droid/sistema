//import Horario from '../models/horario.js'
import { listarPaises } from '../repository/paises/paises.js';


class PaisesService {

    //Lista los datos de todos los productos
    async listarPaises() {
            const lista = await listarPaises()
            return lista
    }

}

export const paisesService = new PaisesService()