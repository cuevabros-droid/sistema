//import Horario from '../models/horario.js'
import { listarProvincias } from '../repository/provincias/provincias.js';


class ProvinciasService {

    //Lista los datos de todos los productos
    async listarProvincias() {
            const lista = await listarProvincias()
            return lista
    }

}

export const provinciasService = new ProvinciasService()