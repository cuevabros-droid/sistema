import  {ContainerPg}  from '../../../daos/container/containerPg.js'


const pg = new ContainerPg

    export async function listarPaises() {
        try {
          const resul = await pg.getPaises()
          return resul
        } catch (error) {
            throw error
        }       
    }
    