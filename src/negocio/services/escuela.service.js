//import Horario from '../models/horario.js'
import { listarEscuela } from '../repository/escuela/escuela.js';
import { listarEscuelas } from '../repository/escuela/escuela.js';
import { crearEscuela } from '../repository/escuela/escuela.js';
import { actualizarEscuela } from '../repository/escuela/escuela.js';
import { eliminarEscuela } from '../repository/escuela/escuela.js';


class EscuelaService {

    //Lista los datos de todos los productos
    async listarEscuela(id) {
            const lista = await listarEscuela(id)
            return lista
    }


        //Lista los datos de todos los productos
    async listarEscuelas() {
            const lista = await listarEscuelas()
            return lista
    }


    async crearEscuela(objeto) {
            const lista = await crearEscuela(objeto)
            return lista
    }


    async eliminarEscuela(id) {
            const lista = await eliminarEscuela(id)
            return lista
    }

    async actualizarEscuela(objeto) {
            const lista = await actualizarEscuela(objeto)
            return lista
    }

}


export const escuelaService = new EscuelaService()