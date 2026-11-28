import  {ContainerPg}  from '../../../daos/container/containerPg.js'


const pg = new ContainerPg

    export async function listarEscuela(id) {
        try {
          const resul = await pg.getEscuela(id)
          return resul
        } catch (error) {
            throw error
        }       
    }
    
    export async function listarEscuelas() {
        try {
          const resul = await pg.getEscuelas()
          return resul
        } catch (error) {
            throw error
        }       
    }


    export async function crearEscuela(objeto) {
        try {
          const resul = await pg.createEscuela(objeto)
          return resul
        } catch (error) {
            throw error
        }       
    }

    export async function eliminarEscuela(id) {
        try {
          const resul = await pg.eliminarEscuela(id)
          return resul
        } catch (error) {
            throw error
        }       
    }

    export async function actualizarEscuela(objeto) {
        try {
          const resul = await pg.actualizarEscuela(objeto)
          return resul
        } catch (error) {
            throw error
        }       
    }