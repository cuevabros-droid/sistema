import  {ContainerPg}  from '../../../daos/container/containerPg.js'


const pg = new ContainerPg

    export async function listarNotificacionesRepo(query = {}) {
        try {
          const resul = await pg.getNotificaciones(query)
          return resul
        } catch (error) {
            throw error
        }       
    }
    